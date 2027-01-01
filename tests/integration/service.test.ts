import { createDb, type Db } from '@kramik/server';
import type { ActivityView, BookingView, CheckInCodeView, PinView, WalkInView } from '@kramik/shared';
import { config, startApi, wrong, type Client } from './helpers';
import {
  act,
  actAs,
  addMember,
  board,
  book,
  bringIn,
  code,
  data,
  fixedBody,
  holdBody,
  makeShop,
  minutesFromNow,
  pinOf,
  slotIn,
  type Shop,
} from './shop';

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
const open = async (o: Parameters<typeof makeShop>[1] = {}) => {
  const shop = await makeShop(db, o);
  return { shop, staff: await signedIn(shop.ownerId) };
};
/** A customer who has been called and has arrived. */
const ready = async (staff: Client, shop: Shop, o: object = {}) => {
  const c = await signedIn();
  const b = await book(c, holdBody(shop, o));
  await bringIn(staff, b.id);
  return { c, id: b.id, token: b.track.token };
};
const walkIn = async (staff: Client, shop: Shop, o: object = {}) =>
  data<WalkInView>(
    await staff.keyed('/provider/walk-ins', {
      branchId: shop.branchId,
      serviceIds: [shop.services.cut],
      ...o,
    }),
    201,
  );
const booking = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });
const events = async (id: string) =>
  (await db.serviceEvent.findMany({ where: { bookingId: id }, orderBy: { recordedAt: 'asc' } })).map(
    (e) => e.type,
  );
/** Moves the lock after too many wrong tries into the past. */
const coolDown = (id: string) =>
  db.servicePin.updateMany({
    where: { bookingId: id },
    data: { cooldownUntil: new Date(Date.now() - 1000) },
  });

describe('service PIN', () => {
  it('is shown only to the customer, only when they are called and have arrived', async () => {
    const { shop, staff } = await open();
    const [c, stranger] = [await signedIn(), await signedIn()];
    const { id } = await book(c, holdBody(shop));
    const { path } = data<{ path: string }>(await c.post(`/bookings/${id}/share`), 201);
    expect(code(await c.get(`/bookings/${id}/pin`))).toBe('INVALID_TRANSITION');
    data(await act(staff, id, 'call'));
    expect(code(await c.get(`/bookings/${id}/pin`))).toBe('INVALID_TRANSITION');
    expect(data<BookingView>(await c.get(`/bookings/${id}`)).actions.pin).toBe(false);
    data(await act(staff, id, 'check-in'));
    expect(data<BookingView>(await c.get(`/bookings/${id}`)).actions.pin).toBe(true);

    const res = await c.get(`/bookings/${id}/pin`);
    const { pin } = data<PinView>(res);
    expect(pin).toMatch(/^\d{6}$/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(await pinOf(c, id)).toBe(pin);
    // Neither the shop, nor a family member with the link, nor anyone else.
    for (const [who, status] of [
      [stranger, 404],
      [staff, 404],
      [api.client(), 401],
    ] as const)
      expect((await who.get(`/bookings/${id}/pin`)).status).toBe(status);
    const seen = [
      await c.get(`/bookings/${id}`),
      await api.client().get(path.replace('/g/', '/shared/')),
      await staff.get(`/provider/branches/${shop.branchId}/queue`),
      await staff.get(`/provider/branches/${shop.branchId}/activity`),
      await c.get('/notifications'),
    ].map((r) => {
      expect(r.status).toBe(200);
      return r.text;
    });
    const stored = await Promise.all([
      db.servicePin.findMany({ where: { bookingId: id } }),
      db.outboxEvent.findMany({ where: { branchId: shop.branchId } }),
      db.serviceEvent.findMany({ where: { bookingId: id } }),
      db.auditEvent.findMany({ where: { branchId: shop.branchId } }),
      db.notification.findMany({ where: { bookingId: id } }),
    ]);
    const words = (s: string) => s.match(/(?<![\w-])\d{6}(?![\w-])/g) ?? [];
    for (const s of [
      ...seen,
      JSON.stringify(stored, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
    ])
      expect(words(s)).not.toContain(pin);
  });

  it('starts once with the right digits, also when the button is pressed twice', async () => {
    const { shop, staff } = await open();
    const { c, id } = await ready(staff, shop);
    const pin = await pinOf(c, id);
    expect(code(await act(staff, id, 'start', { pin: null }))).toBe('VALIDATION_FAILED');
    const both = await Promise.all([act(staff, id, 'start', { pin }), act(staff, id, 'start', { pin })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await events(id)).filter((e) => e === 'STARTED')).toHaveLength(1);
    expect(await booking(id)).toMatchObject({
      status: 'IN_SERVICE',
      startMethod: 'PIN',
      startException: null,
    });
    // Used: it opens nothing any more, and a different one is not accepted either.
    expect(code(await c.get(`/bookings/${id}/pin`))).toBe('INVALID_TRANSITION');
    expect(code(await act(staff, id, 'start', { pin: wrong(pin) }))).toBe('INVALID_TRANSITION');
    const [entry] = (await board(staff, shop)).entries;
    expect(entry).toMatchObject({ status: 'IN_SERVICE', canServe: true });
    expect(minutesFromNow(entry!.end)).toBe(20);
  });

  it('counts wrong tries, stops after five, and keeps the count when a new PIN is made', async () => {
    const { shop, staff } = await open();
    const { c, id } = await ready(staff, shop);
    const pin = await pinOf(c, id);
    for (let i = 0; i < 3; i++) expect((await act(staff, id, 'start', { pin: wrong(pin) })).status).toBe(422);
    const next = data<PinView>(await c.post(`/bookings/${id}/pin/reissue`)).pin!;
    expect(next).not.toBe(pin);
    expect(code(await act(staff, id, 'start', { pin }))).toBe('PIN_INVALID');
    const last = await act(staff, id, 'start', { pin: wrong(next) });
    expect(last.status).toBe(429);
    expect(code(last)).toBe('PIN_LOCKED');
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(200);
    // Locked means locked, even for the right digits or a new PIN.
    expect(code(await act(staff, id, 'start', { pin: next }))).toBe('PIN_LOCKED');
    expect(data<PinView>(await c.post(`/bookings/${id}/pin/reissue`))).toMatchObject({ pin: null });
    expect((await events(id)).filter((e) => e === 'PIN_FAILED')).toHaveLength(5);
    await coolDown(id);
    data(await act(staff, id, 'start', { pin: await pinOf(c, id) }));
  });

  it('cannot be guessed faster by asking many times at once', async () => {
    const { shop, staff } = await open();
    const { c, id } = await ready(staff, shop);
    const pin = await pinOf(c, id);
    const tries = await Promise.all(
      Array.from({ length: 8 }, () => act(staff, id, 'start', { pin: wrong(pin) })),
    );
    expect(tries.filter((r) => r.status === 422)).toHaveLength(4);
    expect(tries.filter((r) => r.status === 429)).toHaveLength(4);
    expect((await booking(id)).status).toBe('CALLED');
  });

  it('is replaced when its time runs out', async () => {
    const { shop, staff } = await open();
    const { c, id } = await ready(staff, shop);
    const pin = await pinOf(c, id);
    await db.servicePin.updateMany({
      where: { bookingId: id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(code(await act(staff, id, 'start', { pin }))).toBe('PIN_INVALID');
    const next = await pinOf(c, id);
    expect(next).not.toBe(pin);
    data(await act(staff, id, 'start', { pin: next }));
  });

  it('is not asked for where the shop does not use one', async () => {
    const { shop, staff } = await open({
      rules: { pin: { required: false, digits: 6, ttlMinutes: 15, maxAttempts: 5, cooldownMinutes: 5 } },
    });
    const { c, id } = await ready(staff, shop);
    expect((await c.get(`/bookings/${id}/pin`)).status).toBe(409);
    data(await act(staff, id, 'start'));
    expect(await booking(id)).toMatchObject({ startMethod: 'NOT_REQUIRED' });
  });
});

describe('who may start and finish', () => {
  it('lets a professional serve their own customers only', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const [one, two] = [
      await signedIn(await addMember(db, shop, 'professional', 0)),
      await signedIn(await addMember(db, shop, 'professional', 1)),
    ];
    const { c, id } = await ready(staff, shop, { staffId: shop.staff[0]!.id });
    const pin = await pinOf(c, id);
    expect((await act(two!, id, 'start', { pin })).status).toBe(403);
    expect(
      (await act(two!, id, 'start-exception', { reason: 'DOWNTIME', note: 'Internet down' })).status,
    ).toBe(403);
    // A colleague's guess must not use up this customer's tries.
    expect((await db.servicePin.findFirstOrThrow({ where: { bookingId: id } })).attempts).toBe(0);
    expect((await act(one!, id, 'call')).status).toBe(403);
    data(await act(one!, id, 'start', { pin }));
    expect((await act(two!, id, 'complete')).status).toBe(403);
    data(await act(one!, id, 'complete'));
    expect((await booking(id)).status).toBe('COMPLETED');
    const other = await open();
    expect((await act(other.staff, id, 'complete')).status).toBe(404);
  });

  it('needs a permitted reason to start without the PIN, and tells the customer', async () => {
    const { shop, staff } = await open();
    const desk = await signedIn(await addMember(db, shop, 'receptionist'));
    const { c, id } = await ready(staff, shop);
    const body = { reason: 'DEVICE_PROBLEM', note: 'Her phone is out of battery' };
    expect((await act(desk, id, 'start-exception', body)).status).toBe(403);
    expect((await act(staff, id, 'start-exception', { ...body, note: '' })).status).toBe(422);
    expect((await act(staff, id, 'start-exception', { ...body, reason: 'CLINICAL' })).status).toBe(403);
    data(await act(staff, id, 'start-exception', body));
    expect(await booking(id)).toMatchObject({ startMethod: 'EXCEPTION', startException: 'DEVICE_PROBLEM' });
    expect(data<BookingView>(await c.get(`/bookings/${id}`)).service).toMatchObject({
      startException: 'DEVICE_PROBLEM',
    });
    const log = await db.auditEvent.findFirstOrThrow({
      where: { targetId: id, action: 'service.start_exception' },
    });
    expect(log).toMatchObject({ actorId: shop.ownerId, reason: body.note });
  });

  it('lets reception start a walk-in without a phone, but not once a phone is linked', async () => {
    const { shop, staff } = await open();
    const desk = await signedIn(await addMember(db, shop, 'receptionist'));
    const [a, b] = [await walkIn(staff, shop), await walkIn(staff, shop)];
    const body = { reason: 'NO_PHONE', note: 'Known customer, no phone' };
    await bringIn(desk, a.bookingId);
    expect((await board(desk, shop)).entries[0]).toMatchObject({ noPhone: true, canServe: true });
    data(await act(desk, a.bookingId, 'start-exception', body));
    data(await act(desk, a.bookingId, 'complete'));
    const c = await signedIn();
    data(await c.post(`${b.claimPath.replace('/g/', '/shared/')}/claim`));
    await bringIn(desk, b.bookingId);
    expect((await act(desk, b.bookingId, 'start-exception', body)).status).toBe(403);
    data(await act(desk, b.bookingId, 'start', { pin: await pinOf(c, b.bookingId) }));
  });

  it('keeps clinical priority to clinical staff, with a reason that stays in the shop', async () => {
    const { shop, staff } = await open();
    const doctor = await signedIn(await addMember(db, shop, 'clinical_staff'));
    const [x, y, z] = [await signedIn(), await signedIn(), await signedIn()];
    const first = await book(x, holdBody(shop));
    const second = await book(y, holdBody(shop));
    const third = await book(z, holdBody(shop));
    const reason = 'Chest pain, seen by the nurse';
    expect((await act(staff, third.id, 'priority', { reason })).status).toBe(403);
    data(await act(doctor, third.id, 'priority', { reason }));
    const view = await board(doctor, shop);
    expect(view.entries.map((e) => e.token)).toEqual([third, first, second].map((b) => b.track.token));
    expect(view.entries[0]).toMatchObject({ priority: true, callable: true });
    for (const r of [await y.get(`/bookings/${second.id}`), await z.get(`/bookings/${third.id}`)])
      expect(r.text).not.toContain('Chest');
    expect(
      JSON.stringify(
        await db.outboxEvent.findMany({ where: { branchId: shop.branchId } }),
        (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v),
      ),
    ).not.toContain('Chest');
    // Care that cannot wait starts at once, on whoever is free.
    data(await act(doctor, second.id, 'start-exception', { reason: 'CLINICAL', note: 'Seen at once' }));
    expect(await booking(second.id)).toMatchObject({ status: 'IN_SERVICE', startException: 'CLINICAL' });
    expect(
      (await act(doctor, first.id, 'start-exception', { reason: 'CLINICAL', note: 'Seen at once' })).status,
    ).toBe(409);
  });
});

describe('finishing', () => {
  const served = async (staff: Client, shop: Shop, o: object = {}) => {
    const r = await ready(staff, shop, o);
    data(await act(staff, r.id, 'start', { pin: await pinOf(r.c, r.id) }));
    return r;
  };

  it('frees the professional for the next customer and records the price', async () => {
    const { shop, staff } = await open();
    const { c, id } = await served(staff, shop);
    const next = await book(await signedIn(), holdBody(shop));
    expect((await board(staff, shop)).entries.find((e) => e.bookingId === next.id)).toMatchObject({
      callable: false,
    });
    const both = await Promise.all([act(staff, id, 'complete'), act(staff, id, 'complete')]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await events(id)).filter((e) => e === 'COMPLETED')).toHaveLength(1);
    const view = await board(staff, shop);
    expect(view.finished.completed).toBe(1);
    expect(view.entries).toMatchObject([{ bookingId: next.id, callable: true }]);
    expect(data<BookingView>(await c.get(`/bookings/${id}`)).service).toMatchObject({
      outcome: 'DONE',
      finalAmountMinor: 15_000,
    });
    expect((await act(staff, id, 'start', { pin: '123456' })).status).toBe(409);
    expect((await act(staff, id, 'cancel', { reason: 'Too late for this' })).status).toBe(409);
  });

  it('asks for the price when only a range was agreed, and never charges more without a clear yes', async () => {
    const { shop, staff } = await open({
      versions: {
        cut: { pricingMode: 'RANGE', priceMinor: 15_000, minPriceMinor: 15_000, maxPriceMinor: 25_000 },
      },
    });
    const { id } = await served(staff, shop);
    expect((await board(staff, shop)).entries[0]).toMatchObject({ priceOpen: true, maxTotalMinor: 25_000 });
    expect((await act(staff, id, 'complete')).status).toBe(422);
    expect((await act(staff, id, 'complete', { finalAmountMinor: 30_000 })).status).toBe(422);
    expect(
      (await act(staff, id, 'complete', { finalAmountMinor: 30_000, customerAgreed: true })).status,
    ).toBe(422);
    data(
      await act(staff, id, 'complete', {
        finalAmountMinor: 30_000,
        customerAgreed: true,
        note: 'Added a head massage',
      }),
    );
    expect(await booking(id)).toMatchObject({ finalAmountMinor: 30_000, totalAmountMinor: 15_000 });
  });

  it('can stop early, with a reason and the price that was agreed for it', async () => {
    const { shop, staff } = await open();
    const { id } = await served(staff, shop);
    expect(
      (await act(staff, id, 'complete', { outcome: 'STOPPED_EARLY', finalAmountMinor: 5_000 })).status,
    ).toBe(422);
    data(
      await act(staff, id, 'complete', {
        outcome: 'STOPPED_EARLY',
        finalAmountMinor: 5_000,
        note: 'Customer had to leave',
      }),
    );
    expect(await booking(id)).toMatchObject({ outcome: 'STOPPED_EARLY', finalAmountMinor: 5_000 });
  });

  it('learns how long a service really takes from finished visits, and uses it for the next estimate', async () => {
    const { shop, staff } = await open({
      rules: { pin: { required: false, digits: 6, ttlMinutes: 15, maxAttempts: 5, cooldownMinutes: 5 } },
    });
    const finish = async (minutes: number) => {
      const { bookingId } = await walkIn(staff, shop);
      await bringIn(staff, bookingId);
      data(await act(staff, bookingId, 'start'));
      await db.$executeRaw`UPDATE bookings SET started_at = started_at - make_interval(mins => ${minutes}::int) WHERE id = ${bookingId}::uuid`;
      data(await act(staff, bookingId, 'complete'));
    };
    for (let i = 0; i < 9; i++) await finish(30);
    // Nine visits say too little. The shop's own figure still applies.
    expect(await db.serviceDuration.count({ where: { serviceId: shop.services.cut } })).toBe(0);
    await finish(30);
    expect(
      await db.serviceDuration.findUniqueOrThrow({ where: { serviceId: shop.services.cut! } }),
    ).toMatchObject({
      samples: 10,
      typicalMin: 30,
    });
    await walkIn(staff, shop);
    await walkIn(staff, shop);
    const [, second] = (await board(staff, shop)).entries;
    expect(minutesFromNow(second!.start)).toBe(30);
    // What was published and agreed does not change.
    expect(
      await db.serviceVersion.findFirstOrThrow({ where: { serviceId: shop.services.cut } }),
    ).toMatchObject({
      durationMin: 20,
    });
  }, 60_000);
});

describe('arriving', () => {
  const near = { lat: 28.6005, lng: 77.2, accuracy: 30 };

  it('accepts the code on the screen for its own shop, for a few minutes', async () => {
    const [{ shop, staff }, other] = [await open(), await open()];
    const c = await signedIn();
    const { id } = await book(c, holdBody(shop));
    const codeAt = async (s: Client, x: Shop) =>
      data<CheckInCodeView>(await s.get(`/provider/branches/${x.branchId}/check-in-code`)).path.split(
        '?c=',
      )[1]!;
    const arrive = (value: string) => c.post(`/bookings/${id}/check-in`, { code: value });
    expect(code(await arrive(await codeAt(other.staff, other.shop)))).toBe('EXPIRED');
    expect(code(await arrive('x'.repeat(16)))).toBe('EXPIRED');
    expect((await c.get(`/provider/branches/${shop.branchId}/check-in-code`)).status).toBe(404);
    const b = data<BookingView>(await arrive(await codeAt(staff, shop)));
    expect(b.actions.checkIn).toBe(false);
    expect(await db.checkIn.findFirstOrThrow({ where: { bookingId: id } })).toMatchObject({ method: 'QR' });
    // Arriving twice is harmless, and arriving starts nothing.
    data(await arrive(await codeAt(staff, shop)));
    expect((await booking(id)).status).toBe('WAITING');
    expect((await events(id)).filter((e) => e === 'CHECKED_IN')).toHaveLength(1);
  });

  it('accepts a phone at the shop, refuses one that is elsewhere or unsure, and keeps no position', async () => {
    const { shop } = await open();
    const c = await signedIn();
    const { id } = await book(c, holdBody(shop));
    const arrive = (at: object) => c.post(`/bookings/${id}/check-in`, at);
    expect((await arrive({ ...near, lat: 28.62 })).status).toBe(409);
    expect((await arrive({ ...near, accuracy: 2000 })).status).toBe(409);
    expect((await arrive({ lat: 28.6 })).status).toBe(422);
    data(await arrive(near));
    const row = await db.checkIn.findFirstOrThrow({ where: { bookingId: id } });
    expect(row.method).toBe('SECURE_PAGE');
    expect(JSON.stringify(row)).not.toMatch(/28\.6|77\.2/);
  });

  it('is for the day of the booking only', async () => {
    const { shop } = await open();
    const c = await signedIn();
    const { id } = await book(c, fixedBody(shop, slotIn(26 * 60)));
    expect((await c.post(`/bookings/${id}/check-in`, near)).status).toBe(409);
  });
});

it('shows staff what happened, without phone numbers', async () => {
  const { shop, staff } = await open();
  const { c, id, token } = await ready(staff, shop);
  data(await act(staff, id, 'start', { pin: await pinOf(c, id) }));
  const { items } = data<ActivityView>(await staff.get(`/provider/branches/${shop.branchId}/activity`));
  expect(items.map((i) => [i.type, i.by])).toEqual([
    ['STARTED', 'STAFF'],
    ['CHECKED_IN', 'STAFF'],
    ['CALLED', 'STAFF'],
    ['CONFIRMED', 'CUSTOMER'],
  ]);
  expect(items[0]).toMatchObject({ token, customer: 'Asha K.' });
  // Without the random ids, which can hold ten digits in a row.
  const text = JSON.stringify(items, (key, value: unknown) => (key === 'id' ? undefined : value));
  expect(text).not.toMatch(/\+91|\d{10}/);
});
