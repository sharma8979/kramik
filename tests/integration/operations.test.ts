import { createDb, createRedis, totpAt, totpStep } from '@kramik/server';
import type { SecondStepSetup, SecondStepView } from '@kramik/shared';
import { createApp } from '@kramik/api';
import request from 'supertest';
import { seedId } from '../../prisma/seed';
import { Client, config, startApi, testPhone } from './helpers';
import { actAs, code, data } from './shop';

const db = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
let api: Awaited<ReturnType<typeof startApi>>;
beforeAll(async () => {
  await redis.connect();
  api = await startApi();
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});
/** Someone who runs Kramik. */
async function staff(role = 'platform_admin') {
  const u = await db.user.create({ data: { phone: testPhone(), name: 'Test Staff' } });
  const m = await db.membership.create({ data: { userId: u.id, roleId: seedId(`role:${role}`) } });
  const c = api.client();
  await actAs(db, c, u.id);
  return { c, id: u.id, roleRow: m.id };
}
const state = async (c: Client) => data<SecondStepView>(await c.get('/auth/second-step'));
const check = (c: Client, value: string) => c.post('/auth/second-step/check', { code: value });

describe('second sign-in step', () => {
  it('opens the admin pages of a new session only with a fresh code', async () => {
    const { c, id } = await staff();
    expect(await state(c)).toEqual({ staff: true, required: false, on: false, passed: false });
    data(await c.get('/admin/overview'));
    const { secret, uri } = data<SecondStepSetup>(await c.post('/auth/second-step/setup'));
    expect(uri).toContain(`secret=${secret}`);
    // Set up is not finished before a first code, so nobody is locked out by a wrong scan.
    data(await c.get('/admin/overview'));
    const now = totpStep();
    expect(code(await check(c, totpAt(secret, now + 5)))).toBe('OTP_INVALID');
    expect(data<SecondStepView>(await check(c, totpAt(secret, now)))).toMatchObject({
      on: true,
      passed: true,
    });
    data(await c.get('/admin/overview'));

    const other = api.client();
    await actAs(db, other, id);
    for (const path of ['/admin/overview', '/admin/audit', '/admin/cases', '/admin/reviews'])
      expect(code(await other.get(path))).toBe('SECOND_STEP_REQUIRED');
    // Upper case reaches the same page, so it must meet the same guard.
    const shouted = await other.agent.get('/API/V1/ADMIN/overview').set('cookie', other.cookie);
    expect(shouted.status).toBe(403);
    // Everything a customer does stays open.
    data(await other.get('/me'));
    // The code that finished the set-up is used up.
    expect(code(await check(other, totpAt(secret, now)))).toBe('OTP_INVALID');
    data(await check(other, totpAt(secret, now + 1)));
    data(await other.get('/admin/overview'));

    // A stolen session cannot replace the key.
    expect(code(await other.post('/auth/second-step/setup'))).toBe('CONFLICT');
    // After twelve hours it is asked again.
    await db.authSession.updateMany({
      where: { userId: id },
      data: { secondStepAt: new Date(Date.now() - 13 * 3_600_000) },
    });
    expect(code(await other.get('/admin/overview'))).toBe('SECOND_STEP_REQUIRED');
  });

  it('keeps the key unreadable, writes down every use and stops guessing', async () => {
    const { c, id } = await staff();
    const { secret } = data<SecondStepSetup>(await c.post('/auth/second-step/setup'));
    const row = await db.secondStep.findUniqueOrThrow({ where: { userId: id } });
    expect(JSON.stringify(row)).not.toContain(secret);
    data(await check(c, totpAt(secret, totpStep())));
    const log = await db.auditEvent.findMany({ where: { targetId: id } });
    expect(log.map((l) => l.action)).toEqual(['auth.second_step_set_up']);
    expect(JSON.stringify(log)).not.toContain(secret);
    const answers = [];
    for (let i = 0; i < 6; i++) answers.push(code(await check(c, '000000')));
    expect(answers.at(-1)).toBe('RATE_LIMITED');
  });

  it('is not offered to customers and shops, and is reset only by someone else with the right', async () => {
    const customer = api.client();
    await actAs(db, customer);
    expect(await state(customer)).toMatchObject({ staff: false });
    await customer.post('/auth/second-step/setup').expect(403);

    const [lost, admin, support] = [await staff(), await staff(), await staff('support_agent')];
    const { secret } = data<SecondStepSetup>(await lost.c.post('/auth/second-step/setup'));
    data(await check(lost.c, totpAt(secret, totpStep())));
    const reset = (c: Client, reason = 'New phone, checked by a call') =>
      c.post(`/admin/staff/${lost.roleRow}/second-step/reset`, { reason });
    expect((await reset(support.c)).status).toBe(403);
    expect(code(await reset(lost.c))).toBe('CONFLICT');
    data(await reset(admin.c));
    expect(await db.secondStep.count({ where: { userId: lost.id } })).toBe(0);
    // Every session ends with it: whoever had the phone may still be signed in.
    expect((await lost.c.get('/me')).status).toBe(401);
    expect(
      await db.auditEvent.count({ where: { targetId: lost.id, action: 'auth.second_step_reset' } }),
    ).toBe(1);
  });

  it('is asked from everyone who runs Kramik when it is required', async () => {
    const app = await createApp({ ...config, STAFF_SECOND_STEP: 'required' });
    await app.init();
    try {
      const { c: here, id } = await staff();
      const c = new Client(app);
      c.cookie = here.cookie;
      expect(await state(c)).toMatchObject({ required: true, on: false });
      expect(code(await c.get('/admin/overview'))).toBe('SECOND_STEP_REQUIRED');
      const { secret } = data<SecondStepSetup>(await c.post('/auth/second-step/setup'));
      data(await check(c, totpAt(secret, totpStep())));
      data(await c.get('/admin/overview'));
      expect(await db.secondStep.count({ where: { userId: id, confirmedAt: { not: null } } })).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe('numbers for monitoring', () => {
  it('does not exist without a token, and gives counts without anything personal', async () => {
    await request(api.app.getHttpServer()).get('/metrics').expect(404);
    const token = 'm'.repeat(40);
    const app = await createApp({ ...config, METRICS_TOKEN: token });
    await app.init();
    try {
      const get = (auth?: string) => {
        const r = request(app.getHttpServer()).get('/metrics');
        return auth ? r.set('authorization', auth) : r;
      };
      await get().expect(404);
      await get(`Bearer ${'x'.repeat(40)}`).expect(404);
      const phone = testPhone();
      const c = new Client(app);
      await c.signIn(phone, redis);
      await c.get(`/bookings/${seedId('nothing')}`).expect(404);
      const { text, headers } = await get(`Bearer ${token}`).expect(200);
      expect(headers['content-type']).toContain('text/plain');
      for (const name of [
        'http_request_seconds_bucket',
        'refusals_total',
        'outbox_waiting',
        'outbox_dead',
        'queues',
        'messages',
        'refunds_waiting',
        'live_connections',
      ])
        expect(text).toContain(`kramik_${name}`);
      expect(text).toContain('route="/api/v1/bookings/:id"');
      expect(text).toContain('kramik_refusals_total{code="NOT_FOUND"');
      expect(text).not.toContain(phone.slice(-10));
      expect(text).not.toContain(seedId('nothing'));
    } finally {
      await app.close();
    }
  });
});
