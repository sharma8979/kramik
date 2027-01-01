import { createDb, createRedis } from '@kramik/server';
import { DEMO_USERS, seedId } from '../../prisma/seed';
import { Client, config, startApi, testPhone } from './helpers';

const db = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
let api: Awaited<ReturnType<typeof startApi>>;
const as: Record<string, Client> = {};
beforeAll(async () => {
  await redis.connect();
  api = await startApi();
  for (const [k, phone] of Object.entries(DEMO_USERS)) await (as[k] = api.client()).signIn(phone, redis);
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});
const neem = seedId('branch:neem');
const kanghi = seedId('branch:kanghi');

it('every route is authenticated unless on the public allow-list', async () => {
  const doc = (await api.client().agent.get('/api/docs/json').expect(200)).body as {
    paths: Record<string, Record<string, unknown>>;
  };
  const open = [
    '/auth/otp/request',
    '/auth/otp/verify',
    '/auth/refresh',
    '/auth/logout',
    // For people who lost their number: a code sent to the new number and the recovery code; see recovery.test.ts.
    '/auth/recover',
    '/categories',
    '/businesses',
    '/businesses/{id}',
    '/businesses/{id}/reviews',
    '/localities',
    '/photos/{id}',
    '/branches/{id}',
    '/branches/{id}/availability',
    '/guest-sessions',
    '/guest-sessions/current',
    '/shared/{token}',
    // The waiting-room screen: tokens and counters only, behind a link that cannot be guessed.
    '/displays/{token}',
    // The payment provider has no account here. A wrong or missing signature is refused with 403;
    // payments.test.ts covers that.
    '/webhooks/payment',
    '/health/live',
    '/health/ready',
  ];
  const found = Object.entries(doc.paths).flatMap(([p, ms]) =>
    Object.keys(ms).map((m) => [m, p.replace('/api/v1', '')] as const),
  );
  expect(found.length).toBeGreaterThan(10);
  for (const [m, p] of found) {
    if (open.includes(p)) continue;
    const res = await api.client()[m === 'delete' ? 'del' : (m as 'get')](p.replace('{id}', neem));
    expect([p, res.status]).toEqual([p, 401]);
  }
});

it('scopes provider data to the tenant and hides foreign branches', async () => {
  expect(
    (await as.owner!.get('/provider/branches').expect(200)).body.data.map((b: { id: string }) => b.id),
  ).toEqual([neem]);
  await as.owner!.get(`/provider/branches/${neem}`).expect(200);
  await as.owner!.get(`/provider/branches/${kanghi}`).expect(404);
  await as.receptionist!.get(`/provider/branches/${kanghi}`).expect(404);
  await as.professional!.get(`/provider/branches/${neem}`).expect(200);
  expect((await as.customer!.get('/provider/branches').expect(200)).body.data).toEqual([]);
  await as.customer!.get(`/provider/branches/${neem}`).expect(404);
  await as.admin!.get(`/provider/branches/${neem}`).expect(404); // platform power is not tenant membership
  await as.owner!.get('/provider/branches/not-a-uuid').expect(404);
});

it('limits platform routes to platform roles', async () => {
  const page = (await as.admin!.get('/admin/audit?limit=2').expect(200)).body.data;
  expect(page.items).toHaveLength(2);
  const next = (await as.admin!.get(`/admin/audit?limit=2&cursor=${page.nextCursor}`).expect(200)).body.data;
  expect(next.items[0].id).not.toBe(page.items[1].id);
  for (const k of ['customer', 'owner', 'receptionist', 'professional'])
    await as[k]!.get('/admin/audit').expect(403);
});

it('revoking a membership takes effect on the next request', async () => {
  const phone = testPhone();
  const c = api.client();
  await c.signIn(phone, redis);
  const user = await db.user.findUniqueOrThrow({ where: { phone } });
  const m = await db.membership.create({
    data: { userId: user.id, roleId: seedId('role:receptionist'), businessId: seedId('biz:neem') },
  });
  await c.get(`/provider/branches/${neem}`).expect(200);
  await db.membership.update({ where: { id: m.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
  await c.get(`/provider/branches/${neem}`).expect(404);
});

it('serves categories publicly and marks unapproved ones as not bookable', async () => {
  const cats = (await api.client().get('/categories').expect(200)).body.data as {
    slug: string;
    bookable: boolean;
  }[];
  // Another test file may be trying out a category of its own at this moment.
  const ours = cats.filter((c) => !/^t(est)?-/.test(c.slug));
  expect(ours).toHaveLength(5);
  expect(ours.filter((c) => c.bookable).map((c) => c.slug)).toEqual(['salons']);
});
