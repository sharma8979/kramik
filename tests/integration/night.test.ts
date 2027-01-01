import { createDb, sweepBranch, withTx, type Db } from '@kramik/server';
import type {
  AvailabilityView,
  BusinessDetail,
  CalendarView,
  ReportView,
  ShopPayments,
} from '@kramik/shared';
import { config, startApi, type Client } from './helpers';
import {
  act,
  actAs,
  board,
  book,
  bringIn,
  code,
  data,
  everyDay,
  fixedBody,
  holdBody,
  makeShop,
  pinOf,
  slotIn,
  track,
  zoneAt,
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
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const dateIn = (zone: string, at = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at);

/** From six in the evening until four at night. It is now about one at night there. */
const night = async () => {
  const shop = await makeShop(db, { hour: 1, hours: everyDay(['18:00', '28:00']) });
  const zone = zoneAt(1);
  const calendarDay = dateIn(zone);
  return { shop, staff: await customer(shop.ownerId), zone, calendarDay, evening: addDays(calendarDay, -1) };
};
const free = async (c: Client, shop: Shop, date = '') =>
  data<AvailabilityView>(
    await c.get(
      `/branches/${shop.branchId}/availability?serviceIds=${shop.services.cut}${date && `&date=${date}`}`,
    ),
  );
const setHours = (staff: Client, shop: Shop, openingRules: object) =>
  staff.patch(`/provider/branches/${shop.branchId}`, { openingRules });

describe('the working day', () => {
  it('ends after closing, and at midnight for every shop that closes by then', async () => {
    const { branchId } = await makeShop(db);
    const ends = async (rules: object) => {
      await db.branch.update({ where: { id: branchId }, data: { openingRules: rules } });
      return (await db.branch.findUniqueOrThrow({ where: { id: branchId } })).dayEndsMin;
    };
    expect(await ends(everyDay(['09:00', '21:00']))).toBe(0);
    expect(await ends(everyDay(['00:00', '24:00']))).toBe(0);
    expect(await ends(everyDay())).toBe(0);
    // Two hours after the latest closing of the week, or the earliest opening if that is sooner.
    expect(await ends({ ...everyDay(['10:00', '22:00']), sat: [['18:00', '26:00']] })).toBe(240);
    expect(await ends({ ...everyDay(['18:00', '26:30']), mon: [['03:00', '12:00']] })).toBe(180);
    await expect(ends({ fri: [['18:00', '28:00']], sun: [['03:00', '12:00']] })).rejects.toThrow();
    // Nobody can set it to something that does not fit the hours.
    await db.branch.update({ where: { id: branchId }, data: { dayEndsMin: 5 } });
    expect(await ends({ sat: [['18:00', '26:00']] })).toBe(240);
  });

  it('puts the hours after midnight on the day before', async () => {
    const { branchId } = await makeShop(db);
    // Open on Friday night only. 1 January 2027 is a Friday.
    await db.$executeRaw`UPDATE branches SET timezone = 'Asia/Kolkata', opening_rules = '{"fri":[["18:00","26:00"]]}'::jsonb
      WHERE id = ${branchId}::uuid`;
    const at = async (local: string) =>
      (
        await db.$queryRaw<{ open: boolean; day: string }[]>`
          SELECT branch_open_at(id, t.at) open, business_day(t.at, timezone, day_ends_min)::text AS day
          FROM branches, (SELECT ${`${local}+05:30`}::timestamptz at) t WHERE id = ${branchId}::uuid`
      )[0];
    expect(await at('2027-01-01T01:00:00')).toEqual({ open: false, day: '2026-12-31' });
    expect(await at('2027-01-01T17:59:59')).toEqual({ open: false, day: '2027-01-01' });
    expect(await at('2027-01-01T18:00:00')).toEqual({ open: true, day: '2027-01-01' });
    expect(await at('2027-01-02T01:59:59')).toEqual({ open: true, day: '2027-01-01' });
    expect(await at('2027-01-02T02:00:00')).toEqual({ open: false, day: '2027-01-01' });
    expect(await at('2027-01-02T04:00:00')).toEqual({ open: false, day: '2027-01-02' });
    expect(await at('2027-01-02T19:00:00')).toEqual({ open: false, day: '2027-01-02' });
    const [w] = await db.$queryRaw<{ from: Date; to: Date }[]>`
      SELECT start_at "from", end_at "to" FROM branch_windows(${branchId}::uuid, '2027-01-01', '2027-01-07')`;
    expect([w!.from.toISOString(), w!.to.toISOString()]).toEqual([
      '2027-01-01T12:30:00.000Z',
      '2027-01-01T20:30:00.000Z',
    ]);
  });
});

describe('a shop open past midnight', () => {
  it('keeps one queue and one run of tokens through the night', async () => {
    const { shop, staff, evening } = await night();
    const [a, b] = [await customer(), await customer()];
    const first = await book(a, holdBody(shop));
    const second = await book(b, holdBody(shop));
    expect([first.track.token, second.track.token]).toEqual([1, 2]);
    expect(second.track.eta).toMatchObject({ ahead: 1, confidence: 'LIVE' });
    const rows = await db.queueEntry.findMany({ where: { branchId: shop.branchId } });
    expect(rows.map((r) => r.queueDate.toISOString().slice(0, 10))).toEqual([evening, evening]);
    const view = await board(staff, shop);
    expect([view.today, view.date]).toEqual([evening, evening]);
    expect(view.entries.map((e) => [e.token, e.callable])).toEqual([
      [1, true],
      [2, false],
    ]);

    // The timer leaves the night alone and clears up once the working day is over.
    await withTx(db, (tx) => sweepBranch(tx, shop.branchId, config));
    expect((await track(a, first.id)).status).toBe('WAITING');
    await db.branch.update({
      where: { id: shop.branchId },
      data: { openingRules: everyDay(['18:00', '24:00']) },
    });
    await withTx(db, (tx) => sweepBranch(tx, shop.branchId, config));
    expect((await track(a, first.id)).status).toBe('CANCELLED');
  });

  it('offers times after midnight on the evening they belong to', async () => {
    const { shop, staff, calendarDay, evening, zone } = await night();
    const c = await customer();
    const now = await free(c, shop);
    expect([now.today, now.date]).toEqual([evening, evening]);
    expect(now.live.closed).toBeNull();
    // All that is left of tonight: nothing before now and nothing after four.
    expect(now.fixed.slots.length).toBeGreaterThan(0);
    for (const s of now.fixed.slots) {
      expect(Date.parse(s.startAt)).toBeGreaterThan(Date.now());
      expect(dateIn(zone, new Date(s.startAt))).toBe(calendarDay);
    }
    const next = await free(c, shop, calendarDay);
    const late = next.fixed.slots.filter(
      (s) => dateIn(zone, new Date(s.startAt)) === addDays(calendarDay, 1),
    );
    expect(next.fixed.slots.length).toBeGreaterThan(late.length);
    expect(late.length).toBeGreaterThan(10);

    const b = await book(c, fixedBody(shop, late[2]!.startAt));
    const entry = await db.queueEntry.findUniqueOrThrow({ where: { bookingId: b.id } });
    expect(entry.queueDate.toISOString().slice(0, 10)).toBe(calendarDay);
    expect((await board(staff, shop, calendarDay)).entries.map((e) => e.start)).toEqual([late[2]!.startAt]);
    const week = data<CalendarView>(
      await staff.get(`/provider/branches/${shop.branchId}/calendar?from=${calendarDay}&days=2`),
    );
    expect([week.today, week.dayEndsMin]).toEqual([evening, 360]);
    expect(week.items.map((i) => i.bookingId)).toEqual([b.id]);
    // The next evening does not count it again.
    expect((await board(staff, shop, addDays(calendarDay, 1))).entries).toEqual([]);

    // A cancelled time is free again, and the public page shows tonight's hours.
    data(await c.post(`/bookings/${b.id}/cancel`, { acceptedFeeMinor: 0 }));
    expect((await free(c, shop, calendarDay)).fixed.slots).toContainEqual(late[2]);
    const page = data<BusinessDetail>(await api.client().get(`/businesses/${shop.businessId}`));
    expect(JSON.stringify(page)).toContain('"28:00"');
  });

  it('counts what happens after midnight for the day before', async () => {
    const { shop, staff, evening, calendarDay } = await night();
    const c = await customer();
    const b = await book(c, holdBody(shop));
    await bringIn(staff, b.id);
    data(await act(staff, b.id, 'start', { pin: await pinOf(c, b.id) }));
    await db.$executeRaw`UPDATE bookings SET started_at = started_at - interval '20 minutes' WHERE id = ${b.id}::uuid`;
    data(await act(staff, b.id, 'complete'));
    data(
      await staff.keyed(`/provider/bookings/${b.id}/payments`, { means: 'CASH', amountMinor: 15_000 }),
      201,
    );
    const report = async (day: string) =>
      data<ReportView>(await staff.get(`/provider/branches/${shop.branchId}/reports?from=${day}&to=${day}`));
    const r = await report(evening);
    expect(r.counts).toMatchObject({ booked: 1, completed: 1 });
    // One at night is hour 25 of that day, or hour 24 if the twenty minutes reach back before one.
    expect(r.hours.map((h) => h.visits)).toEqual([1]);
    expect([24, 25]).toContain(r.hours[0]!.hour);
    expect(r.weekdays).toEqual([{ day: ((new Date(evening).getUTCDay() + 6) % 7) + 1, visits: 1 }]);
    expect((await report(calendarDay)).counts.booked).toBe(0);
    const paid = async (day: string) =>
      data<ShopPayments>(
        await staff.get(`/provider/branches/${shop.branchId}/payments?from=${day}&to=${day}`),
      ).payments.length;
    expect([await paid(evening), await paid(calendarDay)]).toEqual([1, 0]);
  });
});

describe('setting the hours', () => {
  it('takes a closing time after midnight and says what does not fit', async () => {
    const { shop, staff } = await night();
    data(await setHours(staff, shop, everyDay(['11:00', '15:00'], ['18:00', '25:30'])));
    const { dayEndsMin } = await db.branch.findUniqueOrThrow({ where: { id: shop.branchId } });
    expect(dayEndsMin).toBe(210);
    for (const wrong of [
      everyDay(['18:00', '30:30']),
      everyDay(['25:00', '27:00']),
      everyDay(['18:00', '26:00'], ['23:00', '27:00']),
      { fri: [['20:00', '28:00']], sat: [['03:00', '11:00']] },
    ])
      expect((await setHours(staff, shop, wrong)).status).toBe(422);
  });

  it('never moves an open booking to another day', async () => {
    const { shop, staff } = await night();
    const c = await customer();
    const b = await book(c, holdBody(shop));
    // Closing by midnight would make it "tomorrow" already, and the waiting customer would be gone from the queue.
    expect(code(await setHours(staff, shop, everyDay(['10:00', '24:00'])))).toBe('CONFLICT');
    data(await setHours(staff, shop, everyDay(['17:00', '27:30'])));
    expect((await board(staff, shop)).entries.map((e) => e.bookingId)).toEqual([b.id]);
    data(await c.post(`/bookings/${b.id}/cancel`, { acceptedFeeMinor: 0 }));
    data(await setHours(staff, shop, everyDay(['10:00', '24:00'])));
  });

  it('protects accepted appointments after midnight', async () => {
    const { shop, staff, calendarDay } = await night();
    const c = await customer();
    const slots = (await free(c, shop, calendarDay)).fixed.slots;
    await book(c, fixedBody(shop, slots.at(-1)!.startAt));
    expect(code(await setHours(staff, shop, everyDay(['18:00', '27:00'])))).toBe('CONFLICT');
  });

  it('plans shifts that end the next morning, and replaces them cleanly', async () => {
    const { shop, staff, calendarDay, evening, zone } = await night();
    const resourceId = shop.staff[0]!.resourceId;
    await db.shift.deleteMany({ where: { resourceId } });
    const plan = (from: string, hours: object, weeks = 1) =>
      staff.post('/provider/shifts', { resourceId, from, weeks, hours });
    // It is still the working day of last evening, so its shift can be changed.
    data(await plan(evening, everyDay(['18:00', '28:00'])));
    expect(code(await plan(addDays(evening, -1), everyDay(['18:00', '28:00'])))).toBe('VALIDATION_FAILED');
    const shifts = () => db.shift.findMany({ where: { resourceId }, orderBy: { startAt: 'asc' } });
    const before = await shifts();
    expect(before).toHaveLength(7);
    for (const s of before) expect(s.endAt.getTime() - s.startAt.getTime()).toBe(10 * 3600_000);
    expect(dateIn(zone, before[0]!.startAt)).toBe(evening);

    const c = await customer();
    const late = (await free(c, shop, calendarDay)).fixed.slots.at(-1)!;
    await book(c, fixedBody(shop, late.startAt));
    // The same hours again are fine; shorter ones would leave the appointment without its person.
    data(await plan(calendarDay, everyDay(['18:00', '28:00'])));
    expect(code(await plan(calendarDay, everyDay(['18:00', '27:00'])))).toBe('CONFLICT');
    expect(await shifts()).toHaveLength(8);
  });

  it('finds the earliest free time in the middle of the night', async () => {
    const { shop, zone, calendarDay } = await night();
    const [r] = await db.$queryRaw<{ at: Date; tomorrow: Date }[]>`
      SELECT branch_earliest(${shop.branchId}::uuid, now(), now() + interval '2 days') at,
        branch_earliest(${shop.branchId}::uuid, ${slotIn(300)}::timestamptz, now() + interval '2 days') tomorrow`;
    expect(dateIn(zone, r!.at)).toBe(calendarDay);
    expect(r!.at.getTime() - Date.now()).toBeLessThan(31 * 60_000);
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeStyle: 'short' }).format(r!.tomorrow);
    expect(hour).toBe('18:00');
    // Fully booked counts until the working day ends, not until midnight.
    await db.branch.update({ where: { id: shop.branchId }, data: { availability: 'FULLY_BOOKED' } });
    const [full] = await db.$queryRaw<{ at: Date }[]>`
      SELECT branch_earliest(${shop.branchId}::uuid, now(), now() + interval '2 days') at`;
    expect(full!.at).toEqual(r!.tomorrow);
  });
});
