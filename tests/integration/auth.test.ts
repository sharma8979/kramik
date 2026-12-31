import { createDb, createRedis } from '@kramik/server';
import { config, startApi, testPhone, userId, wrong } from './helpers';

const db = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
let api: Awaited<ReturnType<typeof startApi>>;
beforeAll(async () => {
  await redis.connect();
  api = await startApi();
}, 30_000); // starts the API and signs users in; 5 s is too tight on a busy machine
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});
const cookie = (res: { headers: Record<string, unknown> }, name: string) =>
  (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith(name))!;

describe('OTP sign-in', () => {
  it('signs in, sets HttpOnly cookies, and never exposes the code', async () => {
    const c = api.client();
    const phone = testPhone();
    const ch = await c.challenge(phone, redis);
    expect(ch.raw).not.toContain(ch.code);
    const stored = await db.otpChallenge.findUniqueOrThrow({ where: { id: ch.id } });
    expect(JSON.stringify(stored)).not.toContain(ch.code);
    const res = await c.post('/auth/otp/verify', { challengeId: ch.id, code: ch.code }).expect(200);
    expect(cookie(res, 'kramik_at')).toMatch(/HttpOnly; SameSite=Lax/);
    expect(cookie(res, 'kramik_rt')).toMatch(/Path=\/api\/v1\/auth;.*HttpOnly/);
    expect((await c.get('/me').expect(200)).body.data).toMatchObject({ phone, memberships: [] });
  });

  it('rejects wrong, reused, superseded and expired codes with one generic error', async () => {
    const c = api.client();
    const ch = await c.challenge(testPhone(), redis);
    const bad = await c.post('/auth/otp/verify', { challengeId: ch.id, code: wrong(ch.code) }).expect(401);
    await c.post('/auth/otp/verify', { challengeId: ch.id, code: ch.code }).expect(200);
    const reused = await c.post('/auth/otp/verify', { challengeId: ch.id, code: ch.code }).expect(401);
    const e = await c.challenge(testPhone(), redis);
    await db.otpChallenge.update({ where: { id: e.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const late = await c.post('/auth/otp/verify', { challengeId: e.id, code: e.code }).expect(401);
    const p = testPhone();
    const first = await c.challenge(p, redis);
    await redis.del(`rl:otp:resend:${p}`);
    await c.challenge(p, redis);
    const superseded = await c
      .post('/auth/otp/verify', { challengeId: first.id, code: first.code })
      .expect(401);
    for (const r of [bad, reused, late, superseded])
      expect(r.body.error).toMatchObject({ code: 'OTP_INVALID', message: bad.body.error.message });
  });

  it('locks a challenge after five guesses even when they are concurrent', async () => {
    const c = api.client();
    const ch = await c.challenge(testPhone(), redis);
    await Promise.all(
      Array.from({ length: 12 }, () =>
        c.post('/auth/otp/verify', { challengeId: ch.id, code: wrong(ch.code) }),
      ),
    );
    expect((await db.otpChallenge.findUniqueOrThrow({ where: { id: ch.id } })).attempts).toBe(5);
    await c.post('/auth/otp/verify', { challengeId: ch.id, code: ch.code }).expect(401);
  });

  it('concurrent correct submissions create one session', async () => {
    const phone = testPhone();
    const c = api.client();
    const ch = await c.challenge(phone, redis);
    const rs = await Promise.all(
      [1, 2, 3].map(() => api.client().post('/auth/otp/verify', { challengeId: ch.id, code: ch.code })),
    );
    expect(rs.map((r) => r.status).sort()).toEqual([200, 401, 401]);
    expect(await db.authSession.count({ where: { userId: await userId(db, phone) } })).toBe(1);
  });

  it('throttles resends and validates phone numbers', async () => {
    const c = api.client();
    const phone = testPhone();
    await c.post('/auth/otp/request', { phone }).expect(200);
    const r = await c.post('/auth/otp/request', { phone }).expect(429);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    const v = await c.post('/auth/otp/request', { phone: '12345' }).expect(422);
    expect(v.body.error.fieldErrors.phone).toBeDefined();
    expect(v.body.error.traceId).toBe(v.headers['x-request-id']);
  });
});

describe('sessions', () => {
  it('expires access, rotates refresh, and revokes the session on refresh-token theft', async () => {
    const c = api.client();
    const phone = testPhone();
    const signedIn = await c.signIn(phone, redis);
    const stolen = cookie(signedIn, 'kramik_rt').split(';')[0]!;
    const uid = await userId(db, phone);
    await db.authSession.updateMany({ where: { userId: uid }, data: { accessExpiresAt: new Date(0) } });
    expect((await c.get('/me').expect(401)).body.error.code).toBe('SESSION_EXPIRED');
    await c.post('/auth/refresh').expect(200);
    await c.get('/me').expect(200);
    // within the grace window a second tab is told to retry, not logged out
    expect((await api.client().post('/auth/refresh').set('Cookie', stolen).expect(409)).body.error.code).toBe(
      'REFRESH_RACE',
    );
    await c.get('/me').expect(200);
    await db.authSession.updateMany({
      where: { userId: uid },
      data: { rotatedAt: new Date(Date.now() - 60_000) },
    });
    await api.client().post('/auth/refresh').set('Cookie', stolen).expect(401);
    await c.get('/me').expect(401);
    await c.post('/auth/refresh').expect(401);
  });

  it('logout and user suspension take effect immediately', async () => {
    const phone = testPhone();
    const a = api.client();
    const signedIn = await a.signIn(phone, redis);
    const old = cookie(signedIn, 'kramik_at').split(';')[0]!;
    await a.post('/auth/logout').expect(200);
    await api.client().get('/me').set('Cookie', old).expect(401);
    const p2 = testPhone();
    const b = api.client();
    await b.signIn(p2, redis);
    await db.user.update({ where: { phone: p2 }, data: { status: 'SUSPENDED' } });
    await b.get('/me').expect(401);
  });

  it("lists own sessions and cannot revoke another user's", async () => {
    const a = api.client();
    const b = api.client();
    await a.signIn(testPhone(), redis);
    await b.signIn(testPhone(), redis);
    const [mine] = (await a.get('/me/sessions').expect(200)).body.data;
    expect(mine.current).toBe(true);
    await b.del(`/me/sessions/${mine.id}`).expect(404);
    await a.get('/me').expect(200);
  });
});

describe('request hardening', () => {
  it('rejects unsafe requests without the client header or from foreign origins', async () => {
    const c = api.client();
    await c.agent.post('/api/v1/auth/logout').expect(403);
    await c.post('/auth/logout').set('Origin', 'https://evil.example').expect(403);
    await c.post('/auth/logout').set('Origin', 'http://localhost:3100').expect(200);
  });
  it('rejects unknown profile fields and malformed JSON', async () => {
    const c = api.client();
    await c.signIn(testPhone(), redis);
    await c.patch('/me', { status: 'ACTIVE', phone: '+919999999999' }).expect(422);
    expect((await c.patch('/me', { name: 'Asha', language: 'hi' }).expect(200)).body.data).toMatchObject({
      name: 'Asha',
      language: 'hi',
    });
    const r = await c.agent
      .post('/api/v1/auth/otp/request')
      .set('x-kramik-client', 't')
      .set('content-type', 'application/json')
      .send('{bad')
      .expect(400);
    expect(r.body.error.code).toBe('MALFORMED_REQUEST');
  });
});
