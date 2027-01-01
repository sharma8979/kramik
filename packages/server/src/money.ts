import { balance, splitRefund } from '@kramik/domain';
import type { RefundReason } from '@kramik/shared';
import type { Booking, Prisma } from '@prisma/client';
import type { Db, Tx } from './db';
import { emit } from './outbox';
import type { Actor } from './steps';

/** Money of a booking. Every change here happens under the branch lock, together with what caused it. */
const PAID = { payments: { include: { refunds: true } } } satisfies Prisma.PaymentOrderInclude;
type Costs = Pick<
  Booking,
  'status' | 'totalAmountMinor' | 'finalAmountMinor' | 'cancelFeeMinor' | 'waivedMinor'
>;
/** What the booking costs now. Once it is off, only the accepted fee is left. */
export const owedFor = (b: Costs) =>
  b.status === 'CANCELLED' || b.status === 'NO_SHOW'
    ? b.cancelFeeMinor
    : Math.max(0, (b.finalAmountMinor ?? b.totalAmountMinor) - b.waivedMinor);

const sum = (xs: readonly { amountMinor: number }[]) => xs.reduce((n, x) => n + x.amountMinor, 0);
export async function booksOf(db: Db | Tx, b: Costs & { id: string }) {
  const orders = await db.paymentOrder.findMany({
    where: { bookingId: b.id },
    include: PAID,
    orderBy: { createdAt: 'asc' },
  });
  const payments = orders.flatMap((o) => o.payments).filter((p) => p.status !== 'FAILED');
  const refunds = payments.flatMap((p) => p.refunds);
  const counted = refunds.filter((r) => r.status !== 'FAILED');
  const online = orders.filter((o) => o.method === 'ONLINE');
  const money = {
    owedMinor: owedFor(b),
    collectedMinor: sum(payments),
    refundedMinor: sum(counted),
    refundPendingMinor: sum(counted.filter((r) => r.status !== 'SUCCEEDED')),
    paying: online.some((o) => o.status === 'CREATED' && !o.failure),
    failed: !!online.at(-1)?.failure,
  };
  return { payments, refunds, ...money, ...balance(money) };
}
export type Books = Awaited<ReturnType<typeof booksOf>>;

/** Asks for money to go back. The worker sends online refunds; shop staff hand back what was paid there. */
export async function giveBack(
  tx: Tx,
  o: {
    payment: { id: string; means: string };
    amountMinor: number;
    reason: RefundReason;
    actor: Actor;
    /** Already in the customer's hands. */
    done?: boolean;
  },
) {
  const gateway = o.payment.means === 'GATEWAY';
  const status = o.done ? 'SUCCEEDED' : 'REQUESTED';
  const r = await tx.refund.create({
    data: {
      paymentId: o.payment.id,
      amountMinor: o.amountMinor,
      reason: o.reason,
      status,
      route: gateway ? 'GATEWAY' : 'AT_SHOP',
      requestedById: o.actor.userId,
      nextTryAt: gateway ? new Date() : null,
    },
  });
  await tx.refundEvent.create({
    data: { refundId: r.id, eventReference: `${r.id}:${status}`, status, amountMinor: r.amountMinor },
  });
  return r;
}

/** Writes the state other pages read. The books themselves stay the truth. */
export async function restate(tx: Tx, bookingId: string) {
  const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
  const books = await booksOf(tx, b);
  if (books.state !== b.paymentState)
    await tx.booking.update({
      where: { id: bookingId },
      data: { paymentState: books.state, version: { increment: 1 } },
    });
  return { b, books };
}
/** Tells pages and the customer that money moved. */
export const moneyEvent = (
  tx: Tx,
  b: Pick<Booking, 'id' | 'branchId' | 'version'>,
  type: 'captured' | 'refunding' | 'refunded' | 'changed',
  payload: Prisma.InputJsonObject = {},
) =>
  emit(tx, {
    aggregateType: 'booking',
    aggregateId: b.id,
    eventType: `payment.${type}`,
    branchId: b.branchId,
    version: b.version,
    payload,
  });

/**
 * Brings the money in line with what the booking costs now. Anything above that goes back at once: after a
 * cancellation, a lower final price or a second payment by mistake.
 */
export async function settle(tx: Tx, bookingId: string, reason: RefundReason, actor: Actor) {
  const { b, books } = await restate(tx, bookingId);
  if (!books.collectedMinor) return books;
  if (books.overMinor > 0) {
    const parts = splitRefund(
      [...books.payments].reverse().map((p) => ({
        ...p,
        leftMinor: p.amountMinor - sum(p.refunds.filter((r) => r.status !== 'FAILED')),
        online: p.means === 'GATEWAY',
      })),
      books.overMinor,
    );
    for (const { payment, amountMinor } of parts) await giveBack(tx, { payment, amountMinor, reason, actor });
    await moneyEvent(tx, b, 'refunding', {
      amountMinor: books.overMinor,
      atShop: parts.every((p) => !p.payment.online),
      by: actor.kind,
    });
  }
  return (await restate(tx, bookingId)).books;
}
