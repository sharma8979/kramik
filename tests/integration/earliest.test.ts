import { createDb } from '@kramik/server';
import type { AvailabilityView, BusinessDetail, ListingView, Page } from '@kramik/shared';
import { config, startApi, type Client } from './helpers';
import { actAs, book, data, fixedBody, makeShop, slotIn, type Shop } from './shop';

const db = createDb(config.DATABASE_URL);
let api: Awaited<ReturnType<typeof startApi>>;
let guest: Client;
beforeAll(async () => {
  api = await startApi();
  guest = api.client();
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
});
const earliest = async (s: Shop) =>
  data<BusinessDetail>(await guest.get(`/businesses/${s.businessId}`)).branches[0]!.earliest;
/** What the booking page would offer first, for the shortest service. */
const offered = async (s: Shop) => {
  const a = data<AvailabilityView>(
    await guest.get(`/branches/${s.branchId}/availability?serviceIds=${s.services.beard}`),
  );
  return a.fixed.slots[0]?.startAt ?? null;
};
const minutes = (from: string, n: number) => new Date(Date.parse(from) + n * 60_000);

it('agrees with the booking page, before and after someone takes the first time', async () => {
  const shop = await makeShop(db);
  const first = (await earliest(shop))!;
  expect(first).toBe(await offered(shop));
  const c = api.client();
  await actAs(db, c);
  // Three hours in one piece from the first free time.
  await book(c, fixedBody(shop, first, { serviceIds: [shop.services.colour] }));
  const next = (await earliest(shop))!;
  expect(Date.parse(next)).toBeGreaterThanOrEqual(minutes(first, 60).getTime());
  expect(next).toBe(await offered(shop));
});

it('looks past a closure and a holiday of the only professional', async () => {
  const shop = await makeShop(db);
  const from = slotIn(0);
  await db.availabilityException.create({
    data: { branchId: shop.branchId, type: 'CLOSURE', startAt: new Date(), endAt: minutes(from, 120) },
  });
  expect(await earliest(shop)).toBe(minutes(from, 120).toISOString());
  await db.availabilityException.create({
    data: {
      branchId: shop.branchId,
      resourceId: shop.staff[0]!.resourceId,
      type: 'LEAVE',
      startAt: minutes(from, 100),
      endAt: minutes(from, 240),
    },
  });
  expect(await earliest(shop)).toBe(minutes(from, 240).toISOString());
});

it('gives nothing where no appointment can be made', async () => {
  const queueOnly = await makeShop(db, { rules: { bookingModes: ['LIVE_QUEUE'] } });
  const paused = await makeShop(db);
  await db.branch.update({ where: { id: paused.branchId }, data: { admissionsPaused: true } });
  const nobody = await makeShop(db, { staff: [] });
  for (const s of [queueOnly, paused, nobody]) expect(await earliest(s)).toBeNull();
});

it('finds shops with a free time on a day, and puts the earliest first', async () => {
  // A place of their own, so other test files cannot change the result.
  const here = { lat: '15.4909', lng: '73.8278' };
  const [soon, later, full] = [await makeShop(db), await makeShop(db), await makeShop(db)];
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  for (const s of [soon, later, full])
    await db.$executeRaw`UPDATE branches SET timezone = 'Asia/Kolkata',
      location = ST_SetSRID(ST_MakePoint(${Number(here.lng)}, ${Number(here.lat)}), 4326)::geography WHERE id = ${s.branchId}::uuid`;
  const at = (time: string) => new Date(`${day}T${time}:00+05:30`);
  const closed = (s: Shop, from: Date, to: Date) =>
    db.availabilityException.create({
      data: { branchId: s.branchId, type: 'CLOSURE', startAt: from, endAt: to },
    });
  await closed(later, new Date(), at('13:00'));
  await closed(full, new Date(), new Date(at('00:00').getTime() + 86_400_000));
  const find = async (o: Record<string, string>) =>
    data<Page<ListingView>>(
      await guest.get(`/businesses?${new URLSearchParams({ ...here, radiusKm: '2', ...o })}`),
    );
  const ids = (p: Page<ListingView>) => p.items.map((i) => i.id);

  expect(ids(await find({ sort: 'earliest' }))).toEqual([soon.businessId, later.businessId, full.businessId]);
  const onDay = await find({ date: day, sort: 'earliest' });
  expect(onDay.items.map((i) => [i.id, i.earliest])).toEqual([
    [soon.businessId, at('00:00').toISOString()],
    [later.businessId, at('13:00').toISOString()],
  ]);
  expect(ids(await find({ date: day, part: 'MORNING' }))).toEqual([soon.businessId]);
  // Pages must not lose or repeat anyone in this order.
  const one = await find({ sort: 'earliest', limit: '1' });
  const two = await find({ sort: 'earliest', limit: '1', cursor: one.nextCursor! });
  const three = await find({ sort: 'earliest', limit: '1', cursor: two.nextCursor! });
  expect([one, two, three].flatMap(ids)).toEqual([soon.businessId, later.businessId, full.businessId]);
  expect(three.nextCursor).toBeNull();
  await guest.get('/businesses?part=MORNING').expect(422);
});
