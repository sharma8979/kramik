import { createDb, type Db } from '@kramik/server';
import type { DisplayLinkView, DisplayView } from '@kramik/shared';
import { config, startApi, type Client } from './helpers';
import { act, actAs, addMember, book, bringIn, data, holdBody, makeShop, pinOf, type Shop } from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
beforeAll(async () => {
  api = await startApi();
  db = createDb(config.DATABASE_URL);
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
});
const signedIn = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
const link = async (staff: Client, shop: Shop, enabled = true) =>
  data<DisplayLinkView>(await staff.post(`/provider/branches/${shop.branchId}/display`, { enabled })).path;
const show = (path: string) => api.client().get(path.replace('/display/', '/displays/'));

it('shows tokens and counters to the room, and nothing about anyone', async () => {
  const shop = await makeShop(db, { staff: [['cut'], ['cut']] });
  const staff = await signedIn(shop.ownerId);
  const path = (await link(staff, shop))!;
  const people = [];
  for (let i = 0; i < 6; i++) {
    const c = await signedIn();
    people.push({ c, b: await book(c, holdBody(shop)) });
  }
  const [a, b] = people;
  await bringIn(staff, a!.b.id);
  const pin = await pinOf(a!.c, a!.b.id);
  data(await act(staff, a!.b.id, 'start', { pin }));
  data(await act(staff, b!.b.id, 'call'));
  const res = await show(path);
  const d = data<DisplayView>(res);
  expect(d.serving.map((s) => [s.token, s.state])).toEqual([
    [2, 'CALLED'],
    [1, 'IN_SERVICE'],
  ]);
  expect(new Set(d.serving.map((s) => s.station))).toEqual(new Set(['Pro 1', 'Pro 2']));
  expect(d.next.map((n) => n.token)).toEqual([3, 4, 5]);
  expect(d.upcoming).toEqual([6]);
  expect(d.checkIn.path).toMatch(new RegExp(`^/check-in/${shop.branchId}\\?c=`));
  for (const secret of ['Asha', 'Kumari', '+91', '"cut"', pin, a!.b.id, b!.b.id, b!.b.reference])
    expect(res.text).not.toContain(secret);
});

it('stops an old link as soon as there is a new one, or when the screen is turned off', async () => {
  const shop = await makeShop(db);
  const staff = await signedIn(shop.ownerId);
  expect(data<DisplayLinkView>(await staff.get(`/provider/branches/${shop.branchId}/display`))).toEqual({
    enabled: false,
    path: null,
  });
  const old = (await link(staff, shop))!;
  const now = (await link(staff, shop))!;
  expect((await show(old)).status).toBe(404);
  expect((await show(now)).status).toBe(200);
  // Shown once: afterwards only that a link exists.
  expect(data<DisplayLinkView>(await staff.get(`/provider/branches/${shop.branchId}/display`))).toEqual({
    enabled: true,
    path: null,
  });
  expect(await link(staff, shop, false)).toBeNull();
  expect((await show(now)).status).toBe(404);
  const desk = await signedIn(await addMember(db, shop, 'receptionist'));
  expect((await desk.post(`/provider/branches/${shop.branchId}/display`, { enabled: true })).status).toBe(
    403,
  );
});

it('hides an order that nobody is keeping up to date', async () => {
  const shop = await makeShop(db);
  const staff = await signedIn(shop.ownerId);
  const path = (await link(staff, shop))!;
  await book(await signedIn(), holdBody(shop));
  await db.branch.update({
    where: { id: shop.branchId },
    data: { lastQueueHeartbeat: new Date(Date.now() - 3600_000) },
  });
  expect(data<DisplayView>(await show(path))).toMatchObject({ stale: true, next: [], upcoming: [] });
});
