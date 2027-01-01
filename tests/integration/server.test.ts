import { createDb, createRedis, loadConfig, seedId } from '@kramik/server';
import type { FlagsView } from '@kramik/shared';
import { createApp } from '@kramik/api';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client, config, startApi, testPhone, userId } from './helpers';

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
const command = (...args: string[]) =>
  promisify(execFile)(process.execPath, ['apps/api/dist/command.js', ...args], { env: process.env });

describe('the database user of the programs', () => {
  it.each([
    ['change the history', `UPDATE audit_events SET action = 'x'`],
    ['delete the history', 'DELETE FROM audit_events'],
    ['empty a table', 'TRUNCATE notifications'],
    ['remove a rule', 'ALTER TABLE payments DISABLE TRIGGER ALL'],
    ['add a table', 'CREATE TABLE extra (id int)'],
    ['read the list of migrations', 'SELECT * FROM _prisma_migrations'],
    ['become the owner', 'SET ROLE kramik'],
  ])('may not %s', async (_what, sql) => {
    await expect(db.$executeRawUnsafe(sql)).rejects.toThrow(/permission denied|must be owner/);
  });
});

describe('the command line of a server', () => {
  it('puts roles and categories in place and leaves what an administrator changed', async () => {
    const id = seedId('cat:pet-care');
    const before = await db.category.findUniqueOrThrow({ where: { id } });
    await db.category.update({ where: { id }, data: { name: 'Animals' } });
    try {
      await command('reference');
      expect(await db.category.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: 'Animals' });
      expect(await db.category.count({ where: { slug: 'pet-care' } })).toBe(1);
    } finally {
      await db.category.update({ where: { id }, data: { name: before.name } });
    }
  }, 30_000);

  it('gives the first role only to somebody who has signed in, and writes it down', async () => {
    const phone = testPhone();
    await expect(command('grant', phone, 'platform_admin')).rejects.toThrow(/sign in to Kramik once/);
    await expect(command('grant', phone, 'owner')).rejects.toThrow(/Use one of/);
    const c = api.client();
    await c.signIn(phone, redis);
    await c.get('/admin/staff').expect(403);
    for (let i = 0; i < 2; i++) {
      const { stdout } = await command('grant', phone, 'platform_admin');
      expect(stdout).not.toContain(phone);
    }
    await c.get('/admin/staff').expect(200);
    const id = await userId(db, phone);
    expect(await db.membership.count({ where: { userId: id } })).toBe(1);
    expect(await db.auditEvent.count({ where: { action: 'platform.role_given', targetId: id } })).toBe(1);
  }, 60_000);
});

it('without a payment company, online payment cannot be turned on and no message is believed', async () => {
  const app = await createApp(loadConfig({ ...process.env, PAYMENT_ADAPTER: 'none' }));
  await app.init();
  try {
    const admin = new Client(app);
    const phone = testPhone();
    const { id } = await db.user.create({
      data: { phone, memberships: { create: { roleId: seedId('role:platform_admin') } } },
    });
    await admin.signIn(phone, redis);
    await admin.post('/admin/flags/online_payments', { enabled: true, reason: 'Trying it out' }).expect(409);
    // The tests of payments turn the same switch on, maybe at this moment. So this looks at what this person did.
    expect(await db.auditEvent.count({ where: { actorId: id, action: 'feature.turned_on' } })).toBe(0);
    const { features } = ((await admin.get('/admin/flags').expect(200)).body as { data: FlagsView }).data;
    expect(features[0]!.simulated).toBe(false);
    await new Client(app).post('/webhooks/payment', { id: 'x' }).expect(403);
  } finally {
    await app.close();
  }
});
