import { createDb, type Db } from '@kramik/server';
import type { AvailabilityView, BookingView, JobBoard, WalkInView } from '@kramik/shared';
import { config, startApi, type Client } from './helpers';
import {
  act,
  actAs,
  addMember,
  board,
  book,
  code,
  data,
  dropOffCategory,
  holdBody,
  makeShop,
  pinOf,
  type Shop,
} from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
let categoryId: string;
beforeAll(async () => {
  api = await startApi();
  db = createDb(config.DATABASE_URL);
  categoryId = await dropOffCategory(db);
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
const MODES = { rules: { bookingModes: ['LIVE_QUEUE' as const, 'FIXED' as const, 'DROP_OFF' as const] } };
const open = async (o: Parameters<typeof makeShop>[1] = {}) => {
  const shop = await makeShop(db, { categoryId, ...MODES, ...o });
  return { shop, staff: await signedIn(shop.ownerId) };
};
const days = async (shop: Shop) =>
  data<AvailabilityView>(
    await api.client().get(`/branches/${shop.branchId}/availability?serviceIds=${shop.services.cut}`),
  ).dropOff!;
const drop = (shop: Shop, date: string) => holdBody(shop, { mode: 'DROP_OFF', date });
const job = (staff: Client, id: string, action: string, o: object = {}) =>
  act(staff, id, 'job', { action, ...o });
const jobs = async (staff: Client, shop: Shop, scope = 'open') =>
  data<JobBoard>(await staff.get(`/provider/branches/${shop.branchId}/jobs?scope=${scope}`)).jobs;
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();
const view = async (c: Client, id: string) => data<BookingView>(await c.get(`/bookings/${id}`));

it('goes from booking to collection, with the customer following each step', async () => {
  const { shop, staff } = await open();
  const c = await signedIn();
  const { days: list } = await days(shop);
  const b = await book(c, drop(shop, list[1]!.date));
  expect(b.track).toMatchObject({ mode: 'DROP_OFF', status: 'SCHEDULED' });
  expect(b.job).toMatchObject({ stage: null, agreedMinor: 15_000 });
  // It is not a turn: it never appears in the queue and cannot be called.
  expect((await board(staff, shop, list[1]!.date)).entries).toEqual([]);
  expect((await act(staff, b.id, 'call')).status).toBe(409);
  expect((await jobs(staff, shop))[0]).toMatchObject({ bookingId: b.id, stage: null, actions: ['RECEIVE'] });

  expect((await job(staff, b.id, 'READY')).status).toBe(409);
  expect((await job(staff, b.id, 'RECEIVE', { estimatedPickup: new Date(0).toISOString() })).status).toBe(
    422,
  );
  data(await job(staff, b.id, 'RECEIVE', { estimatedPickup: tomorrow() }));
  data(await job(staff, b.id, 'START'));
  data(await job(staff, b.id, 'DELAY', { note: 'Waiting for a part', estimatedPickup: tomorrow() }));
  expect((await view(c, b.id)).job).toMatchObject({ stage: 'DELAYED' });
  expect((await view(c, b.id)).actions).toMatchObject({ pin: false, checkIn: false });
  data(await job(staff, b.id, 'READY'));
  const ready = await view(c, b.id);
  expect(ready.job!.timeline.map((e) => e.stage)).toEqual(['INTAKE', 'IN_PROGRESS', 'DELAYED', 'READY']);
  expect(ready.actions.pin).toBe(true);
  // Handing over needs the customer's PIN.
  expect((await job(staff, b.id, 'COLLECT')).status).toBe(422);
  expect((await job(staff, b.id, 'COLLECT', { pin: '000000' })).status).toBe(422);
  data(await job(staff, b.id, 'COLLECT', { pin: await pinOf(c, b.id) }));
  expect((await view(c, b.id)).service).toMatchObject({ outcome: 'DONE', finalAmountMinor: 15_000 });
  data(await job(staff, b.id, 'CLOSE'));
  expect(await jobs(staff, shop)).toEqual([]);
  expect((await jobs(staff, shop, 'done'))[0]).toMatchObject({ stage: 'CLOSED', actions: [] });
});

it('never goes on at a price the customer has not agreed to', async () => {
  const { shop, staff } = await open({ versions: { cut: { pricingMode: 'QUOTE', priceMinor: 0 } } });
  const [c, stranger] = [await signedIn(), await signedIn()];
  const { id } = await book(c, drop(shop, (await days(shop)).days[0]!.date));
  data(await job(staff, id, 'RECEIVE', { estimatedPickup: tomorrow() }));
  expect((await job(staff, id, 'START')).status).toBe(409);
  data(await job(staff, id, 'QUOTE', { amountMinor: 80_000, description: 'New brake pads' }));
  const first = (await view(c, id)).job!.quote!;
  expect(first).toMatchObject({ amountMinor: 80_000 });
  // The shop cannot say yes for someone who can answer themselves.
  expect((await job(staff, id, 'APPROVE', { note: 'She said yes' })).status).toBe(409);
  data(await job(staff, id, 'QUOTE', { amountMinor: 95_000, description: 'Brake pads and discs' }));
  const answer = (who: Client, quoteId: string, body: object) =>
    who.post(`/bookings/${id}/quotes/${quoteId}`, body);
  // An answer to the old price does not count for the new one.
  expect((await answer(c, first.id, { approve: true, amountMinor: 80_000 })).status).toBe(409);
  const { quote } = (await view(c, id)).job!;
  expect((await answer(c, quote!.id, { approve: true, amountMinor: 80_000 })).status).toBe(409);
  expect((await answer(stranger, quote!.id, { approve: true, amountMinor: 95_000 })).status).toBe(404);
  data(await answer(c, quote!.id, { approve: true, amountMinor: 95_000 }));
  data(await answer(c, quote!.id, { approve: true, amountMinor: 95_000 }));
  data(await job(staff, id, 'START'));
  // Extra work half-way stops the job until there is a new yes. After a no, it can only be given back or re-priced.
  data(await job(staff, id, 'QUOTE', { amountMinor: 200_000, description: 'New gearbox too' }));
  expect((await job(staff, id, 'READY')).status).toBe(409);
  const more = (await view(c, id)).job!.quote!;
  data(await answer(c, more.id, { approve: false, amountMinor: 200_000 }));
  expect((await view(c, id)).job).toMatchObject({ stage: 'INSPECTION', agreedMinor: 95_000, quote: null });
  data(await job(staff, id, 'RETURN', { note: 'Customer does not want the work' }));
  data(await job(staff, id, 'COLLECT', { pin: await pinOf(c, id) }));
  expect((await view(c, id)).service).toMatchObject({ outcome: 'STOPPED_EARLY', finalAmountMinor: 0 });
});

it('takes only as many as fit in a day, also when everyone asks at once', async () => {
  const { shop, staff } = await open();
  expect((await staff.post(`/provider/branches/${shop.branchId}/drop-off-limit`, { perDay: 2 })).status).toBe(
    200,
  );
  const date = (await days(shop)).days[1]!.date;
  const people = await Promise.all([1, 2, 3, 4].map(() => signedIn()));
  const holds = await Promise.all(people.map((c) => c.post('/booking-holds', drop(shop, date))));
  const results = await Promise.all(
    holds.map((h, i) =>
      h.status === 201
        ? people[i]!.keyed('/bookings', { holdId: data<{ id: string }>(h, 201).id })
        : Promise.resolve(h),
    ),
  );
  expect(results.filter((r) => r.status === 201)).toHaveLength(2);
  expect((await days(shop)).days.find((d) => d.date === date)!.left).toBe(0);
  expect((await people[0]!.post('/booking-holds', drop(shop, date))).status).toBe(409);
  const desk = await signedIn(await addMember(db, shop, 'receptionist'));
  expect((await desk.post(`/provider/branches/${shop.branchId}/drop-off-limit`, { perDay: 50 })).status).toBe(
    403,
  );
});

it('takes something left by a person without a phone, and says how it was handed back', async () => {
  const { shop, staff } = await open({ versions: { cut: { pricingMode: 'QUOTE', priceMinor: 0 } } });
  const { bookingId: id } = data<WalkInView>(
    await staff.keyed('/provider/walk-ins', {
      branchId: shop.branchId,
      serviceIds: [shop.services.cut],
      label: 'Red scooter',
      dropOff: true,
    }),
    201,
  );
  data(await job(staff, id, 'RECEIVE', { estimatedPickup: tomorrow() }));
  data(await job(staff, id, 'QUOTE', { amountMinor: 40_000, description: 'Puncture and wash' }));
  data(await job(staff, id, 'APPROVE', { note: 'Agreed at the counter' }));
  data(await job(staff, id, 'START'));
  data(await job(staff, id, 'READY'));
  expect(code(await job(staff, id, 'COLLECT', { exception: 'NO_PHONE' }))).toBe('VALIDATION_FAILED');
  data(await job(staff, id, 'COLLECT', { exception: 'NO_PHONE', note: 'Checked the number plate' }));
  expect(await db.booking.findUniqueOrThrow({ where: { id } })).toMatchObject({
    status: 'COMPLETED',
    finalAmountMinor: 40_000,
  });
});

it('is refused where the shop does not offer it', async () => {
  const shop = await makeShop(db);
  const c = await signedIn();
  const r = await c.post('/booking-holds', drop(shop, new Date().toISOString().slice(0, 10)));
  expect(r.status).toBe(409);
});
