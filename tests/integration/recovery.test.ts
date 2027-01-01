import { createDb, createRedis, devMessages } from '@kramik/server';
import { config, startApi, testPhone, userId, wrong, type Client } from './helpers';
import { makeShop } from './shop';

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
const signedIn = async (phone = testPhone()) => {
  const c = api.client();
  await c.signIn(phone, redis);
  return { c, phone, id: await userId(db, phone) };
};
const codeOf = async (c: Client) => (await c.post('/me/recovery-code').expect(200)).body.data.code as string;
/** Everything right except what a test changes. */
const recover = async (phone: string, recoveryCode: string, o: { code?: (c: string) => string } = {}) => {
  const c = api.client();
  const ch = await c.challenge(phone, redis, 'RECOVER');
  const code = o.code ? o.code(ch.code) : ch.code;
  return { c, ch, res: await c.post('/auth/recover', { challengeId: ch.id, code, recoveryCode }) };
};

describe('moving an account to another number', () => {
  it('moves while signed in, signs every other device out, and warns the old number', async () => {
    const { c, phone, id } = await signedIn();
    const elsewhere = api.client();
    await redis.del(`rl:otp:resend:${phone}`);
    await elsewhere.signIn(phone, redis);
    const next = testPhone();
    const ch = await c.challenge(next, redis, 'CHANGE_PHONE');
    const res = await c.post('/me/phone', { challengeId: ch.id, code: ch.code }).expect(200);
    expect(res.body.data).toMatchObject({ id, phone: next });
    await c.get('/me').expect(200);
    await elsewhere.get('/me').expect(401);
    const told = (await devMessages(redis)).filter((m) => m.to === `•••• ${phone.slice(-4)}`);
    expect(told.some((m) => m.title === 'Your account has a new number')).toBe(true);
    // The old number is free again, and whoever has it now gets an account of their own.
    const later = await signedIn(phone).catch(async () => {
      await redis.del(`rl:otp:resend:${phone}`);
      return signedIn(phone);
    });
    expect(later.id).not.toBe(id);
  });

  it('accepts a code only for the purpose it was asked for', async () => {
    const { c, id, phone } = await signedIn();
    const login = await c.challenge(testPhone(), redis);
    await c.post('/me/phone', { challengeId: login.id, code: login.code }).expect(401);
    const change = await c.challenge(testPhone(), redis, 'CHANGE_PHONE');
    await api.client().post('/auth/otp/verify', { challengeId: change.id, code: change.code }).expect(401);
    await c.post('/me/phone', { challengeId: change.id, code: wrong(change.code) }).expect(401);
    expect((await db.user.findUniqueOrThrow({ where: { id } })).phone).toBe(phone);
  });

  it('asks for a recent sign-in, here and for a recovery code', async () => {
    const { c, id } = await signedIn();
    await db.authSession.updateMany({
      where: { userId: id },
      data: { createdAt: new Date(Date.now() - 16 * 60_000) },
    });
    const ch = await c.challenge(testPhone(), redis, 'CHANGE_PHONE');
    const res = await c.post('/me/phone', { challengeId: ch.id, code: ch.code }).expect(403);
    expect(res.body.error.code).toBe('SIGN_IN_AGAIN');
    await c.post('/me/recovery-code').expect(403);
  });

  it('never takes a number whose account is in use, but may close an empty one', async () => {
    const shop = await makeShop(db);
    const used = (await db.user.findUniqueOrThrow({ where: { id: shop.ownerId } })).phone!;
    const a = await signedIn();
    const ch = await a.c.challenge(used, redis, 'CHANGE_PHONE');
    const no = await a.c.post('/me/phone', { challengeId: ch.id, code: ch.code }).expect(409);
    expect(no.body.error.code).toBe('NUMBER_IN_USE');
    expect((await db.user.findUniqueOrThrow({ where: { id: shop.ownerId } })).phone).toBe(used);

    const empty = await signedIn();
    await redis.del(`rl:otp:resend:${empty.phone}`);
    const ok = await a.c.challenge(empty.phone, redis, 'CHANGE_PHONE');
    await a.c.post('/me/phone', { challengeId: ok.id, code: ok.code }).expect(200);
    expect(await userId(db, empty.phone)).toBe(a.id);
    expect(await db.user.findUniqueOrThrow({ where: { id: empty.id } })).toMatchObject({
      status: 'DELETED',
      phone: null,
    });
    await empty.c.get('/me').expect(401);
  });
});

describe('recovery without the old number', () => {
  it('needs both the code to the new number and the recovery code, and works once', async () => {
    const { c, id, phone } = await signedIn();
    expect((await c.get('/me/recovery-code').expect(200)).body.data).toEqual({ madeAt: null });
    const code = await codeOf(c);
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){3}[0-9A-HJKMNP-TV-Z]{5}$/);
    // Only a digest is stored, and the code cannot be read again.
    const stored = JSON.stringify(await db.user.findUniqueOrThrow({ where: { id } }));
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(code.replaceAll('-', ''));
    expect(JSON.stringify((await c.get('/me/recovery-code')).body)).not.toContain(code);

    const next = testPhone();
    const bad = await recover(next, 'AAAAA-AAAAA-AAAAA-AAAAA');
    expect(bad.res.status).toBe(422);
    expect(bad.res.body.error.code).toBe('RECOVERY_INVALID');
    // A wrong recovery code does not use up the code sent to the phone.
    const retry = await bad.c.post('/auth/recover', {
      challengeId: bad.ch.id,
      code: bad.ch.code,
      // Written by hand: small letters, no lines between the groups.
      recoveryCode: code.toLowerCase().replaceAll('-', ' '),
    });
    expect(retry.status).toBe(200);
    expect((await bad.c.get('/me').expect(200)).body.data).toMatchObject({ id, phone: next });
    await c.get('/me').expect(401);
    expect(await db.user.count({ where: { phone } })).toBe(0);
    expect((await bad.c.get('/me/recovery-code')).body.data).toEqual({ madeAt: null });

    const again = await recover(testPhone(), code);
    expect(again.res.status).toBe(422);
    const wrongSms = await recover(testPhone(), code, { code: wrong });
    expect(wrongSms.res.status).toBe(401);
  });

  it('a newer recovery code ends the one before', async () => {
    const { c, id } = await signedIn();
    const [first, second] = [await codeOf(c), await codeOf(c)];
    expect((await recover(testPhone(), first)).res.status).toBe(422);
    const { res, c: mine } = await recover(testPhone(), second);
    expect(res.status).toBe(200);
    expect((await mine.get('/me')).body.data.id).toBe(id);
  });

  it('gives the account to one of two people who send the same recovery code at once', async () => {
    const { c, id } = await signedIn();
    const code = await codeOf(c);
    const both = await Promise.all([recover(testPhone(), code), recover(testPhone(), code)]);
    expect(both.map((b) => b.res.status).sort()).toEqual([200, 422]);
    expect(await db.authSession.count({ where: { userId: id, revokedAt: null } })).toBe(1);
  });

  it('does not open a suspended account', async () => {
    const { c, id, phone } = await signedIn();
    const code = await codeOf(c);
    await db.user.update({ where: { id }, data: { status: 'SUSPENDED' } });
    expect((await recover(testPhone(), code)).res.status).toBe(403);
    expect((await db.user.findUniqueOrThrow({ where: { id } })).phone).toBe(phone);
  });
});
