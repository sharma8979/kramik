import { advance } from '@kramik/domain';
import { payRulesOf, type PolicyRules, type RefundReason, type ShopMeans } from '@kramik/shared';
import type { FinanceCaseKind, PaymentOrder, Prisma } from '@prisma/client';
import { audit } from './audit';
import { confirmHold } from './bookings';
import { digest } from './crypto';
import { withTx, type Db, type Tx } from './db';
import { AppError, notFound } from './errors';
import { flagOn } from './flags';
import type { Gateway, GatewayEvent } from './gateway';
import type { Logger } from './logger';
import { booksOf, giveBack, moneyEvent, restate, settle } from './money';
import { notifyOwner } from './notify';
import { bump, clock, lockAndExpire, open, SYSTEM, type Actor, type Owner, type QueueConfig } from './steps';

/** Paying takes longer than choosing, so a held time gets this much more once a payment has been started. */
const PAY_EXTRA_MS = 5 * 60_000;
/** After this an unpaid order is closed. Money that still arrives later is handled all the same. */
const ORDER_MS = 20 * 60_000;
/** Money that has arrived should not have to wait for another try because the server is busy. */
const PATIENT = { timeoutMs: 25_000 };
export type ConfirmWith = { id: string } | { name: string; relationship: string } | null;

/* ---------- starting an online payment ---------- */
export async function openOrder(
  tx: Tx,
  o: { owner: Owner; provider: string } & ({ holdId: string; attendee: ConfirmWith } | { bookingId: string }),
): Promise<PaymentOrder> {
  if (!(await flagOn(tx, 'online_payments')))
    throw new AppError('CONFLICT', 'Online payment is not available. You can pay at the shop.');
  return 'holdId' in o ? orderForHold(tx, o) : orderForBooking(tx, o);
}
async function orderForHold(
  tx: Tx,
  o: { owner: Owner; provider: string; holdId: string; attendee: ConfirmWith },
) {
  const find = () =>
    tx.bookingHold.findFirst({
      where: { id: o.holdId, ...o.owner, slotOffers: { none: {} } },
      include: { policyVersion: true, booking: { select: { id: true } } },
    });
  const first = await find();
  if (!first) throw notFound('Hold');
  await lockAndExpire(tx, first.branchId);
  const hold = (await find())!;
  if (hold.booking) return orderForBooking(tx, { ...o, bookingId: hold.booking.id });
  const now = await clock(tx);
  if (hold.status !== 'ACTIVE' || hold.expiresAt <= now)
    throw new AppError('EXPIRED', 'Your reserved time has ended. Please choose again.');
  const rules = hold.policyVersion.rules as unknown as PolicyRules;
  const pay = payRulesOf(rules);
  const amountMinor = advance(hold.totalAmountMinor, pay.advancePercent);
  if (pay.online === 'OFF' || amountMinor <= 0)
    throw new AppError('CONFLICT', 'This booking is paid at the shop');
  const confirm = { attendee: o.attendee } as Prisma.InputJsonObject;
  const old = await tx.paymentOrder.findFirst({
    where: { holdId: hold.id, bookingId: null, status: 'CREATED' },
  });
  if (old) return tx.paymentOrder.update({ where: { id: old.id }, data: { confirm } });
  // Counted from when the hold began, so opening the payment page again does not extend it again.
  const expiresAt = new Date(hold.createdAt.getTime() + rules.holdSeconds * 1000 + PAY_EXTRA_MS);
  await tx.bookingHold.update({ where: { id: hold.id }, data: { expiresAt } });
  await tx.resourceReservation.updateMany({
    where: { holdId: hold.id, status: 'HELD' },
    data: { expiresAt },
  });
  return tx.paymentOrder.create({
    data: { holdId: hold.id, provider: o.provider, method: 'ONLINE', amountMinor, confirm, expiresAt },
  });
}
async function orderForBooking(tx: Tx, o: { owner: Owner; provider: string; bookingId: string }) {
  if (!(await tx.booking.count({ where: { id: o.bookingId, ...o.owner } }))) throw notFound('Booking');
  const b = await open(tx, o.bookingId);
  if (payRulesOf(b.rules).online === 'OFF')
    throw new AppError('CONFLICT', 'This booking is paid at the shop');
  const { dueMinor } = await booksOf(tx, b);
  if (dueMinor <= 0) throw new AppError('CONFLICT', 'Nothing is left to pay');
  const old = await tx.paymentOrder.findFirst({ where: { bookingId: b.id, status: 'CREATED' } });
  if (old?.amountMinor === dueMinor) return old;
  // The price has changed since. A late payment of the old amount is still recognised.
  if (old) await tx.paymentOrder.update({ where: { id: old.id }, data: { status: 'EXPIRED' } });
  const order = await tx.paymentOrder.create({
    data: {
      bookingId: b.id,
      provider: o.provider,
      method: 'ONLINE',
      amountMinor: dueMinor,
      expiresAt: new Date((await clock(tx)).getTime() + ORDER_MS),
    },
  });
  await restate(tx, b.id);
  return order;
}
/** Registers the order with the payment company. Outside the transaction, so a slow answer never holds the shop's lock. */
export async function register(db: Db, gateway: Gateway, order: PaymentOrder): Promise<PaymentOrder> {
  if (order.gatewayOrderId) return order;
  let ref: string;
  try {
    ({ ref } = await gateway.createOrder({
      receipt: order.id,
      amountMinor: order.amountMinor,
      currency: order.currency,
    }));
  } catch {
    throw new AppError('UNAVAILABLE', 'The payment service does not answer. Try again, or pay at the shop.');
  }
  // Two tabs may have asked at once; the first answer stays.
  await db.paymentOrder.updateMany({
    where: { id: order.id, gatewayOrderId: null },
    data: { gatewayOrderId: ref },
  });
  return db.paymentOrder.findUniqueOrThrow({ where: { id: order.id } });
}

/* ---------- what the payment company says ---------- */
async function openCase(
  tx: Tx,
  kind: FinanceCaseKind,
  subject: string,
  o: { orderId?: string; paymentId?: string; refundId?: string; detail?: Prisma.InputJsonObject },
) {
  await tx.financeCase.createMany({ data: [{ kind, subject, ...o }], skipDuplicates: true });
}
interface Applied {
  outcome: string;
  orderId?: string;
  paymentId?: string;
}
/**
 * The only way online money enters or leaves the books. `e` must come from a signed message or from asking the
 * payment company. The same event is applied once, however often and in whatever order it arrives.
 */
export async function applyGatewayEvent(
  db: Db,
  gateway: Pick<Gateway, 'name'>,
  e: GatewayEvent,
  c: QueueConfig,
): Promise<string> {
  return withTx(
    db,
    async (tx) => {
      const key = { provider: gateway.name, gatewayEventId: e.id };
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${key.provider}:${e.id}`}, 0))`;
      if (await tx.paymentEvent.count({ where: key })) return 'REPEATED';
      const { outcome, orderId, paymentId } = e.type.startsWith('payment.')
        ? await onPayment(tx, gateway.name, e, c)
        : await onRefund(tx, e);
      await tx.paymentEvent.create({
        data: {
          ...key,
          eventType: e.type,
          payloadDigest: digest(JSON.stringify(e)),
          verified: true,
          outcome,
          orderId,
          paymentId,
        },
      });
      return outcome;
    },
    PATIENT,
  );
}
const ORDER = { booking: true, hold: true } satisfies Prisma.PaymentOrderInclude;
async function onPayment(tx: Tx, provider: string, e: GatewayEvent, c: QueueConfig): Promise<Applied> {
  const find = () =>
    tx.paymentOrder.findUnique({
      where: { provider_gatewayOrderId: { provider, gatewayOrderId: e.orderRef ?? '' } },
      include: ORDER,
    });
  const known = e.orderRef && (await find());
  if (!known) {
    if (e.type === 'payment.captured')
      await openCase(tx, 'UNKNOWN_ORDER', e.paymentRef ?? e.id, {
        detail: { orderRef: e.orderRef, amountMinor: e.amountMinor, currency: e.currency },
      });
    return { outcome: 'UNKNOWN_ORDER' };
  }
  const branchId = known.booking?.branchId ?? known.hold!.branchId;
  await lockAndExpire(tx, branchId);
  const order = (await find())!;
  if (e.type === 'payment.failed') {
    // The customer can try again on the same order, so it stays open.
    if (order.status === 'CREATED') {
      await tx.paymentOrder.update({
        where: { id: order.id },
        data: { failure: e.reason ?? 'The payment did not go through' },
      });
      if (order.bookingId) await restate(tx, order.bookingId);
      if (order.booking) await moneyEvent(tx, order.booking, 'changed');
    }
    return { outcome: 'FAILED', orderId: order.id };
  }
  const same = { provider_gatewayPaymentId: { provider, gatewayPaymentId: e.paymentRef! } };
  const already = await tx.payment.findUnique({ where: same });
  if (already) return { outcome: 'ALREADY_RECORDED', orderId: order.id, paymentId: already.id };
  const payment = await tx.payment.create({
    data: {
      orderId: order.id,
      provider,
      gatewayPaymentId: e.paymentRef,
      amountMinor: e.amountMinor,
      currency: e.currency,
      status: 'CAPTURED',
      means: 'GATEWAY',
      settlementStatus: 'PENDING',
    },
  });
  const ids = { orderId: order.id, paymentId: payment.id };
  await tx.paymentOrder.update({ where: { id: order.id }, data: { status: 'PAID', failure: null } });

  if (e.amountMinor !== order.amountMinor || e.currency !== order.currency) {
    await openCase(tx, 'AMOUNT_MISMATCH', payment.id, {
      ...ids,
      detail: { expectedMinor: order.amountMinor, amountMinor: e.amountMinor, currency: e.currency },
    });
    await returnAll(tx, order, payment, 'WRONG_AMOUNT');
    return { outcome: 'WRONG_AMOUNT', ...ids };
  }
  let bookingId = order.bookingId;
  const before = order.status;
  if (!bookingId) {
    bookingId = await tryConfirm(tx, order, c);
    if (!bookingId) {
      await openCase(tx, 'LATE_PAYMENT', payment.id, { ...ids, detail: { orderStatus: before } });
      await returnAll(tx, order, payment, 'TIME_GONE');
      return { outcome: 'RETURNED', ...ids };
    }
    await tx.paymentOrder.update({ where: { id: order.id }, data: { bookingId } });
  }
  const b = await bump(tx, bookingId, { paymentMethod: 'ONLINE' });
  await moneyEvent(tx, b, 'captured', { amountMinor: e.amountMinor });
  const { refundPendingMinor } = await settle(tx, bookingId, 'PAID_TWICE', SYSTEM);
  if (refundPendingMinor > 0) {
    await openCase(tx, 'DUPLICATE_PAYMENT', payment.id, ids);
    return { outcome: 'RETURNED', ...ids };
  }
  return { outcome: order.bookingId ? 'PAID' : 'BOOKED', ...ids };
}
/** Turns the paid hold into a booking, or leaves no trace when its time or place is gone. */
async function tryConfirm(
  tx: Tx,
  order: PaymentOrder & {
    hold: { id: string; customerId: string | null; guestSessionId: string | null } | null;
  },
  c: QueueConfig,
): Promise<string | null> {
  const hold = order.hold!;
  const { attendee } = (order.confirm ?? {}) as { attendee?: ConfirmWith };
  await tx.$executeRaw`SAVEPOINT confirming`;
  try {
    return await confirmHold(
      tx,
      {
        holdId: hold.id,
        owner: hold.customerId ? { customerId: hold.customerId } : { guestSessionId: hold.guestSessionId! },
        actor: { kind: 'CUSTOMER', userId: hold.customerId },
        attendee,
        paid: true,
      },
      c,
    );
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT confirming`;
    return null;
  }
}
async function returnAll(
  tx: Tx,
  order: PaymentOrder & Prisma.PaymentOrderGetPayload<{ include: typeof ORDER }>,
  payment: { id: string; means: string; amountMinor: number },
  reason: RefundReason,
) {
  await giveBack(tx, { payment, amountMinor: payment.amountMinor, reason, actor: SYSTEM });
  if (order.booking) {
    await restate(tx, order.booking.id);
    await moneyEvent(tx, order.booking, 'refunding', { amountMinor: payment.amountMinor, by: 'SYSTEM' });
    return;
  }
  await notifyOwner(tx, {
    owner: order.hold!.customerId
      ? { customerId: order.hold!.customerId }
      : { guestSessionId: order.hold!.guestSessionId! },
    branchId: order.hold!.branchId,
    type: 'PAYMENT_RETURNED',
    key: `${payment.id}:returned`,
    data: { amountMinor: payment.amountMinor },
  });
}
async function onRefund(tx: Tx, e: GatewayEvent): Promise<Applied> {
  const find = () =>
    tx.refund.findUnique({
      where: { gatewayRefundId: e.refundRef ?? '' },
      include: { payment: { include: { order: { include: ORDER } } } },
    });
  const known = e.refundRef && (await find());
  if (!known) return { outcome: 'UNKNOWN_REFUND' };
  const { order } = known.payment;
  await lockAndExpire(tx, order.booking?.branchId ?? order.hold!.branchId);
  const r = (await find())!;
  const ids = { orderId: order.id, paymentId: r.paymentId };
  if (r.status === 'SUCCEEDED' || r.status === 'FAILED') return { outcome: 'ALREADY_RECORDED', ...ids };
  if (e.type === 'refund.processed' && e.amountMinor !== r.amountMinor) {
    await openCase(tx, 'AMOUNT_MISMATCH', r.id, {
      ...ids,
      refundId: r.id,
      detail: { amountMinor: e.amountMinor },
    });
    return { outcome: 'WRONG_AMOUNT', ...ids };
  }
  await finishRefund(tx, r.id, e.type === 'refund.processed', e.reason);
  return { outcome: e.type === 'refund.processed' ? 'REFUNDED' : 'REFUND_FAILED', ...ids };
}
async function finishRefund(tx: Tx, refundId: string, ok: boolean, failure: string | null) {
  const status = ok ? 'SUCCEEDED' : 'FAILED';
  const r = await tx.refund.update({
    where: { id: refundId },
    data: { status, failure: ok ? null : (failure ?? 'The refund did not go through'), nextTryAt: null },
    include: { payment: { include: { order: { include: ORDER } } } },
  });
  await tx.refundEvent.create({
    data: { refundId, eventReference: `${refundId}:${status}`, status, amountMinor: r.amountMinor },
  });
  if (!ok)
    await openCase(tx, 'REFUND_FAILED', refundId, {
      refundId,
      paymentId: r.paymentId,
      orderId: r.payment.orderId,
      detail: { amountMinor: r.amountMinor },
    });
  const { booking } = r.payment.order;
  if (!booking) return;
  await restate(tx, booking.id);
  // A failed refund is work for Kramik, not news for the customer: their money is still on its way.
  await moneyEvent(tx, booking, ok ? 'refunded' : 'changed', {
    amountMinor: r.amountMinor,
    refundId,
    atShop: r.route === 'AT_SHOP',
  });
}

/* ---------- at the shop ---------- */
/** Money a member of staff says they took. Always labelled as their word, never as confirmed by a payment company. */
export async function recordAtShop(
  tx: Tx,
  o: { bookingId: string; amountMinor: number; means: ShopMeans; actor: Actor & { userId: string } },
) {
  const b = await open(tx, o.bookingId);
  const { dueMinor } = await booksOf(tx, b);
  if (o.amountMinor > dueMinor)
    throw new AppError('CONFLICT', dueMinor ? 'This is more than is left to pay' : 'Nothing is left to pay');
  const order = await tx.paymentOrder.create({
    data: {
      bookingId: b.id,
      provider: 'shop',
      method: 'PAY_AT_SHOP',
      amountMinor: o.amountMinor,
      status: 'PAID',
      payments: {
        create: {
          provider: 'shop',
          amountMinor: o.amountMinor,
          status: 'RECORDED_AT_SHOP',
          means: o.means,
          recordedById: o.actor.userId,
        },
      },
    },
    include: { payments: true },
  });
  // Someone paying at the counter will not finish the online payment they had started.
  await tx.paymentOrder.updateMany({
    where: { bookingId: b.id, status: 'CREATED', method: 'ONLINE' },
    data: { status: 'EXPIRED' },
  });
  await audited(tx, b, 'payment.recorded', o.actor, { amountMinor: o.amountMinor, means: o.means });
  await restate(tx, b.id);
  await moneyEvent(tx, b, 'changed');
  return order.payments[0]!;
}
const audited = async (
  tx: Tx,
  b: { id: string; branchId: string },
  action: string,
  actor: Actor,
  changes: Prisma.InputJsonObject,
  reason?: string,
) => {
  const { businessId } = await tx.branch.findUniqueOrThrow({ where: { id: b.branchId } });
  await audit(tx, {
    actorId: actor.userId,
    action,
    targetType: 'booking',
    targetId: b.id,
    businessId,
    branchId: b.branchId,
    changes,
    reason,
    traceId: actor.traceId,
  });
};
const paymentAtShop = async (tx: Tx, paymentId: string) => {
  const p = await tx.payment.findUnique({
    where: { id: paymentId },
    include: { order: { include: { booking: true } }, refunds: true },
  });
  if (!p?.order.booking || p.means === 'GATEWAY') throw notFound('Payment');
  await lockAndExpire(tx, p.order.booking.branchId);
  return p.order.booking;
};
/** Takes back a payment that was typed in by mistake. The first entry stays in the books, with its reversal. */
export async function undoAtShop(tx: Tx, o: { paymentId: string; actor: Actor }) {
  const b = await paymentAtShop(tx, o.paymentId);
  const p = await tx.payment.findUniqueOrThrow({ where: { id: o.paymentId }, include: { refunds: true } });
  if (p.refunds.some((r) => r.status !== 'FAILED'))
    throw new AppError('CONFLICT', 'Part of this payment has already been given back');
  if (p.createdAt.getTime() < (await clock(tx)).getTime() - 86_400_000)
    throw new AppError('CONFLICT', 'Only payments from the last 24 hours can be corrected');
  await giveBack(tx, {
    payment: p,
    amountMinor: p.amountMinor,
    reason: 'ENTERED_BY_MISTAKE',
    actor: o.actor,
    done: true,
  });
  await audited(tx, b, 'payment.corrected', o.actor, { paymentId: p.id, amountMinor: p.amountMinor });
  await restate(tx, b.id);
  await moneyEvent(tx, b, 'changed');
}
/** Staff handed the money back at the counter. */
export async function handedBack(tx: Tx, o: { refundId: string; actor: Actor }) {
  const r = await tx.refund.findUnique({ where: { id: o.refundId } });
  if (!r || r.route !== 'AT_SHOP') throw notFound('Refund');
  const b = await paymentAtShop(tx, r.paymentId);
  const now = await tx.refund.findUniqueOrThrow({ where: { id: r.id } });
  if (now.status === 'SUCCEEDED') return;
  await finishRefund(tx, r.id, true, null);
  await audited(tx, b, 'refund.handed_back', o.actor, { refundId: r.id, amountMinor: r.amountMinor });
}
/** Lowers what a finished visit costs, and returns the difference. Decided by the owner or by Kramik's finance team. */
export async function refundBooking(
  tx: Tx,
  o: { bookingId: string; amountMinor: number; reason: 'GOODWILL' | 'COMPLAINT'; note: string; actor: Actor },
) {
  const b = await open(tx, o.bookingId);
  if (b.status !== 'COMPLETED')
    throw new AppError(
      'INVALID_TRANSITION',
      'Only a finished visit can be refunded. Cancel the booking instead.',
    );
  const { collectedMinor, refundedMinor } = await booksOf(tx, b);
  if (o.amountMinor > collectedMinor - refundedMinor)
    throw new AppError('CONFLICT', 'This is more than the customer has paid');
  await bump(tx, b.id, { waivedMinor: { increment: o.amountMinor } });
  await settle(tx, b.id, o.reason, o.actor);
  await audited(tx, b, 'refund.requested', o.actor, { amountMinor: o.amountMinor, reason: o.reason }, o.note);
}
/** Tries a failed refund again, as a new entry. */
export async function retryRefund(tx: Tx, o: { refundId: string; actor: Actor }) {
  const r = await tx.refund.findUnique({
    where: { id: o.refundId },
    include: { payment: { include: { order: { include: ORDER } } } },
  });
  if (!r) throw notFound('Refund');
  const { order } = r.payment;
  await lockAndExpire(tx, order.booking?.branchId ?? order.hold!.branchId);
  const latest = await tx.refund.findUniqueOrThrow({ where: { id: r.id } });
  if (latest.status !== 'FAILED') throw new AppError('CONFLICT', 'This refund has not failed');
  await giveBack(tx, {
    payment: r.payment,
    amountMinor: r.amountMinor,
    reason: r.reason as RefundReason,
    actor: o.actor,
  });
  if (order.booking) {
    await restate(tx, order.booking.id);
    await moneyEvent(tx, order.booking, 'changed');
  }
}

/* ---------- periodic work ---------- */
export const MAX_REFUND_TRIES = 5;
/**
 * Catches up with the payment company: asks about payments whose message never came, sends refunds, and asks whether
 * they arrived. `only` limits a pass to one shop; tests use it to stay out of each other's way.
 */
export async function reconcile(
  db: Db,
  gateway: Gateway,
  c: QueueConfig,
  log: Logger,
  only: string | null = null,
) {
  const orders = await db.$queryRaw<{ id: string; ref: string; over: boolean }[]>`
    UPDATE payment_orders SET checked_at = now() WHERE id IN (
      SELECT o.id FROM payment_orders o LEFT JOIN bookings b ON b.id = o.booking_id LEFT JOIN booking_holds h ON h.id = o.hold_id
      WHERE o.provider = ${gateway.name} AND o.gateway_order_id IS NOT NULL AND o.status IN ('CREATED','EXPIRED')
        AND o.created_at BETWEEN now() - interval '2 days' AND now() - interval '1 minute'
        AND (o.checked_at IS NULL OR o.checked_at < now() - CASE o.status WHEN 'CREATED' THEN interval '1 minute' ELSE interval '30 minutes' END)
        AND (${only}::uuid IS NULL OR COALESCE(b.branch_id, h.branch_id) = ${only}::uuid)
      ORDER BY o.checked_at NULLS FIRST LIMIT 20 FOR UPDATE OF o SKIP LOCKED)
    RETURNING id, gateway_order_id ref, (status = 'CREATED' AND expires_at < now() - interval '1 minute') AS over`;
  for (const o of orders)
    await attempt(log, { orderId: o.id }, async () => {
      for (const e of await gateway.eventsOf(o.ref)) await applyGatewayEvent(db, gateway, e, c);
      if (o.over) await closeOrder(db, o.id);
    });
  const due = await db.$queryRaw<
    { id: string; status: string; ref: string | null; payment: string; amount: number; attempts: number }[]
  >`
    UPDATE refunds r SET attempts = r.attempts + 1, next_try_at = now() + make_interval(secs => LEAST(3600, 10 * power(2, r.attempts))::int)
    FROM payments p WHERE p.id = r.payment_id AND r.id IN (
      SELECT x.id FROM refunds x JOIN payments y ON y.id = x.payment_id JOIN payment_orders o ON o.id = y.order_id
        LEFT JOIN bookings b ON b.id = o.booking_id LEFT JOIN booking_holds h ON h.id = o.hold_id
      WHERE x.route = 'GATEWAY' AND y.provider = ${gateway.name} AND x.status IN ('REQUESTED','PROCESSING') AND x.next_try_at <= now()
        AND (${only}::uuid IS NULL OR COALESCE(b.branch_id, h.branch_id) = ${only}::uuid)
      ORDER BY x.next_try_at LIMIT 20 FOR UPDATE OF x SKIP LOCKED)
    RETURNING r.id, r.status::text status, r.gateway_refund_id ref, p.gateway_payment_id payment, r.amount_minor amount, r.attempts`;
  for (const r of due)
    await attempt(log, { refundId: r.id }, async () => {
      if (r.status === 'PROCESSING') {
        const e = await gateway.refundResult(r.ref!);
        if (e) await applyGatewayEvent(db, gateway, e, c);
        return;
      }
      let ref: string;
      try {
        ({ ref } = await gateway.refund({ key: r.id, paymentRef: r.payment, amountMinor: r.amount }));
      } catch (e) {
        if (r.attempts < MAX_REFUND_TRIES) throw e;
        await withTx(db, (tx) =>
          finishRefund(tx, r.id, false, 'The payment company did not accept the refund'),
        );
        return;
      }
      await withTx(db, async (tx) => {
        const sent = await tx.refund.updateMany({
          where: { id: r.id, status: 'REQUESTED' },
          data: {
            status: 'PROCESSING',
            gatewayRefundId: ref,
            attempts: 0,
            nextTryAt: new Date(Date.now() + 5_000),
          },
        });
        if (sent.count)
          await tx.refundEvent.create({
            data: {
              refundId: r.id,
              eventReference: `${r.id}:PROCESSING`,
              status: 'PROCESSING',
              amountMinor: r.amount,
            },
          });
      });
    });
  if (gateway.simulated && !only)
    // Real settlement dates come from the payment company. The simulator says two days.
    await db.$executeRaw`UPDATE payments SET settlement_status = 'SETTLED', settled_at = now()
      WHERE provider = ${gateway.name} AND settlement_status = 'PENDING' AND created_at < now() - interval '2 days'`;
}
async function closeOrder(db: Db, orderId: string) {
  await withTx(db, async (tx) => {
    const o = await tx.paymentOrder.findUniqueOrThrow({ where: { id: orderId }, include: ORDER });
    await lockAndExpire(tx, o.booking?.branchId ?? o.hold!.branchId);
    const { count } = await tx.paymentOrder.updateMany({
      where: { id: orderId, status: 'CREATED' },
      data: { status: 'EXPIRED' },
    });
    if (!count || !o.booking) return;
    await restate(tx, o.booking.id);
    await moneyEvent(tx, o.booking, 'changed');
  });
}
/** One failure never stops the rest of the pass. */
async function attempt(log: Logger, about: object, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    log.warn(
      { ...about, err: e instanceof Error ? e.message : 'unknown' },
      'payment work failed, will retry',
    );
  }
}
