import { branchesToSweep, createDb, recalculate, sweepBranch, withTx, type Db } from '@kramik/server';
import type {
  AvailabilityView,
  BookingView,
  CalendarView,
  DeferOption,
  HoldView,
  PolicyRules,
  WalkInView,
} from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import { seedId } from '../../prisma/seed';
import { config, startApi, type Client } from './helpers';
import {
  act,
  actAs,
  board,
  book,
  code,
  data,
  everyDay,
  fixedBody,
  holdBody,
  makeShop,
  minutesFromNow,
  slotIn,
  track,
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
const customer = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
const customers = (n: number) => Promise.all(Array.from({ length: n }, () => customer()));
const open = async (o: Parameters<typeof makeShop>[1] = {}) => {
  const shop = await makeShop(db, o);
  return { shop, staff: await customer(shop.ownerId) };
};
const walkIn = (staff: Client, shop: Shop, o: object = {}) =>
  staff.keyed('/provider/walk-ins', { branchId: shop.branchId, serviceIds: [shop.services.cut], ...o });

/** Moves a booking's clock back, as if the given minutes had passed since the call. */
const callAged = (id: string, minutes: number) =>
  db.$executeRaw`UPDATE bookings SET called_at = called_at - make_interval(mins => ${minutes}::int),
    grace_deadline = grace_deadline - make_interval(mins => ${minutes}::int) WHERE id = ${id}::uuid`;
const sweep = (shop: Shop) => withTx(db, (tx) => sweepBranch(tx, shop.branchId, config));
const nextDay = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);
const status = async (id: string) => (await db.booking.findUniqueOrThrow({ where: { id } })).status;

describe('one queue for everyone', () => {
  it('gives online, QR and walk-in customers places in the same line', async () => {
    const { shop, staff } = await open();
    const [a, b] = await customers(2);
    const first = await book(a!, holdBody(shop));
    const walk = data<WalkInView>(await walkIn(staff, shop, { label: 'Blue shirt' }), 201);
    const third = await book(b!, holdBody(shop, { source: 'QR' }));
    expect([first.track.token, walk.token, third.track.token]).toEqual([1, 2, 3]);
    expect(third.source).toBe('QR');
    expect(first.track.eta).toMatchObject({ ahead: 0, confidence: 'LIVE' });
    expect(third.track.eta).toMatchObject({ ahead: 2 });
    expect(minutesFromNow(third.track.eta!.start)).toBe(40);
    expect(minutesFromNow(third.track.eta!.low)).toBe(30);
    expect(minutesFromNow(third.track.eta!.high)).toBe(60);
    const view = await board(staff, shop);
    expect(view.entries.map((e) => [e.token, e.source, e.customer, e.callable])).toEqual([
      [1, 'ONLINE', 'Asha K.', true],
      [2, 'WALK_IN', 'Blue S.', false],
      [3, 'QR', 'Asha K.', false],
    ]);
    expect(JSON.stringify(view)).not.toContain('+91');
  });

  it('tells people who wait which tokens are being served, and nothing else about them', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const [a, b, c] = await customers(3);
    const [x, y, z] = [
      await book(a!, holdBody(shop)),
      await book(b!, holdBody(shop)),
      await book(c!, holdBody(shop)),
    ];
    expect(z.track.serving).toEqual([]);
    data(await act(staff, x.id, 'call'));
    data(await act(staff, y.id, 'call'));
    // The newest call first.
    expect((await track(c!, z.id)).serving).toEqual([2, 1]);
    // Someone who has been called no longer needs it, and an old number would mislead.
    expect((await track(a!, x.id)).serving).toEqual([]);
    await db.branch.update({
      where: { id: shop.branchId },
      data: { lastQueueHeartbeat: new Date(Date.now() - 3600_000) },
    });
    expect((await track(c!, z.id)).serving).toEqual([]);
  });

  it('numbers simultaneous arrivals without gaps or repeats', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const people = await customers(5);
    const [, ...walks] = await Promise.all([
      Promise.all(people.map((c) => book(c, holdBody(shop)))),
      ...Array.from({ length: 4 }, () => walkIn(staff, shop)),
    ]);
    walks.forEach((w) => data(w, 201));
    const rows = await db.queueEntry.findMany({ where: { branchId: shop.branchId } });
    expect(rows.map((r) => r.tokenNumber).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const { queueVersion } = await db.branch.findUniqueOrThrow({ where: { id: shop.branchId } });
    expect(await db.queueSnapshot.count({ where: { branchId: shop.branchId, version: queueVersion } })).toBe(
      1,
    );
  });

  it('adds a walk-in once per key, and lets that person take over the booking once', async () => {
    const { shop, staff } = await open();
    const key = randomUUID();
    const body = { branchId: shop.branchId, serviceIds: [shop.services.cut] };
    const one = data<WalkInView>(await staff.keyed('/provider/walk-ins', body, key), 201);
    const again = data<WalkInView>(await staff.keyed('/provider/walk-ins', body, key), 201);
    expect(again.bookingId).toBe(one.bookingId);
    const link = (v: WalkInView) => v.claimPath.replace('/g/', '/shared/');
    const [a, b] = await customers(2);
    expect((await a!.get(link(one))).status).toBe(410); // replaced by the second link
    expect(data(await a!.get(link(again)))).toMatchObject({ claimable: true, track: { arrived: true } });
    const claims = await Promise.all([a!, b!].map((c) => c.post(`${link(again)}/claim`)));
    expect(claims.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = claims[0]!.status === 200 ? a! : b!;
    expect(data<BookingView>(await winner.get(`/bookings/${one.bookingId}`)).source).toBe('WALK_IN');
  });
});

describe('calling', () => {
  it('calls only the customer whose turn it is, once per free professional', async () => {
    const { shop, staff } = await open();
    const [a, b] = await customers(2);
    const first = await book(a!, holdBody(shop));
    const second = await book(b!, holdBody(shop));
    expect(code(await act(staff, second.id, 'call'))).toBe('INVALID_TRANSITION');
    // Two receptionists press at the same moment.
    const calls = await Promise.all([1, 2, 3].map(() => act(staff, first.id, 'call')));
    expect(calls.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await db.serviceEvent.count({ where: { bookingId: first.id, type: 'CALLED' } })).toBe(1);
    const called = await track(a!, first.id);
    expect(called.status).toBe('CALLED');
    expect(minutesFromNow(called.graceDeadline)).toBe(7);
    expect(code(await act(staff, second.id, 'call'))).toBe('INVALID_TRANSITION');
    expect(minutesFromNow((await track(b!, second.id)).eta!.start)).toBe(20);
    const v = await board(staff, shop);
    expect(v.resources[0]).toMatchObject({ currentToken: 1, working: true });
  });

  it('serves two people at once only with two professionals', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const people = await customers(3);
    const all = [];
    for (const c of people) all.push(await book(c, holdBody(shop)));
    const calls = await Promise.all(all.map((x) => act(staff, x.id, 'call')));
    expect(calls.map((r) => r.status)).toEqual([200, 200, 409]);
  });

  it('protects an appointment from live customers and lets them use the gap before it', async () => {
    const { shop, staff } = await open();
    const [a, b, c] = await customers(3);
    const at = slotIn(31);
    const fixed = await book(a!, fixedBody(shop, at));
    const quick = await book(b!, holdBody(shop, { serviceIds: [shop.services.beard] }));
    const slow = await book(c!, holdBody(shop, { serviceIds: [shop.services.colour] }));
    expect(minutesFromNow(quick.track.eta!.start)).toBe(0);
    expect(Date.parse(slow.track.eta!.start)).toBe(Date.parse(at) + 20 * 60_000);
    expect((await track(a!, fixed.id)).eta!.start).toBe(at);
    expect(code(await act(staff, fixed.id, 'call'))).toBe('INVALID_TRANSITION'); // half an hour early
    // Arrived early, but a live customer is already due: nobody is pushed back.
    data(await act(staff, fixed.id, 'check-in'));
    expect(code(await act(staff, fixed.id, 'call'))).toBe('INVALID_TRANSITION');
    data(await act(staff, quick.id, 'cancel', { reason: 'Left the shop' }));
    // Now the gap is free. The hour-long job cannot use it, and starts no later than before.
    data(await act(staff, fixed.id, 'call'));
    const row = await db.resourceReservation.findFirstOrThrow({
      where: { bookingId: fixed.id, status: 'CONFIRMED' },
    });
    expect(Math.abs(row.startAt.getTime() - Date.now())).toBeLessThan(10_000);
    // Called early, but the waiting time counts from the promised time.
    expect(Date.parse((await track(a!, fixed.id)).graceDeadline!)).toBe(Date.parse(at) + 7 * 60_000);
  });

  it('never offers an appointment that would push back people already waiting', async () => {
    const { shop, staff } = await open();
    for (let i = 0; i < 3; i++) data(await walkIn(staff, shop), 201);
    const v = data<AvailabilityView>(
      await staff.get(`/branches/${shop.branchId}/availability?serviceIds=${shop.services.cut}`),
    );
    expect(minutesFromNow(v.fixed.slots[0]!.startAt)).toBeGreaterThanOrEqual(60);
    expect(v.live.eta).toMatchObject({ ahead: 3 });
  });
});

describe('late and absent customers', () => {
  it('moves someone back on request without disturbing the people behind', async () => {
    const { shop, staff } = await open();
    const [a, b, c] = await customers(3);
    const mine = await book(a!, holdBody(shop));
    const second = await book(b!, holdBody(shop));
    const third = await book(c!, holdBody(shop));
    const options = data<DeferOption[]>(await a!.get(`/bookings/${mine.id}/defer-options`));
    expect(options.map((o) => o.minutes)).toEqual([10, 20, 30, 45, 60, 90]);
    expect(options[2]!.eta.ahead).toBe(2);
    // The third customer is expected in 40 minutes, so being ready before that is not a delay.
    const later = data<DeferOption[]>(await c!.get(`/bookings/${third.id}/defer-options`));
    expect(later.map((o) => o.minutes)).toEqual([45, 60, 90]);
    expect((await b!.post(`/bookings/${mine.id}/defer`, { minutes: 30 })).status).toBe(404);
    const moved = data<BookingView>(await a!.post(`/bookings/${mine.id}/defer`, { minutes: 30 }));
    expect(moved.track).toMatchObject({ status: 'WAITING', eta: { ahead: 2 } });
    expect(minutesFromNow(moved.track.readyAt)).toBe(30);
    expect(minutesFromNow(moved.track.eta!.start)).toBe(minutesFromNow(options[2]!.eta.start));
    expect(minutesFromNow((await track(b!, second.id)).eta!.start)).toBe(0);
    expect(minutesFromNow((await track(c!, third.id)).eta!.start)).toBe(20);
    expect((await board(staff, shop)).entries.map((e) => e.token)).toEqual([2, 3, 1]);
    // Called later, still not ready: allowed again, up to three times in total.
    data(await act(staff, second.id, 'call'));
    data<BookingView>(await b!.post(`/bookings/${second.id}/defer`, { minutes: 10 }));
    expect(await status(second.id)).toBe('WAITING');
    for (const minutes of [10, 10]) data(await a!.post(`/bookings/${mine.id}/defer`, { minutes }));
    expect(code(await a!.post(`/bookings/${mine.id}/defer`, { minutes: 10 }))).toBe('CONFLICT');
    expect(data(await a!.get(`/bookings/${mine.id}/defer-options`))).toEqual([]);
  });

  it('marks a no-show only after a real call, the full grace time and proof the customer was told', async () => {
    const { shop, staff } = await open();
    const [a, b] = await customers(2);
    const x = await book(a!, holdBody(shop));
    const y = await book(b!, holdBody(shop));
    expect((await act(staff, x.id, 'no-show', { told: 'PHONED' })).status).toBe(409); // never called
    data(await act(staff, x.id, 'call'));
    expect((await act(staff, x.id, 'no-show', { told: 'PHONED' })).status).toBe(409); // grace still running
    await callAged(x.id, 8);
    expect((await act(staff, x.id, 'no-show')).status).toBe(409); // nobody says they were told
    data(await act(staff, x.id, 'no-show', { told: 'PHONED' }));
    expect(await status(x.id)).toBe('NO_SHOW');
    const event = await db.serviceEvent.findFirstOrThrow({ where: { bookingId: x.id, type: 'NO_SHOW' } });
    expect(event).toMatchObject({ actorId: shop.ownerId, metadata: { evidence: 'PHONED', by: 'STAFF' } });
    data(await act(staff, y.id, 'call')); // the next customer moves up
    for (const [action, body] of [
      ['call', {}],
      ['check-in', {}],
      ['cancel', { reason: 'Mistake' }],
      ['defer', { minutes: 10 }],
    ] as const)
      expect((await act(staff, x.id, action, body)).status).toBe(409); // final
    data(await act(staff, y.id, 'check-in'));
    await callAged(y.id, 30);
    expect((await act(staff, y.id, 'no-show', { told: 'ANNOUNCED' })).status).toBe(409); // has arrived
  });

  it('marks absence automatically only when the customer’s own page showed the call', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const [a, b] = await customers(2);
    const x = await book(a!, holdBody(shop));
    const y = await book(b!, holdBody(shop));
    for (const z of [x, y]) data(await act(staff, z.id, 'call'));
    data(await a!.post(`/bookings/${x.id}/call-seen`));
    await sweep(shop);
    expect(await status(x.id)).toBe('CALLED');
    for (const z of [x, y]) await callAged(z.id, 8);
    await sweep(shop);
    expect([await status(x.id), await status(y.id)]).toEqual(['NO_SHOW', 'CALLED']);
  });

  it('checks a shop only when something is due or its estimate is old', async () => {
    const { shop, staff } = await open();
    const due = async () => (await branchesToSweep(db, config)).includes(shop.branchId);
    const [a, b] = await customers(2);
    const x = await book(a!, holdBody(shop));
    expect(await due()).toBe(false);
    await db.queueSnapshot.updateMany({
      where: { branchId: shop.branchId },
      data: { calculatedAt: new Date(Date.now() - 60_000) },
    });
    expect(await due()).toBe(true);
    await sweep(shop);
    expect(await due()).toBe(false);
    // Each deadline counts at once, even while the estimate is fresh.
    const hold = data<HoldView>(await b!.post('/booking-holds', holdBody(shop)), 201);
    await db.bookingHold.update({ where: { id: hold.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await due()).toBe(true);
    await sweep(shop);
    expect(await due()).toBe(false);
    data(await act(staff, x.id, 'call'));
    data(await a!.post(`/bookings/${x.id}/call-seen`));
    expect(await due()).toBe(false);
    await callAged(x.id, 8);
    expect(await due()).toBe(true);
    await sweep(shop);
    expect([await status(x.id), await due()]).toEqual(['NO_SHOW', false]);
  });

  it('closes what was left open on an earlier day, without a fee', async () => {
    const { shop } = await open({
      rules: { cancellation: { freeUntilMinutesBefore: 60, lateFeePercent: 50 } },
    });
    const [a] = await customers(1);
    const x = await book(a!, holdBody(shop));
    await db.queueEntry.update({
      where: { bookingId: x.id },
      data: { queueDate: new Date(Date.now() - 2 * 86_400_000) },
    });
    await sweep(shop);
    expect(data<BookingView>(await a!.get(`/bookings/${x.id}`))).toMatchObject({
      track: { status: 'CANCELLED' },
      cancelReason: 'DAY_ENDED',
      cancelFeeMinor: 0,
    });
  });
});

describe('estimates', () => {
  it('stops showing a wait when staff stop running the queue, and resumes with them', async () => {
    const { shop, staff } = await open();
    const [a] = await customers(1);
    const x = await book(a!, holdBody(shop));
    await db.branch.update({
      where: { id: shop.branchId },
      data: { lastQueueHeartbeat: new Date(Date.now() - 3600_000) },
    });
    expect(await track(a!, x.id)).toMatchObject({ eta: null, confidence: 'STALE' });
    data(await staff.post(`/provider/branches/${shop.branchId}/heartbeat`));
    expect(await track(a!, x.id)).toMatchObject({ eta: { ahead: 0 }, confidence: 'LIVE' });
  });

  it('publishes a new version only when something moved', async () => {
    const { shop } = await open();
    const [a] = await customers(1);
    await book(a!, holdBody(shop));
    const version = async () =>
      (await db.branch.findUniqueOrThrow({ where: { id: shop.branchId } })).queueVersion;
    const refresh = () =>
      withTx(db, (tx) => recalculate(tx, shop.branchId, { changed: false, staleAfterSeconds: 900 }));
    await refresh();
    const before = await version();
    await refresh();
    expect(await version()).toBe(before);
    await db.queueEntry.updateMany({
      where: { branchId: shop.branchId },
      data: { estimatedStart: new Date(Date.now() - 300_000) },
    });
    await refresh();
    expect(await version()).toBe(before + 1);
  });

  it('works out the queue again when hours, breaks or people change', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const people = await customers(2);
    const [, second] = [await book(people[0]!, holdBody(shop)), await book(people[1]!, holdBody(shop))];
    const start = async () => minutesFromNow((await track(people[1]!, second.id)).eta?.start);
    expect(await start()).toBe(0);
    const person = (id: string, body: object) => staff.patch(`/provider/staff/${id}`, body);
    data(await person(shop.staff[1]!.id, { status: 'PAUSED' }));
    expect(await start()).toBe(20);
    const now = Date.now();
    data(
      await staff.post('/provider/availability-exceptions', {
        branchId: shop.branchId,
        resourceId: shop.staff[0]!.resourceId,
        type: 'BREAK',
        startAt: new Date(now + 60_000).toISOString(),
        endAt: new Date(now + 1800_000).toISOString(),
        reason: null,
      }),
      201,
    );
    expect(await start()).toBe(50);
    data(await person(shop.staff[1]!.id, { status: 'ACTIVE' }));
    expect(await start()).toBe(20); // both with the second professional while the first is away
  });

  it('pauses one person from the queue page: nobody new, and nobody is lost', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const first = shop.staff[0]!;
    const [waiting, newcomer] = await customers(2);
    const mine = await book(waiting!, holdBody(shop, { staffId: first.id }));
    const pause = (paused: boolean, who = staff) =>
      who.post(`/provider/resources/${first.resourceId}/admissions`, { paused });
    data(await pause(true));
    data(await pause(true)); // Twice is the same as once.
    expect((await track(waiting!, mine.id)).status).toBe('WAITING');
    const refused = await newcomer!.post('/booking-holds', holdBody(shop, { staffId: first.id }));
    expect([refused.status, code(refused)]).toEqual([409, 'CONFLICT']);
    expect(refused.text).toContain('This professional is not available');
    const other = await book(newcomer!, holdBody(shop));
    expect((await board(staff, shop)).entries.find((e) => e.bookingId === other.id)?.resources).toEqual([
      'Pro 2',
    ]);
    await pause(false, newcomer!).expect(404);
    data(await pause(false));
    expect((await board(staff, shop)).resources.map((r) => r.status)).toEqual(['ACTIVE', 'ACTIVE']);
    expect(
      await db.auditEvent.count({
        where: { targetId: first.resourceId, action: { startsWith: 'resource.' } },
      }),
    ).toBe(2);
  });

  it('pauses one service: it cannot be booked, and who has it keeps it', async () => {
    const { shop, staff } = await open();
    const [before, after] = await customers(2);
    const kept = await book(before!, holdBody(shop));
    data(await staff.patch(`/provider/services/${shop.services.cut}`, { status: 'PAUSED' }));
    const refused = await after!.post('/booking-holds', holdBody(shop));
    expect([refused.status, code(refused)]).toEqual([409, 'CONFLICT']);
    expect(refused.text).toContain('no longer offered');
    expect((await track(before!, kept.id)).status).toBe('WAITING');
    data(await staff.patch(`/provider/services/${shop.services.cut}`, { status: 'ACTIVE' }));
    await book(after!, holdBody(shop));
  });
});

describe('who may do what', () => {
  it('limits each person to their branch, role and own customers', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['beard']] });
    const other = await open();
    const [a, b, receptionist, professional] = await customers(4);
    const mine = await book(a!, holdBody(shop, { serviceIds: [shop.services.cut] }));
    const theirs = await book(b!, holdBody(shop, { serviceIds: [shop.services.beard] }));
    const join = async (c: Client, role: string) => {
      const me = data<{ id: string }>(await c.get('/me'));
      return db.membership.create({
        data: {
          userId: me.id,
          roleId: seedId(`role:${role}`),
          businessId: shop.businessId,
          branchId: shop.branchId,
        },
      });
    };
    await join(receptionist!, 'receptionist');
    const pro = await join(professional!, 'professional');
    await db.staff.update({ where: { id: shop.staff[0]!.id }, data: { membershipId: pro.id } });

    const seen = await board(professional!, shop);
    expect(seen.entries.map((e) => [e.bookingId, e.callable])).toEqual([[mine.id, false]]);
    expect(seen.canOperate).toBe(false);
    expect((await act(professional!, mine.id, 'call')).status).toBe(403);
    expect((await walkIn(professional!, shop)).status).toBe(403);
    expect((await board(receptionist!, shop)).entries).toHaveLength(2);
    for (const c of [other.staff, a!]) {
      expect((await c.get(`/provider/branches/${shop.branchId}/queue`)).status).toBe(404);
      expect((await c.get(`/provider/branches/${shop.branchId}/calendar`)).status).toBe(404);
      expect((await c.post(`/provider/branches/${shop.branchId}/heartbeat`)).status).toBe(404);
      expect((await act(c, theirs.id, 'call')).status).toBe(404);
      expect((await act(c, theirs.id, 'cancel', { reason: 'Not mine' })).status).toBe(404);
      expect((await c.get(`/provider/bookings/${theirs.id}/reschedule-options`)).status).toBe(404);
    }
    expect((await staff.get(`/bookings/${mine.id}`)).status).toBe(404); // staff are not the customer
    data(await act(receptionist!, theirs.id, 'call'));
    const log = await db.auditEvent.findFirstOrThrow({
      where: { targetId: theirs.id, action: 'booking.called' },
    });
    expect(log).toMatchObject({ branchId: shop.branchId, businessId: shop.businessId });
  });

  it('changes a chosen professional only with the customer’s agreement', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut'], ['beard']] });
    const [one, two, three] = shop.staff;
    const [a] = await customers(1);
    const x = await book(a!, fixedBody(shop, slotIn(60), { staffId: one!.id }));
    const move = (staffId: string | null, customerAgreed = true) =>
      act(staff, x.id, 'assign', { staffId, customerAgreed, reason: 'Shift swap' });
    expect((await move(two!.id, false)).status).toBe(422);
    expect(code(await move(three!.id))).toBe('SLOT_UNAVAILABLE'); // cannot do this service
    data(await move(two!.id));
    const held = await db.resourceReservation.findMany({ where: { bookingId: x.id, status: 'CONFIRMED' } });
    expect(held.map((r) => r.resourceId)).toEqual([two!.resourceId]);
    expect(data<BookingView>(await a!.get(`/bookings/${x.id}`)).quote.staffId).toBe(two!.id);
    const target = slotIn(180);
    const body = { startAt: target, reason: 'Power cut' };
    expect((await act(staff, x.id, 'reschedule', body)).status).toBe(422);
    data(await act(staff, x.id, 'reschedule', { ...body, customerAgreed: true }));
    const later = data<BookingView>(await a!.get(`/bookings/${x.id}`));
    expect(later.track.scheduledStart).toBe(target);
    expect(later.events.at(-1)).toMatchObject({ type: 'RESCHEDULED', by: 'STAFF', to: target });
  });

  it('pauses new online bookings but still lets staff add people and serve the rest', async () => {
    const { shop, staff } = await open();
    const [a, b] = await customers(2);
    const x = await book(a!, holdBody(shop));
    data(await staff.post(`/provider/branches/${shop.branchId}/admissions`, { paused: true }));
    expect((await b!.post('/booking-holds', holdBody(shop))).status).toBe(409);
    data(await walkIn(staff, shop), 201);
    data(await act(staff, x.id, 'call'));
    data(await staff.post(`/provider/branches/${shop.branchId}/admissions`, { paused: false }));
    data(await b!.post('/booking-holds', holdBody(shop)), 201);
  });

  it('shows appointments, holds and time off on the calendar', async () => {
    const { shop, staff } = await open();
    const [a, b] = await customers(2);
    const [at, held] = [slotIn(1440 + 60), slotIn(1440 + 120)];
    const x = await book(a!, fixedBody(shop, at));
    data(await b!.post('/booking-holds', fixedBody(shop, held)), 201);
    const phone = data<WalkInView>(
      await walkIn(staff, shop, { startAt: slotIn(1440 + 180), label: 'Mr Rao' }),
      201,
    );
    const v = data<CalendarView>(await staff.get(`/provider/branches/${shop.branchId}/calendar?days=2`));
    expect(Math.abs(Date.parse(v.now) - Date.now())).toBeLessThan(60_000);
    expect(v.items.map((i) => [i.kind, i.bookingId, i.customer])).toEqual([
      ['BOOKING', x.id, 'Asha K.'],
      ['HOLD', null, null],
      ['BOOKING', phone.bookingId, 'Mr R.'],
    ]);
    expect(v.working).toHaveLength(2);
    const tomorrow = await board(staff, shop, nextDay(v.today));
    expect(tomorrow.entries.map((e) => [e.customer, e.start, e.callable])).toEqual([
      ['Asha K.', at, false],
      ['Mr R.', slotIn(1440 + 180), false],
    ]);
    // Opening hours cannot be cut from under an accepted appointment.
    expect(code(await staff.patch(`/provider/branches/${shop.branchId}`, { openingRules: everyDay() }))).toBe(
      'CONFLICT',
    );
  });
});

describe('earlier times', () => {
  const setup = async (o: { rules?: Partial<PolicyRules> } = {}) => {
    const { shop, staff } = await open(o);
    const [a, b, c] = await customers(3);
    const early = await book(a!, fixedBody(shop, slotIn(60)));
    const late = await book(b!, fixedBody(shop, slotIn(180)));
    // Fill the rest of the day before the late appointment, so only a cancellation can free a time.
    await db.availabilityException.create({
      data: {
        branchId: shop.branchId,
        resourceId: shop.staff[0]!.resourceId,
        type: 'BLOCKED',
        startAt: new Date(Date.parse(slotIn(60)) + 20 * 60_000),
        endAt: new Date(slotIn(180)),
      },
    });
    await db.availabilityException.create({
      data: {
        branchId: shop.branchId,
        resourceId: shop.staff[0]!.resourceId,
        type: 'BLOCKED',
        startAt: new Date(Date.now() - 60_000),
        endAt: new Date(slotIn(60)),
      },
    });
    return { shop, staff, a: a!, b: b!, c: c!, early, late };
  };
  const wait = async (c: Client, bookingId: string) =>
    data<BookingView>(await c.post('/waitlist', { bookingId }), 201);

  it('offers a freed time, holds it, and moves the booking only when accepted', async () => {
    const { shop, a, b, c, early, late } = await setup();
    const start = early.track.scheduledStart!;
    expect(await wait(b, late.id)).toMatchObject({ waiting: {}, offer: null });
    data(await a.post(`/bookings/${early.id}/cancel`, { acceptedFeeMinor: 0 }));
    await sweep(shop);
    const offered = data<BookingView>(await b.get(`/bookings/${late.id}`));
    expect(offered.offer).toMatchObject({ startAt: start });
    expect(offered.track.scheduledStart).toBe(late.track.scheduledStart); // unchanged until accepted
    expect((await c.post('/booking-holds', fixedBody(shop, start))).status).toBe(409);
    const url = `/slot-offers/${offered.offer!.id}/accept`;
    expect((await c.post(url)).status).toBe(404);
    const both = await Promise.all([b.post(url), b.post(url)]);
    for (const r of both) expect(data<BookingView>(r).track.scheduledStart).toBe(start);
    expect(await db.serviceEvent.count({ where: { bookingId: late.id, type: 'RESCHEDULED' } })).toBe(1);
    data(await c.post('/booking-holds', fixedBody(shop, late.track.scheduledStart!)), 201);
  });

  it('keeps the original time when an offer runs out, then asks the next person', async () => {
    const { shop, a, b, c, early, late } = await setup();
    const last = await book(c, fixedBody(shop, slotIn(240)));
    await db.availabilityException.create({
      data: {
        branchId: shop.branchId,
        resourceId: shop.staff[0]!.resourceId,
        type: 'BLOCKED',
        startAt: new Date(late.scheduledEnd!),
        endAt: new Date(slotIn(240)),
      },
    });
    await wait(b, late.id);
    await wait(c, last.id);
    data(await a.post(`/bookings/${early.id}/cancel`, { acceptedFeeMinor: 0 }));
    await sweep(shop);
    const { offer } = data<BookingView>(await b.get(`/bookings/${late.id}`));
    const past = { expiresAt: new Date(Date.now() - 1000) };
    const o = await db.slotOffer.update({ where: { id: offer!.id }, data: past });
    await db.bookingHold.update({ where: { id: o.holdId! }, data: past });
    await db.resourceReservation.updateMany({ where: { holdId: o.holdId! }, data: past });
    expect((await b.post(`/slot-offers/${offer!.id}/accept`)).status).toBe(410);
    expect((await track(b, late.id)).scheduledStart).toBe(late.track.scheduledStart);
    await sweep(shop);
    expect(data<BookingView>(await b.get(`/bookings/${late.id}`)).offer).toBeNull();
    const next = data<BookingView>(await c.get(`/bookings/${last.id}`)).offer!;
    expect(next.startAt).toBe(early.track.scheduledStart);
    // Declining keeps the time and stops further offers.
    expect(data<BookingView>(await c.post(`/slot-offers/${next.id}/decline`))).toMatchObject({
      waiting: null,
      offer: null,
      track: { scheduledStart: last.track.scheduledStart },
    });
  });
});
