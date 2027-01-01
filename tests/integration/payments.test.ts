import {
  applyGatewayEvent,
  consumeOnce,
  createDb,
  createGateway,
  createLogger,
  createRedis,
  notifyOf,
  reconcile,
  SimulatedGateway,
  type Db,
  type Gateway,
  type GatewayEvent,
} from '@kramik/server';
import type {
  AdminFinance,
  HoldView,
  MoneyView,
  NoticePage,
  PayOrderView,
  PolicyRules,
  ReceiptView,
  ShopMoneyView,
  ShopPayments,
} from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import { seedId } from '../../prisma/seed';
import { config, startApi, testPhone, type Client } from './helpers';
import {
  act,
  actAs,
  addMember,
  book,
  bringIn,
  code,
  data,
  fixedBody,
  holdBody,
  makeShop,
  pinOf,
  slotIn,
  type Shop,
} from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
let gateway: SimulatedGateway;
const redis = createRedis(config.REDIS_URL);
const log = createLogger('test', 'error');
beforeAll(async () => {
  await redis.connect();
  api = await startApi();
  db = createDb(config.DATABASE_URL);
  gateway = createGateway(config, redis) as SimulatedGateway;
  await db.featureFlag.upsert({
    where: { key: 'online_payments' },
    create: { key: 'online_payments', enabled: true },
    update: { enabled: true },
  });
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});
const signedIn = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
const pays = (online: 'OPTIONAL' | 'REQUIRED', advancePercent = 100, more: Partial<PolicyRules> = {}) => ({
  rules: { ...more, payment: { online, advancePercent } },
});
const open = async (o: Parameters<typeof makeShop>[1] = {}) => {
  const shop = await makeShop(db, o);
  return { shop, staff: await signedIn(shop.ownerId) };
};
const hold = async (c: Client, body: object) => data<HoldView>(await c.post('/booking-holds', body), 201);
const order = async (c: Client, body: object) =>
  data<PayOrderView>(await c.keyed('/payments/orders', body), 201);
const refOf = async (orderId: string) =>
  (await db.paymentOrder.findUniqueOrThrow({ where: { id: orderId } })).gatewayOrderId!;
/** A message as the payment company would send it, over HTTP. */
const hook = (raw: Buffer | string, headers: Record<string, string>) =>
  api
    .client()
    .agent.post('/api/v1/webhooks/payment')
    .set({ 'content-type': 'application/json', ...headers })
    .send(String(raw));
/** The customer pays; the payment company says so. */
const pay = async (orderId: string) => {
  const m = (await gateway.act(await refOf(orderId), 'captured'))!;
  expect((await hook(m.raw, m.headers)).status).toBe(200);
  return m;
};
const money = async (c: Client, id: string) => data<MoneyView>(await c.get(`/bookings/${id}/payments`));
const passes = async (shop: Shop, n: number, g: Gateway = gateway) => {
  for (let i = 0; i < n; i++) {
    await db.$executeRaw`UPDATE refunds SET next_try_at = now() WHERE next_try_at IS NOT NULL
      AND payment_id IN (SELECT p.id FROM payments p JOIN payment_orders o ON o.id = p.order_id
        LEFT JOIN bookings b ON b.id = o.booking_id LEFT JOIN booking_holds h ON h.id = o.hold_id
        WHERE COALESCE(b.branch_id, h.branch_id) = ${shop.branchId}::uuid)`;
    await reconcile(db, g, config, log, shop.branchId);
  }
};
const finish = async (staff: Client, c: Client, id: string, body: object = { outcome: 'DONE' }) => {
  await bringIn(staff, id);
  data(await act(staff, id, 'start', { pin: await pinOf(c, id) }));
  data(await act(staff, id, 'complete', body));
};
const booking = (id: string) => db.booking.findUniqueOrThrow({ where: { id } });

describe('paying online', () => {
  it('books only once the money has arrived, and only for the price on the server', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const h = await hold(c, fixedBody(shop, slotIn(120)));
    expect(h.payment).toEqual({ online: 'REQUIRED', nowMinor: 15_000 });
    expect(code(await c.keyed('/bookings', { holdId: h.id }))).toBe('PAYMENT_REQUIRED');
    // An amount from the browser is not even accepted.
    expect((await c.keyed('/payments/orders', { holdId: h.id, amountMinor: 1 })).status).toBe(422);
    const o = await order(c, { holdId: h.id });
    expect(o).toMatchObject({ status: 'OPEN', amountMinor: 15_000, bookingId: null, simulated: true });
    // Coming back from the payment page proves nothing.
    expect(data<PayOrderView>(await c.get(`/payments/orders/${o.id}`)).status).toBe('OPEN');
    expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(0);
    await pay(o.id);
    const paid = data<PayOrderView>(await c.get(`/payments/orders/${o.id}`));
    expect(paid).toMatchObject({ status: 'PAID' });
    expect(await booking(paid.bookingId!)).toMatchObject({ status: 'SCHEDULED', paymentState: 'PAID' });
    expect(await money(c, paid.bookingId!)).toMatchObject({
      state: 'PAID',
      dueMinor: 0,
      payments: [{ means: 'GATEWAY', confirmed: true, simulated: true, amountMinor: 15_000 }],
    });
  });

  it('refuses messages that are forged, changed or unsigned', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const o = await order(c, { holdId: (await hold(c, holdBody(shop))).id });
    const m = (await gateway.act(await refOf(o.id), 'captured'))!;
    const forged = new SimulatedGateway(redis, 'x'.repeat(40));
    const event = JSON.parse(m.raw.toString()) as GatewayEvent;
    expect((await hook(m.raw, {})).status).toBe(403);
    expect((await hook(JSON.stringify({ ...event, amountMinor: 1 }), m.headers)).status).toBe(403);
    // The same content with a space added is a different message.
    expect((await hook(`${String(m.raw)} `, m.headers)).status).toBe(403);
    const f = forged.signed(event);
    expect((await hook(f.raw, f.headers)).status).toBe(403);
    expect(data<PayOrderView>(await c.get(`/payments/orders/${o.id}`)).status).toBe('OPEN');
    expect(await db.paymentEvent.count({ where: { gatewayEventId: event.id } })).toBe(0);
  });

  it('counts a payment once, however often and however fast the message arrives', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const o = await order(c, { holdId: (await hold(c, holdBody(shop))).id });
    const m = (await gateway.act(await refOf(o.id), 'captured'))!;
    const all = await Promise.all(Array.from({ length: 6 }, () => hook(m.raw, m.headers)));
    expect(all.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(await db.payment.count({ where: { orderId: o.id } })).toBe(1);
    expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(1);
    // The same payment told again under another message number, for example by the repeat check.
    const e = { ...(JSON.parse(m.raw.toString()) as GatewayEvent), id: `other-${randomUUID()}` };
    expect(await applyGatewayEvent(db, gateway, e, config)).toBe('ALREADY_RECORDED');
    expect(await db.payment.count({ where: { orderId: o.id } })).toBe(1);
  });

  it('pressing Pay twice makes one order, and a failed try can be repeated', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const { id: holdId } = await hold(c, holdBody(shop));
    const both = await Promise.all([order(c, { holdId }), order(c, { holdId })]);
    expect(both[0].id).toBe(both[1].id);
    const no = (await gateway.act(await refOf(both[0].id), 'failed'))!;
    expect((await hook(no.raw, no.headers)).status).toBe(200);
    expect(data<PayOrderView>(await c.get(`/payments/orders/${both[0].id}`))).toMatchObject({
      status: 'OPEN',
      failure: 'The test payment was refused',
    });
    await pay(both[0].id);
    expect(data<PayOrderView>(await c.get(`/payments/orders/${both[0].id}`)).status).toBe('PAID');
  });

  it('returns all of it when the time was gone, and says so', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const [c, other] = [await signedIn(), await signedIn()];
    const startAt = slotIn(180);
    const o = await order(c, { holdId: (await hold(c, fixedBody(shop, startAt))).id });
    await db.bookingHold.updateMany({
      where: { branchId: shop.branchId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await db.$executeRaw`UPDATE resource_reservations SET expires_at = now() - interval '1 second'
      WHERE hold_id IN (SELECT id FROM booking_holds WHERE branch_id = ${shop.branchId}::uuid)`;
    const o2 = await order(other, { holdId: (await hold(other, fixedBody(shop, startAt))).id });
    await pay(o2.id);
    await pay(o.id);
    expect(data<PayOrderView>(await c.get(`/payments/orders/${o.id}`))).toMatchObject({
      status: 'RETURNED',
      bookingId: null,
    });
    expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(1);
    expect(await db.financeCase.count({ where: { orderId: o.id, kind: 'LATE_PAYMENT' } })).toBe(1);
    const { items } = data<NoticePage>(await c.get('/notifications'));
    expect(items).toMatchObject([
      { type: 'PAYMENT_RETURNED', bookingId: null, data: { amountMinor: 15_000 } },
    ]);
    await passes(shop, 3);
    const [r] = await db.refund.findMany({ where: { payment: { orderId: o.id } } });
    expect(r).toMatchObject({ status: 'SUCCEEDED', amountMinor: 15_000, reason: 'TIME_GONE' });
    expect(data(await c.get(`/refunds/${r!.id}`))).toMatchObject({ status: 'SUCCEEDED' });
    expect((await other.get(`/refunds/${r!.id}`)).status).toBe(404);
  });

  it('finds out by itself when a message never came', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const o = await order(c, { holdId: (await hold(c, holdBody(shop))).id });
    await gateway.act(await refOf(o.id), 'captured'); // paid, but the message is lost
    await db.paymentOrder.update({
      where: { id: o.id },
      data: { createdAt: new Date(Date.now() - 2 * 60_000) },
    });
    await passes(shop, 1);
    expect(data<PayOrderView>(await c.get(`/payments/orders/${o.id}`)).status).toBe('PAID');
  });

  it('never accepts a different amount as payment', async () => {
    const { shop } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const o = await order(c, { holdId: (await hold(c, holdBody(shop))).id });
    const m = (await gateway.act(await refOf(o.id), 'captured'))!;
    const low = gateway.signed({ ...(JSON.parse(m.raw.toString()) as GatewayEvent), amountMinor: 100 });
    expect((await hook(low.raw, low.headers)).status).toBe(200);
    expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(0);
    expect(await db.financeCase.count({ where: { orderId: o.id, kind: 'AMOUNT_MISMATCH' } })).toBe(1);
    expect(await db.refund.findFirst({ where: { payment: { orderId: o.id } } })).toMatchObject({
      amountMinor: 100,
      reason: 'WRONG_AMOUNT',
    });
  });

  it('asks only for the advance, then for the rest', async () => {
    const { shop, staff } = await open(pays('REQUIRED', 20));
    const c = await signedIn();
    const o = await order(c, { holdId: (await hold(c, holdBody(shop))).id });
    expect(o).toMatchObject({ amountMinor: 3_000, totalMinor: 15_000 });
    await pay(o.id);
    const id = data<PayOrderView>(await c.get(`/payments/orders/${o.id}`)).bookingId!;
    expect(await money(c, id)).toMatchObject({ state: 'PART_PAID', dueMinor: 12_000, online: true });
    await finish(staff, c, id);
    const rest = await order(c, { bookingId: id });
    expect(rest.amountMinor).toBe(12_000);
    await pay(rest.id);
    expect(await money(c, id)).toMatchObject({
      state: 'PAID',
      paidMinor: 15_000,
      dueMinor: 0,
      receipt: true,
    });
    expect((await c.keyed('/payments/orders', { bookingId: id })).status).toBe(409);
  });

  it('stays off for everyone while the platform switch is off', async () => {
    const { shop } = await open({
      rules: { payment: { online: 'OFF', advancePercent: 100 } },
    });
    const c = await signedIn();
    const h = await hold(c, holdBody(shop));
    expect(h.payment).toEqual({ online: 'OFF', nowMinor: 0 });
    expect((await c.keyed('/payments/orders', { holdId: h.id })).status).toBe(409);
    data(await c.keyed('/bookings', { holdId: h.id }), 201);
  });

  it("keeps other people out of someone's payment", async () => {
    const { shop } = await open(pays('OPTIONAL'));
    const [c, stranger] = [await signedIn(), await signedIn()];
    const b = await book(c, holdBody(shop));
    const o = await order(c, { bookingId: b.id });
    expect((await stranger.get(`/payments/orders/${o.id}`)).status).toBe(404);
    expect((await stranger.keyed('/payments/orders', { bookingId: b.id })).status).toBe(404);
    expect((await stranger.get(`/bookings/${b.id}/payments`)).status).toBe(404);
    expect((await stranger.post(`/dev/payments/${o.id}`, { result: 'captured' })).status).toBe(404);
  });
});

describe('giving money back', () => {
  const late = { cancellation: { freeUntilMinutesBefore: 600, lateFeePercent: 25 } };
  const paidBooking = async (c: Client, body: object) => {
    const o = await order(c, { holdId: (await hold(c, body)).id });
    await pay(o.id);
    return data<PayOrderView>(await c.get(`/payments/orders/${o.id}`)).bookingId!;
  };

  it('keeps only the accepted late fee, and one refund goes out once', async () => {
    const { shop } = await open(pays('REQUIRED', 100, late));
    const c = await signedIn();
    const id = await paidBooking(c, fixedBody(shop, slotIn(120)));
    expect((await c.post(`/bookings/${id}/cancel`, { acceptedFeeMinor: 0 })).status).toBe(409);
    const both = await Promise.all([
      c.post(`/bookings/${id}/cancel`, { acceptedFeeMinor: 3_750 }),
      c.post(`/bookings/${id}/cancel`, { acceptedFeeMinor: 3_750 }),
    ]);
    expect(both.some((r) => r.status === 200)).toBe(true);
    expect(await money(c, id)).toMatchObject({
      state: 'REFUND_PENDING',
      owedMinor: 3_750,
      refundPendingMinor: 11_250,
      refundedMinor: 0,
    });
    await passes(shop, 4);
    expect(await money(c, id)).toMatchObject({ state: 'PARTIALLY_REFUNDED', refundedMinor: 11_250 });
    expect(await db.refund.count({ where: { payment: { order: { bookingId: id } } } })).toBe(1);
    const r = data<ReceiptView>(await c.get(`/bookings/${id}/receipt`));
    expect(r.snapshot).toMatchObject({ outcome: 'CANCELLED', feeMinor: 3_750, finalMinor: 0 });
  });

  it('returns everything when the shop cancels, and tells the customer', async () => {
    const { shop, staff } = await open(pays('REQUIRED', 100, late));
    const c = await signedIn();
    const id = await paidBooking(c, fixedBody(shop, slotIn(120)));
    data(await act(staff, id, 'cancel', { reason: 'Power cut in the shop' }));
    expect(await money(c, id)).toMatchObject({ owedMinor: 0, refundPendingMinor: 15_000 });
    const events = await db.outboxEvent.findMany({
      where: { aggregateId: id, eventType: { startsWith: 'payment.' } },
      orderBy: { createdAt: 'asc' },
    });
    for (const { id: eventId, eventType, aggregateId, payload } of events)
      await consumeOnce(db, 'notices', eventId, (tx) =>
        notifyOf(tx, { eventId, eventType, aggregateId, payload }),
      );
    const { items } = data<NoticePage>(await c.get('/notifications'));
    expect(items.map((n) => n.type).sort()).toEqual(['PAYMENT_RECEIVED', 'REFUND_STARTED']);
  });

  it('returns the difference when the final price is lower', async () => {
    const { shop, staff } = await open({
      ...pays('REQUIRED'),
      versions: {
        cut: { pricingMode: 'RANGE', priceMinor: 15_000, minPriceMinor: 15_000, maxPriceMinor: 20_000 },
      },
    });
    const c = await signedIn();
    const id = await paidBooking(c, holdBody(shop));
    await finish(staff, c, id, {
      outcome: 'STOPPED_EARLY',
      finalAmountMinor: 10_000,
      note: 'Stopped half-way',
    });
    expect(await money(c, id)).toMatchObject({ owedMinor: 10_000, refundPendingMinor: 5_000 });
    // Money already on its way back cannot be given back a second time.
    expect(
      (await staff.keyed(`/provider/bookings/${id}/refund`, { amountMinor: 10_001, note: 'Too much' }))
        .status,
    ).toBe(409);
    data(
      await staff.keyed(`/provider/bookings/${id}/refund`, {
        amountMinor: 10_000,
        note: 'Very unhappy customer',
      }),
      201,
    );
    await passes(shop, 4);
    expect(await money(c, id)).toMatchObject({
      state: 'REFUNDED',
      refundedMinor: 15_000,
      refundPendingMinor: 0,
    });
  });

  it('asks a person when the payment company refuses, and tries again on request', async () => {
    const { shop, staff } = await open(pays('REQUIRED'));
    const c = await signedIn();
    const id = await paidBooking(c, fixedBody(shop, slotIn(120)));
    data(await act(staff, id, 'cancel', { reason: 'Closing early today' }));
    await passes(shop, 1);
    const [first] = await db.refund.findMany({ where: { payment: { order: { bookingId: id } } } });
    await gateway.failRefund(first!.gatewayRefundId!);
    await passes(shop, 1);
    // The customer is still owed the money, and never reads "refunded".
    expect(await money(c, id)).toMatchObject({ state: 'REFUND_PENDING', refundedMinor: 0 });
    const finance = await signedIn(
      (
        await db.user.create({
          data: { phone: testPhone(), memberships: { create: { roleId: seedId('role:finance_agent') } } },
        })
      ).id,
    );
    expect((await staff.get('/admin/finance')).status).toBe(403);
    const { cases } = data<AdminFinance>(await finance.get('/admin/finance'));
    const mine = cases.find((x) => x.refundId === first!.id)!;
    expect(mine).toMatchObject({ kind: 'REFUND_FAILED', status: 'OPEN', canRetry: true });
    const retry = () =>
      finance.post(`/admin/finance/refunds/${first!.id}/retry`, { reason: 'The bank is back' });
    data(await retry());
    expect((await retry()).status).toBe(409);
    await passes(shop, 3);
    expect(await money(c, id)).toMatchObject({ state: 'REFUNDED', refundedMinor: 15_000 });
  });

  it('charges someone who did not come at most the late fee, out of what they paid', async () => {
    const { shop, staff } = await open(pays('REQUIRED', 100, late));
    const c = await signedIn();
    const id = await paidBooking(c, holdBody(shop));
    data(await act(staff, id, 'call'));
    await db.booking.update({ where: { id }, data: { graceDeadline: new Date(Date.now() - 1000) } });
    data(await act(staff, id, 'no-show', { told: 'PHONED' }));
    expect(await money(c, id)).toMatchObject({ owedMinor: 3_750, refundPendingMinor: 11_250 });
  });
});

describe('money at the shop', () => {
  const till = async (staff: Client, id: string) =>
    data<ShopMoneyView>(await staff.get(`/provider/bookings/${id}/payments`));
  const record = (staff: Client, id: string, amountMinor: number, key: string = randomUUID()) =>
    staff.keyed(`/provider/bookings/${id}/payments`, { amountMinor, means: 'CASH' }, key);

  it('is always marked as what staff wrote down, and never counted twice', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    const { id } = await book(c, holdBody(shop));
    await finish(staff, c, id);
    expect(await till(staff, id)).toMatchObject({ dueMinor: 15_000, canRecord: true, canRefund: true });
    const key = randomUUID();
    const twice = await Promise.all([record(staff, id, 10_000, key), record(staff, id, 10_000, key)]);
    expect(twice.map((r) => r.status)).toEqual([201, 201]);
    expect((await record(staff, id, 5_001)).status).toBe(409);
    data(await record(staff, id, 5_000), 201);
    expect((await record(staff, id, 1)).status).toBe(409);
    expect(await money(c, id)).toMatchObject({
      state: 'PAID',
      online: false,
      payments: [
        { means: 'CASH', confirmed: false, amountMinor: 10_000 },
        { means: 'CASH', confirmed: false, amountMinor: 5_000 },
      ],
    });
  });

  it('corrects a wrong entry without removing it', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    const { id } = await book(c, holdBody(shop));
    await finish(staff, c, id);
    const reception = await signedIn(await addMember(db, shop, 'receptionist'));
    const p = data<ShopMoneyView>(await record(staff, id, 15_000), 201).payments[0]!;
    expect((await reception.post(`/provider/payments/${p.id}/undo`)).status).toBe(403);
    data(await staff.post(`/provider/payments/${p.id}/undo`));
    expect((await staff.post(`/provider/payments/${p.id}/undo`)).status).toBe(409);
    expect(await till(staff, id)).toMatchObject({ dueMinor: 15_000 });
    expect(await db.payment.count({ where: { order: { bookingId: id } } })).toBe(1);
    await expect(db.payment.delete({ where: { id: p.id } })).rejects.toThrow();
    await expect(db.payment.update({ where: { id: p.id }, data: { amountMinor: 1 } })).rejects.toThrow();
    // Roles: reception may write money down, but not give it back or see all payments.
    data(await record(reception, id, 15_000), 201);
    expect(
      (await reception.keyed(`/provider/bookings/${id}/refund`, { amountMinor: 100, note: 'A small gift' }))
        .status,
    ).toBe(403);
    expect((await reception.get(`/provider/branches/${shop.branchId}/payments`)).status).toBe(403);
  });

  it('lists what was paid, what goes back and what is still open, for this shop only', async () => {
    const { shop, staff } = await open();
    const other = await open();
    const c = await signedIn();
    const [a, b] = [
      await book(c, holdBody(shop)),
      await book(c, holdBody(shop, { serviceIds: [shop.services.beard] })),
    ];
    await finish(staff, c, a.id);
    await finish(staff, c, b.id);
    data(await record(staff, a.id, 15_000), 201);
    data(
      await staff.keyed(`/provider/bookings/${a.id}/refund`, { amountMinor: 5_000, note: 'Not happy' }),
      201,
    );
    const path = `/provider/branches/${shop.branchId}/payments`;
    const before = data<ShopPayments>(await staff.get(path));
    expect(before.totals).toMatchObject({
      atShopMinor: 15_000,
      onlineMinor: 0,
      refundPendingMinor: 5_000,
      refundedMinor: 0,
      dueMinor: 8_000,
      dueCount: 1,
    });
    expect(before.unpaid).toMatchObject([{ bookingId: b.id, dueMinor: 8_000 }]);
    // Cash is handed back at the counter, so it is only "refunded" once someone says it was.
    data(await staff.post(`/provider/refunds/${before.refunds[0]!.id}/handed-back`));
    expect(data<ShopPayments>(await staff.get(path)).totals).toMatchObject({ refundedMinor: 5_000 });
    expect((await other.staff.get(path)).status).toBe(404);
    expect((await other.staff.get(`/provider/bookings/${a.id}/payments`)).status).toBe(404);
    const file = await staff.get(`/provider/branches/${shop.branchId}/payments.csv`);
    expect(file.headers['content-type']).toContain('text/csv');
    expect(file.headers['content-disposition']).toContain('attachment');
    expect(file.text).toContain('150.00');
    expect(file.text).toContain('-50.00');
    expect(file.text).not.toContain('Asha');
    expect(
      await db.auditEvent.count({ where: { action: 'payments.exported', branchId: shop.branchId } }),
    ).toBe(1);
  });
});

it('writes a receipt once, and later changes at the shop do not touch it', async () => {
  const { shop, staff } = await open();
  const [c, stranger] = [await signedIn(), await signedIn()];
  const { id } = await book(c, holdBody(shop));
  expect((await c.get(`/bookings/${id}/receipt`)).status).toBe(404);
  await finish(staff, c, id);
  await db.service.update({ where: { id: shop.services.cut }, data: { name: 'Renamed' } });
  await db.business.update({ where: { id: shop.businessId }, data: { name: 'New owner' } });
  const r = data<ReceiptView>(await c.get(`/bookings/${id}/receipt`));
  expect(r.snapshot).toMatchObject({
    businessName: 'Test Salon',
    items: [{ name: 'cut', amountMinor: 15_000 }],
    finalMinor: 15_000,
    outcome: 'DONE',
  });
  expect(r.money).toMatchObject({ state: 'UNPAID', dueMinor: 15_000 });
  expect((await stranger.get(`/bookings/${id}/receipt`)).status).toBe(404);
});
