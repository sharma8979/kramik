import { createDb, createRedis, isOverlap, type Db } from '@kramik/server';
import type {
  AvailabilityView,
  BookingListItem,
  BookingView,
  HoldView,
  RescheduleView,
} from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import { config, startApi, testPhone, wrong, type Client } from './helpers';
import { actAs, book, code, data, fixedBody, holdBody, makeShop, slotIn, type Shop } from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
const redis = createRedis(config.REDIS_URL);
beforeAll(async () => {
  api = await startApi();
  db = createDb(config.DATABASE_URL);
  await redis.connect();
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});
const customer = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
const customers = (n: number) => Promise.all(Array.from({ length: n }, () => customer()));
const reservations = (shop: Shop) =>
  db.resourceReservation.count({
    where: { resource: { branchId: shop.branchId }, status: { in: ['HELD', 'CONFIRMED', 'EXECUTING'] } },
  });
const guest = async (phone = testPhone()) => {
  const c = api.client();
  const sent = data<{ challengeId: string }>(await c.post('/auth/otp/request', { phone, purpose: 'GUEST' }));
  const otp = (await redis.get(`dev:sms:${phone}`))!;
  return { c, phone, otp, challengeId: sent.challengeId };
};
const openGuest = async (phone?: string) => {
  const g = await guest(phone);
  data(await g.c.post('/guest-sessions', { challengeId: g.challengeId, code: g.otp }), 201);
  await redis.del(`rl:otp:resend:${g.phone}`);
  return g;
};

describe('holds', () => {
  it('lets exactly one of many simultaneous requests hold the same time', async () => {
    const shop = await makeShop(db);
    const startAt = slotIn(60);
    const people = await customers(8);
    const replies = await Promise.all(people.map((c) => c.post('/booking-holds', fixedBody(shop, startAt))));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(1);
    expect(replies.filter((r) => r.status !== 201).map(code)).toEqual(Array(7).fill('SLOT_UNAVAILABLE'));
    expect(await reservations(shop)).toBe(1);
  });

  it('uses every qualified professional before refusing', async () => {
    const shop = await makeShop(db, { staff: [['cut'], ['cut'], ['beard']] });
    const startAt = slotIn(60);
    const people = await customers(4);
    const replies = await Promise.all(people.map((c) => c.post('/booking-holds', fixedBody(shop, startAt))));
    expect(replies.map((r) => r.status).sort()).toEqual([201, 201, 409, 409]);
  });

  it('keeps overlapping reservations out even when code is bypassed', async () => {
    const shop = await makeShop(db);
    const [a] = await customers(1);
    const b = await book(a!, fixedBody(shop, slotIn(60)));
    const start = new Date(Date.parse(b.track.scheduledStart!) + 10 * 60_000);
    const error = await db.resourceReservation
      .create({
        data: {
          resourceId: shop.staff[0]!.resourceId,
          bookingId: b.id,
          startAt: start,
          endAt: new Date(start.getTime() + 600_000),
          status: 'CONFIRMED',
        },
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isOverlap(error)).toBe(true);
  });

  it('frees an expired hold for someone else and refuses to confirm it', async () => {
    const shop = await makeShop(db);
    const [a, b] = await customers(2);
    const startAt = slotIn(60);
    const hold = data<HoldView>(await a!.post('/booking-holds', fixedBody(shop, startAt)), 201);
    expect(Date.parse(hold.expiresAt) - Date.parse(hold.now)).toBeGreaterThan(170_000);
    const past = { expiresAt: new Date(Date.now() - 1000) };
    await db.bookingHold.update({ where: { id: hold.id }, data: past });
    await db.resourceReservation.updateMany({ where: { holdId: hold.id }, data: past });
    data(await b!.post('/booking-holds', fixedBody(shop, startAt)), 201);
    const late = await a!.keyed('/bookings', { holdId: hold.id });
    expect([late.status, code(late)]).toEqual([410, 'EXPIRED']);
    expect((await a!.get(`/booking-holds/${hold.id}`)).status).toBe(410);
    expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(0);
  });

  it('replaces the previous hold, can be released, and belongs to one person', async () => {
    const shop = await makeShop(db);
    const [a, b] = await customers(2);
    const first = data<HoldView>(await a!.post('/booking-holds', fixedBody(shop, slotIn(60))), 201);
    const second = data<HoldView>(await a!.post('/booking-holds', fixedBody(shop, slotIn(60))), 201);
    expect(await reservations(shop)).toBe(1);
    expect((await a!.get(`/booking-holds/${first.id}`)).status).toBe(410);
    expect((await b!.get(`/booking-holds/${second.id}`)).status).toBe(404);
    expect((await b!.del(`/booking-holds/${second.id}`)).status).toBe(404);
    expect((await b!.keyed('/bookings', { holdId: second.id })).status).toBe(404);
    data(await a!.del(`/booking-holds/${second.id}`));
    expect(await reservations(shop)).toBe(0);
  });

  it('accepts only offered times and needs sign-in', async () => {
    const shop = await makeShop(db);
    const [a] = await customers(1);
    const odd = new Date(Date.parse(slotIn(60)) + 60_000).toISOString();
    for (const startAt of [odd, slotIn(-60), slotIn(0), slotIn(40 * 1440)])
      expect(code(await a!.post('/booking-holds', fixedBody(shop, startAt)))).toBe('SLOT_UNAVAILABLE');
    expect((await a!.post('/booking-holds', holdBody(shop, { startAt: slotIn(60) }))).status).toBe(422);
    expect((await api.client().post('/booking-holds', holdBody(shop))).status).toBe(401);
  });
});

describe('confirmation', () => {
  it('creates one booking for repeated and simultaneous requests with the same key', async () => {
    const shop = await makeShop(db);
    const [a] = await customers(1);
    const hold = data<HoldView>(await a!.post('/booking-holds', fixedBody(shop, slotIn(60))), 201);
    const key = randomUUID();
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => a!.keyed('/bookings', { holdId: hold.id }, key)),
    );
    const ids = new Set(replies.map((r) => data<BookingView>(r, 201).id));
    expect(ids.size).toBe(1);
    // A lost key does not create a second booking either.
    expect(data<BookingView>(await a!.keyed('/bookings', { holdId: hold.id }), 201).id).toBe([...ids][0]);
    expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(1);
    const other = data<HoldView>(await a!.post('/booking-holds', fixedBody(shop, slotIn(120))), 201);
    expect(code(await a!.keyed('/bookings', { holdId: other.id }, key))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await a!.post('/bookings', { holdId: other.id })).status).toBe(422);
  });

  it('keeps the accepted price and rules when the shop changes them later', async () => {
    const shop = await makeShop(db, {
      rules: { cancellation: { freeUntilMinutesBefore: 60, lateFeePercent: 0 } },
    });
    const [a] = await customers(1);
    const owner = await customer(shop.ownerId);
    const b = await book(a!, fixedBody(shop, slotIn(120)));
    expect(b).toMatchObject({
      quote: { totalMinor: 15_000 },
      payment: { method: 'PAY_AT_SHOP', state: 'UNPAID' },
    });
    const terms = {
      pricing: { mode: 'RANGE', minPriceMinor: 20_000, maxPriceMinor: 30_000 },
      durationMin: 25,
      durationLowMin: 20,
      durationHighMin: 40,
      requiredResourceTypes: ['STAFF'],
    };
    data(await owner.patch(`/provider/services/${shop.services.cut}`, { terms }));
    data(
      await owner.post(`/provider/branches/${shop.branchId}/policy`, {
        bookingModes: ['FIXED'],
        graceMinutes: 5,
        bufferMinutes: 0,
        reminderMinutes: [15],
        cancellation: { freeUntilMinutesBefore: 0, lateFeePercent: 0 },
      }),
      201,
    );
    expect(data<BookingView>(await a!.get(`/bookings/${b.id}`))).toMatchObject({
      quote: { totalMinor: 15_000, durationMin: 20, estimate: false },
      policy: { graceMinutes: 7 },
    });
    const now = data<AvailabilityView>(
      await a!.get(`/branches/${shop.branchId}/availability?serviceIds=${shop.services.cut}`),
    );
    expect(now).toMatchObject({
      quote: { totalMinor: 20_000, maxTotalMinor: 30_000, estimate: true },
      policy: { graceMinutes: 5 },
      live: { closed: 'MODE_NOT_OFFERED', eta: null },
    });
  });

  it('needs one professional who can do every chosen service', async () => {
    const shop = await makeShop(db, { staff: [['cut'], ['beard']] });
    const [a] = await customers(1);
    const both = `serviceIds=${shop.services.cut},${shop.services.beard}`;
    const none = data<AvailabilityView>(await a!.get(`/branches/${shop.branchId}/availability?${both}`));
    expect(none).toMatchObject({
      quote: { durationMin: 30, totalMinor: 23_000 },
      live: { closed: 'NO_QUALIFIED_RESOURCE' },
      fixed: { slots: [] },
    });
    const body = { serviceIds: [shop.services.cut, shop.services.beard] };
    expect((await a!.post('/booking-holds', holdBody(shop, body))).status).toBe(409);
    await db.resourceService.create({
      data: { resourceId: shop.staff[0]!.resourceId, serviceId: shop.services.beard! },
    });
    const b = await book(a!, fixedBody(shop, slotIn(60), body));
    expect(Date.parse(b.scheduledEnd!) - Date.parse(b.track.scheduledStart!)).toBe(30 * 60_000);
    expect(
      (await a!.post('/booking-holds', holdBody(shop, { ...body, staffId: shop.staff[1]!.id }))).status,
    ).toBe(409);
  });

  it('refuses closed, paused, unlisted and unsupported shops with a reason', async () => {
    const shop = await makeShop(db);
    const [a] = await customers(1);
    const live = async () =>
      data<AvailabilityView>(
        await a!.get(`/branches/${shop.branchId}/availability?serviceIds=${shop.services.cut}`),
      );
    const set = (d: object) => db.branch.update({ where: { id: shop.branchId }, data: d });
    expect(await live()).toMatchObject({ live: { closed: null, eta: { ahead: 0, confidence: 'LIVE' } } });
    await set({ admissionsPaused: true });
    expect(await live()).toMatchObject({
      live: { closed: 'PAUSED' },
      fixed: { closed: 'PAUSED', slots: [] },
    });
    expect((await a!.post('/booking-holds', holdBody(shop))).status).toBe(409);
    await set({ admissionsPaused: false, availability: 'FULLY_BOOKED' });
    expect(await live()).toMatchObject({ live: { closed: 'FULL' }, fixed: { closed: 'FULL' } });
    await set({ availability: 'TEMPORARILY_CLOSED' });
    expect(await live()).toMatchObject({ live: { closed: 'CLOSED' } });
    await set({ availability: 'OPEN', lastQueueHeartbeat: new Date(Date.now() - 3600_000) });
    expect(await live()).toMatchObject({
      live: { closed: 'NOT_OPERATING', eta: null },
      fixed: { closed: null },
    });
    await db.business.update({ where: { id: shop.businessId }, data: { verificationStatus: 'SUSPENDED' } });
    expect(
      (await a!.get(`/branches/${shop.branchId}/availability?serviceIds=${shop.services.cut}`)).status,
    ).toBe(404);
    expect((await a!.post('/booking-holds', fixedBody(shop, slotIn(60)))).status).toBe(409);
  });
});

describe('cancelling and moving', () => {
  it('shows and charges a late fee only when accepted, and frees the time', async () => {
    const shop = await makeShop(db, {
      rules: { cancellation: { freeUntilMinutesBefore: 180, lateFeePercent: 20 } },
    });
    const [a, b] = await customers(2);
    const startAt = slotIn(60);
    const mine = await book(a!, fixedBody(shop, startAt));
    expect(mine.actions).toMatchObject({ cancel: true, cancelFeeMinor: 3000, rescheduleSameDayOnly: true });
    expect((await b!.post(`/bookings/${mine.id}/cancel`, { acceptedFeeMinor: 3000 })).status).toBe(404);
    expect(code(await a!.post(`/bookings/${mine.id}/cancel`, { acceptedFeeMinor: 0 }))).toBe('CONFLICT');
    expect((await b!.post('/booking-holds', fixedBody(shop, startAt))).status).toBe(409);
    const done = data<BookingView>(
      await a!.post(`/bookings/${mine.id}/cancel`, { acceptedFeeMinor: 3000, reason: 'Plans changed' }),
    );
    expect(done).toMatchObject({
      track: { status: 'CANCELLED' },
      cancelFeeMinor: 3000,
      actions: { cancel: false },
    });
    data(await a!.post(`/bookings/${mine.id}/cancel`, { acceptedFeeMinor: 3000 })); // a retry changes nothing
    expect(await db.serviceEvent.count({ where: { bookingId: mine.id, type: 'CANCELLED' } })).toBe(1);
    data(await b!.post('/booking-holds', fixedBody(shop, startAt)), 201);
    expect(code(await a!.keyed(`/bookings/${mine.id}/reschedule`, { startAt: slotIn(200) }))).toBe(
      'INVALID_TRANSITION',
    );
  });

  it('moves a booking in one step, or leaves it exactly as it was', async () => {
    const shop = await makeShop(db);
    const [a, b] = await customers(2);
    const [first, second, third] = [slotIn(60), slotIn(120), slotIn(1440 + 60)];
    const mine = await book(a!, fixedBody(shop, first));
    await book(b!, fixedBody(shop, second));
    expect(code(await a!.keyed(`/bookings/${mine.id}/reschedule`, { startAt: second }))).toBe(
      'SLOT_UNAVAILABLE',
    );
    const kept = data<BookingView>(await a!.get(`/bookings/${mine.id}`));
    expect(kept.track.scheduledStart).toBe(first);
    expect(await reservations(shop)).toBe(2);
    const options = data<RescheduleView>(await a!.get(`/bookings/${mine.id}/reschedule-options`));
    const starts = options.slots.map((s) => s.startAt);
    expect(starts).not.toContain(second);
    expect(starts).not.toContain(first);
    // Its own time counts as free, so a 15 minute move that overlaps it is allowed.
    expect(starts).toContain(new Date(Date.parse(first) + 900_000).toISOString());
    const key = randomUUID();
    const moved = await Promise.all(
      [1, 2].map(() => a!.keyed(`/bookings/${mine.id}/reschedule`, { startAt: third }, key)),
    );
    for (const r of moved) expect(data<BookingView>(r).track.scheduledStart).toBe(third);
    expect(await db.serviceEvent.count({ where: { bookingId: mine.id, type: 'RESCHEDULED' } })).toBe(1);
    data(await b!.post('/booking-holds', fixedBody(shop, first)), 201);
  });

  it('lets only one of two people move into the same free time', async () => {
    const shop = await makeShop(db);
    const [a, b] = await customers(2);
    const x = await book(a!, fixedBody(shop, slotIn(60)));
    const y = await book(b!, fixedBody(shop, slotIn(120)));
    const target = slotIn(240);
    const replies = await Promise.all([
      a!.keyed(`/bookings/${x.id}/reschedule`, { startAt: target }),
      b!.keyed(`/bookings/${y.id}/reschedule`, { startAt: target }),
    ]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await reservations(shop)).toBe(2);
  });
});

describe('guests, family and shared links', () => {
  it('books with a verified phone, and keeps guest codes apart from account codes', async () => {
    const shop = await makeShop(db);
    const g = await guest();
    expect(
      (await g.c.post('/guest-sessions', { challengeId: g.challengeId, code: wrong(g.otp) })).status,
    ).toBe(401);
    expect((await g.c.post('/auth/otp/verify', { challengeId: g.challengeId, code: g.otp })).status).toBe(
      401,
    );
    data(await g.c.post('/guest-sessions', { challengeId: g.challengeId, code: g.otp }), 201);
    expect((await g.c.post('/guest-sessions', { challengeId: g.challengeId, code: g.otp })).status).toBe(401);
    const b = await book(g.c, fixedBody(shop, slotIn(60)));
    expect(b.source).toBe('GUEST');
    expect((await g.c.get('/me')).status).toBe(401);
    expect((await (await openGuest()).c.get(`/bookings/${b.id}`)).status).toBe(404);
    // The same number, verified again on another device, still finds the booking.
    await redis.del(`rl:otp:resend:${g.phone}`);
    const again = await openGuest(g.phone);
    expect(
      data<{ items: BookingListItem[] }>(await again.c.get('/me/bookings')).items.map((i) => i.id),
    ).toEqual([b.id]);
    // The limit on open bookings counts the number, not the device.
    for (let i = 1; i < 5; i++) await book(again.c, fixedBody(shop, slotIn(60 + i * 60)));
    const sixth = data<HoldView>(await g.c.post('/booking-holds', fixedBody(shop, slotIn(420))), 201);
    expect((await g.c.keyed('/bookings', { holdId: sixth.id })).body).toMatchObject({
      error: { code: 'CONFLICT', message: 'You already have 5 open bookings here' },
    });
    // An account with that number can adopt them, once.
    const user = await db.user.create({ data: { phone: g.phone } });
    const c = await customer(user.id);
    expect((await c.get(`/bookings/${b.id}`)).status).toBe(404);
    expect(data(await c.get('/me/guest-bookings'))).toEqual({ count: 5 });
    data(await c.post('/me/guest-bookings/link'));
    expect(data<BookingView>(await c.get(`/bookings/${b.id}`)).id).toBe(b.id);
    data(await g.c.del('/guest-sessions/current'));
    expect((await g.c.get(`/bookings/${b.id}`)).status).toBe(401);
    await db.guestSession.updateMany({ where: { verifiedPhone: g.phone }, data: { expiresAt: new Date(0) } });
    expect((await again.c.get(`/bookings/${b.id}`)).status).toBe(401);
  });

  it('records who a booking is for only with their agreement', async () => {
    const shop = await makeShop(db);
    const [a, b] = await customers(2);
    const hold = data<HoldView>(await a!.post('/booking-holds', fixedBody(shop, slotIn(60))), 201);
    const person = { name: 'Ravi Kumar', relationship: 'PARENT' };
    expect((await a!.keyed('/bookings', { holdId: hold.id, attendee: person })).status).toBe(422);
    const mine = data<BookingView>(
      await a!.keyed('/bookings', { holdId: hold.id, attendee: { ...person, consent: true } }),
      201,
    );
    expect(mine.attendee).toEqual(person);
    const [saved] = data<{ id: string }[]>(await a!.get('/me/attendees'));
    const other = data<HoldView>(await b!.post('/booking-holds', fixedBody(shop, slotIn(120))), 201);
    expect((await b!.keyed('/bookings', { holdId: other.id, attendeeId: saved!.id })).status).toBe(404);
    expect((await b!.del(`/me/attendees/${saved!.id}`)).status).toBe(404);
    expect(code(await a!.del(`/me/attendees/${saved!.id}`))).toBe('CONFLICT');
    data(await a!.post(`/bookings/${mine.id}/cancel`, { acceptedFeeMinor: 0 }));
    data(await a!.del(`/me/attendees/${saved!.id}`));
    expect(data<BookingView>(await a!.get(`/bookings/${mine.id}`)).attendee?.name).toBe('Removed');
  });

  it('shares progress without personal details, until the link is stopped', async () => {
    const shop = await makeShop(db);
    const [a] = await customers(1);
    const mine = await book(a!, holdBody(shop));
    const share = async () =>
      data<{ path: string }>(await a!.post(`/bookings/${mine.id}/share`), 201).path.replace(
        '/g/',
        '/shared/',
      );
    const old = await share();
    const link = await share();
    const visitor = api.client();
    expect((await visitor.get(old)).status).toBe(410);
    const res = await visitor.get(link);
    expect(data(res)).toMatchObject({ businessName: 'Test Salon', claimable: false, track: { token: 1 } });
    for (const secret of [mine.id, mine.reference, 'Asha', 'cut', '+91'])
      expect(res.text).not.toContain(secret);
    expect((await visitor.post(`${link}/claim`)).status).toBe(401);
    data(await a!.del(`/bookings/${mine.id}/share`));
    expect((await visitor.get(link)).status).toBe(410);
    expect((await visitor.get('/shared/' + 'x'.repeat(43))).status).toBe(404);
  });
});
