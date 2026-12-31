import { createDb, createRedis } from '@kramik/server';
import type { BusinessDetail, ListingView, Page } from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import { seedId } from '../../prisma/seed';
import { config, startApi, testPhone, type Client } from './helpers';
import { actAs, code, data, holdBody, makeShop, minutesFromNow, type Shop } from './shop';

const db = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
let api: Awaited<ReturnType<typeof startApi>>;
let guest: Client;
let categoryId: string;
// Bengaluru: far from the seeded Delhi businesses, so other suites cannot affect these results.
const HERE = { lat: 12.9716, lng: 77.5946 };
const ALWAYS = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '24:00']]]),
);

interface Fixture {
  name: string;
  north?: number;
  price?: number;
  hours?: object;
  status?: 'VERIFIED' | 'PENDING' | 'SUSPENDED';
  category?: string;
}
/** `north` is in metres from HERE. */
async function make({
  name,
  north = 0,
  price = 10_000,
  hours = ALWAYS,
  status = 'VERIFIED',
  category = categoryId,
}: Fixture) {
  const id = randomUUID();
  const branchId = randomUUID();
  await db.business.create({
    data: {
      id,
      name,
      slug: id,
      categoryId: category,
      ownerId: seedId('user:otherOwner'),
      verificationStatus: status,
    },
  });
  await db.$executeRaw`INSERT INTO branches (id, business_id, name, address_line, locality, city, pin_code, location, opening_rules, updated_at)
    VALUES (${branchId}::uuid, ${id}::uuid, 'Main', 'x', 'Indiranagar', 'Bengaluru', '560038',
      ST_SetSRID(ST_MakePoint(${HERE.lng}, ${HERE.lat + north / 111_000}), 4326)::geography, ${JSON.stringify(hours)}::jsonb, now())`;
  const service = await db.service.create({
    data: { branchId, categoryId: category, name: 'Trim 100%', nameHi: 'ट्रिम' },
  });
  await db.serviceVersion.create({
    data: {
      serviceId: service.id,
      version: 1,
      priceMinor: price,
      durationMin: 20,
      durationLowMin: 15,
      durationHighMin: 30,
      requiredResourceTypes: ['STAFF'],
    },
  });
  return { id, branchId, serviceId: service.id };
}
const search = async (params: Record<string, string | number>) => {
  const res = await guest
    .get(`/businesses?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`)
    .expect(200);
  return (res.body as { data: Page<ListingView> }).data;
};
const near = (extra: Record<string, string | number> = {}) =>
  search({ ...HERE, category: 'test-salons', ...extra });
const names = (p: Page<ListingView>) => p.items.map((i) => i.name);
let a: Awaited<ReturnType<typeof make>>, c: typeof a;

beforeAll(async () => {
  await redis.connect();
  api = await startApi();
  guest = api.client();
  categoryId = (
    await db.category.create({
      data: { slug: 'test-salons', name: 'Test salons', parentId: seedId('cat:salons') },
    })
  ).id;
  a = await make({ name: 'Alpha', north: 500, price: 30_000 });
  await make({ name: 'Bravo', north: 2_000, price: 10_000, hours: {} });
  c = await make({ name: 'Charlie', north: 6_000, price: 20_000 });
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});

it('finds businesses by distance, radius and sort', async () => {
  const all = await near({ sort: 'nearest' });
  expect(names(all)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  all.items.forEach((i, n) => expect(Math.abs(i.distanceM! - [500, 2000, 6000][n]!)).toBeLessThan(40));
  expect(names(await near({ sort: 'nearest', radiusKm: 3 }))).toEqual(['Alpha', 'Bravo']);
  expect(names(await near({ sort: 'price' }))).toEqual(['Bravo', 'Charlie', 'Alpha']);
  expect(names(await near({ sort: 'name' }))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  // Bravo is nearer than Charlie, but closed: 2 km + 3 is still ahead of 6 km.
  expect(names(await near())).toEqual(['Alpha', 'Bravo', 'Charlie']);
  // Without a location there is no distance, rather than a made-up one.
  expect((await search({ category: 'test-salons' })).items.every((i) => i.distanceM === null)).toBe(true);
});

it('filters by price, opening, words and parent category; wildcards are literal', async () => {
  expect(names(await near({ maxPriceMinor: 20_000, sort: 'name' }))).toEqual(['Bravo', 'Charlie']);
  expect(names(await near({ openNow: 'true', sort: 'name' }))).toEqual(['Alpha', 'Charlie']);
  expect(names(await near({ q: 'charl' }))).toEqual(['Charlie']);
  expect(names(await near({ q: 'ट्रिम' }))).toHaveLength(3);
  expect(names(await near({ q: 'indiranagar' }))).toHaveLength(3);
  expect(names(await near({ q: '100%' }))).toHaveLength(3);
  expect(names(await near({ q: '1%0' }))).toHaveLength(0);
  expect(names(await near({ q: "x' OR 1=1 --" }))).toHaveLength(0);
  expect(names(await search({ ...HERE, category: 'salons' }))).toHaveLength(3);
  expect(names(await near({ mode: 'DROP_OFF' }))).toHaveLength(0);
  expect(names(await near({ mode: 'LIVE_QUEUE' }))).toHaveLength(3);
  expect(names(await near({ minRating: 1 }))).toHaveLength(0);
});

it('pages through every sort without repeats or gaps', async () => {
  for (const sort of ['best', 'nearest', 'price', 'rating', 'name']) {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Page<ListingView> = await near({ sort, limit: 1, ...(cursor ? { cursor } : {}) });
      seen.push(...names(p));
      cursor = p.nextCursor;
    } while (cursor && seen.length < 10);
    expect({ sort, seen: seen.sort() }).toEqual({ sort, seen: ['Alpha', 'Bravo', 'Charlie'] });
  }
});

it('rejects unusable queries clearly', async () => {
  for (const q of [
    'lat=12.9',
    'lat=77.5&lng=12.9',
    'sort=nearest',
    'cursor=nonsense',
    'radiusKm=900',
    'limit=5000',
  ])
    await guest.get(`/businesses?${q}`).expect(422);
});

it('never lists or reveals an unreviewed, suspended or switched-off business', async () => {
  const pending = await make({ name: 'Pending', status: 'PENDING' });
  const suspended = await make({ name: 'Suspended', status: 'SUSPENDED' });
  const off = await db.category.create({
    data: { slug: 'test-off', name: 'Off', status: 'DISABLED', parentId: seedId('cat:salons') },
  });
  const hidden = await make({ name: 'Hidden', category: off.id });
  const found = names(await search({ ...HERE }));
  for (const [name, x] of Object.entries({ Pending: pending, Suspended: suspended, Hidden: hidden })) {
    expect(found).not.toContain(name);
    await guest.get(`/businesses/${x.id}`).expect(404);
  }
  await guest.get('/businesses/not-a-uuid').expect(404);
});

it('shows full details with current prices, and labels only demo data as demo', async () => {
  const res = await guest.get(`/businesses/${a.id}`).expect(200);
  const d = (res.body as { data: BusinessDetail }).data;
  expect(d).toMatchObject({ name: 'Alpha', isDemo: false, rating: { average: null, count: 0 } });
  expect(d.branches[0]).toMatchObject({ openNow: true, wait: null, policy: { graceMinutes: 7 } });
  expect(d.branches[0]!.services[0]).toMatchObject({
    version: 1,
    pricing: { mode: 'FIXED', priceMinor: 30_000 },
  });
  expect(res.text).not.toMatch(/owner|phone":"\+91/i);
  const demo = await guest.get(`/businesses/${seedId('biz:neem')}`).expect(200);
  expect((demo.body as { data: BusinessDetail }).data.isDemo).toBe(true);
});

it('knows opening hours in the branch time zone, including breaks, midnight and closures', async () => {
  const x = await make({
    name: 'Hours',
    north: 300_000,
    hours: {
      mon: [
        ['09:00', '13:00'],
        ['15:00', '24:00'],
      ],
    },
  });
  const open = async (iso: string) =>
    (
      await db.$queryRaw<{ o: boolean }[]>`SELECT branch_open_at(${x.branchId}::uuid, ${iso}::timestamptz) o`
    )[0]!.o;
  // 4 January 2027 is a Monday. 09:00 in India is 03:30 UTC.
  expect(await open('2027-01-04T08:59:59+05:30')).toBe(false);
  expect(await open('2027-01-04T03:30:00Z')).toBe(true);
  expect(await open('2027-01-04T13:00:00+05:30')).toBe(false);
  expect(await open('2027-01-04T23:59:00+05:30')).toBe(true);
  expect(await open('2027-01-05T00:00:00+05:30')).toBe(false);
  await db.availabilityException.create({
    data: {
      branchId: x.branchId,
      type: 'HOLIDAY',
      startAt: new Date('2027-01-04T10:00:00+05:30'),
      endAt: new Date('2027-01-04T11:00:00+05:30'),
    },
  });
  expect(await open('2027-01-04T10:30:00+05:30')).toBe(false);
  expect(await open('2027-01-04T11:00:00+05:30')).toBe(true);
  await db.branch.update({ where: { id: x.branchId }, data: { availability: 'TEMPORARILY_CLOSED' } });
  expect(await open('2027-01-04T12:00:00+05:30')).toBe(false);
});

it('suggests places from listed branches', async () => {
  const res = await guest.get('/localities?q=5600').expect(200);
  const [place] = (res.body as { data: { locality: string; lat: number }[] }).data;
  expect(place!.locality).toBe('Indiranagar');
  expect(place!.lat).toBeGreaterThan(12);
});

it('keeps favourites private, repeatable and limited to listed businesses', async () => {
  const [me, other] = [api.client(), api.client()];
  await me.signIn(testPhone(), redis);
  await other.signIn(testPhone(), redis);
  await guest.post('/me/favourites', { businessId: a.id }).expect(401);
  await Promise.all([1, 2, 3].map(() => me.post('/me/favourites', { businessId: a.id }).expect(201)));
  await me.post('/me/favourites', { businessId: c.id }).expect(201);
  await me.post('/me/favourites', { businessId: randomUUID() }).expect(404);
  const list = async (who: Client) =>
    ((await who.get('/me/favourites').expect(200)).body as { data: ListingView[] }).data.map((i) => i.name);
  expect(await list(me)).toEqual(['Alpha', 'Charlie']);
  expect(await list(other)).toEqual([]);
  await other.del(`/me/favourites/${a.id}`).expect(200);
  await me.del(`/me/favourites/${c.id}`).expect(200);
  expect(await list(me)).toEqual(['Alpha']);
  await db.business.update({ where: { id: a.id }, data: { verificationStatus: 'SUSPENDED' } });
  expect(await list(me)).toEqual([]);
  await db.business.update({ where: { id: a.id }, data: { verificationStatus: 'VERIFIED' } });
});

describe('waits', () => {
  /** Kochi, away from the shops of every other test. `north` is in metres. */
  const place = (shop: Shop, north: number) =>
    db.$executeRaw`UPDATE branches SET location = ST_SetSRID(ST_MakePoint(76.27, ${9.98 + north / 111_000}), 4326)::geography
      WHERE id = ${shop.branchId}::uuid`;
  it('compares shops by running queues only, and never treats an unknown wait as none', async () => {
    const [far, near, silent] = [
      await makeShop(db),
      await makeShop(db),
      await makeShop(db, { operating: false }),
    ];
    await Promise.all([place(far, 3000), place(near, 200), place(silent, 100)]);
    const staff = api.client();
    await actAs(db, staff, near.ownerId);
    for (let i = 0; i < 2; i++)
      data(
        await staff.keyed('/provider/walk-ins', { branchId: near.branchId, serviceIds: [near.services.cut] }),
        201,
      );
    const owner = api.client();
    await actAs(db, owner, far.ownerId);
    data(await owner.post(`/provider/branches/${far.branchId}/admissions`, { paused: false }));

    const find = async (q: string) =>
      data<Page<ListingView>>(await guest.get(`/businesses?lat=9.98&lng=76.27&radiusKm=10&${q}`)).items;
    const ids = async (q: string) => (await find(q)).map((x) => x.branchId);
    expect(await ids('sort=nearest')).toEqual([silent.branchId, near.branchId, far.branchId]);
    expect(await ids('sort=wait')).toEqual([far.branchId, near.branchId, silent.branchId]);
    expect(await ids('sort=fastest')).toEqual([far.branchId, near.branchId, silent.branchId]);
    expect(await ids('availableNow=true')).toEqual([far.branchId]);
    const [a, b, c] = await find('sort=wait');
    expect(a!.wait).toMatchObject({ durationMin: 10, confidence: 'LIVE', fromMin: 0 });
    expect(b!.wait!.fromMin).toBeLessThan(40);
    expect(b!.wait!.toMin).toBeGreaterThan(40);
    expect(minutesFromNow(b!.wait!.start)).toBe(40);
    expect(c!.wait).toBeNull();
    // Two pages must join without a gap or a repeat, although the sort key moves with the clock.
    const first = data<Page<ListingView>>(
      await guest.get('/businesses?lat=9.98&lng=76.27&sort=wait&limit=2'),
    );
    expect(first.items).toHaveLength(2);
    expect((await find(`sort=wait&cursor=${first.nextCursor}`)).map((x) => x.branchId)).toEqual([
      silent.branchId,
    ]);

    const detail = data<BusinessDetail>(await guest.get(`/businesses/${near.businessId}`));
    expect(minutesFromNow(detail.branches[0]!.wait!.start)).toBe(40);
    data(await staff.post(`/provider/branches/${near.branchId}/admissions`, { paused: true }));
    expect(
      data<BusinessDetail>(await guest.get(`/businesses/${near.businessId}`)).branches[0]!.wait,
    ).toBeNull();
    expect((await guest.get('/businesses?sort=fastest')).status).toBe(422); // needs a place
  });
  it('offers only the ways to book that the category still allows', async () => {
    const shop = await makeShop(db);
    await place(shop, 40_000);
    const category = await db.category.create({
      data: { slug: randomUUID(), name: 'Appointments only', parentId: seedId('cat:salons') },
    });
    const rules = (await db.policyVersion.findFirstOrThrow({ where: { branchId: shop.branchId } }))
      .rules as object;
    await db.policyVersion.create({
      data: {
        categoryId: category.id,
        version: 1,
        rules: { ...rules, bookingModes: ['FIXED'] },
        effectiveAt: new Date(0),
      },
    });
    await db.business.update({ where: { id: shop.businessId }, data: { categoryId: category.id } });
    const detail = data<BusinessDetail>(await guest.get(`/branches/${shop.branchId}`));
    expect(detail.branches.map((b) => b.id)).toEqual([shop.branchId]);
    expect(detail.branches[0]!.policy.bookingModes).toEqual(['FIXED']);
    expect(detail.branches[0]!.team[0]!.serviceIds.sort()).toEqual(Object.values(shop.services).sort());
    expect((await guest.get(`/branches/${randomUUID()}`)).status).toBe(404);
    expect(code(await staffHold(shop))).toBe('CONFLICT');
  });
  const staffHold = async (shop: Shop) => {
    const c = api.client();
    await actAs(db, c);
    return c.post('/booking-holds', holdBody(shop));
  };
});
