import type {
  MoneyView,
  PaymentView,
  PolicyRules,
  ReceiptSnapshot,
  ReceiptView,
  RefundReason,
} from '@kramik/shared';
import { payRulesOf } from '@kramik/shared';
import type { Booking, Payment, Prisma, Refund } from '@prisma/client';
import type { Db, Tx } from './db';
import { notFound } from './errors';
import { flagOn } from './flags';
import { booksOf, settle } from './money';
import type { Actor } from './steps';

const iso = (d: Date | null) => d?.toISOString() ?? null;
export const refundOf = (r: Refund) => ({
  id: r.id,
  amountMinor: r.amountMinor,
  status: r.status,
  reason: r.reason as RefundReason,
  atShop: r.route === 'AT_SHOP',
  at: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const paymentOf = (p: Payment & { refunds: Refund[] }): PaymentView => ({
  id: p.id,
  at: p.createdAt.toISOString(),
  amountMinor: p.amountMinor,
  means: p.means,
  confirmed: p.status === 'CAPTURED',
  simulated: p.provider === 'simulator',
  reference: p.gatewayPaymentId,
  refunds: p.refunds.map(refundOf),
});
const ENDED = ['COMPLETED', 'CANCELLED', 'NO_SHOW'];

/** Everything about a booking's money that its customer, its shop and Kramik may all see. */
export async function moneyOf(db: Db | Tx, bookingId: string): Promise<MoneyView> {
  const b = await db.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { policyVersion: true, receipt: { select: { id: true } } },
  });
  const [books, on, order] = await Promise.all([
    booksOf(db, b),
    flagOn(db, 'online_payments'),
    db.paymentOrder.findFirst({ where: { bookingId, status: 'CREATED', method: 'ONLINE' } }),
  ]);
  const payOnline = payRulesOf(b.policyVersion.rules as unknown as PolicyRules).online !== 'OFF';
  return {
    state: books.state,
    owedMinor: books.owedMinor,
    dueMinor: books.dueMinor,
    paidMinor: books.collectedMinor,
    refundedMinor: books.refundedMinor - books.refundPendingMinor,
    refundPendingMinor: books.refundPendingMinor,
    payments: books.payments.map(paymentOf),
    online: on && payOnline && books.dueMinor > 0 && !['CANCELLED', 'NO_SHOW'].includes(b.status),
    openOrderId: order?.id ?? null,
    failure: order?.failure ?? null,
    receipt: !!b.receipt,
  };
}

/** Squares the money when a booking ends and writes the receipt: always for a visit, otherwise only if money was paid. */
export async function finishMoney(tx: Tx, bookingId: string, reason: RefundReason, actor: Actor) {
  const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
  if (b.status !== 'COMPLETED')
    await tx.paymentOrder.updateMany({
      where: { bookingId, status: 'CREATED' },
      data: { status: 'EXPIRED' },
    });
  const { collectedMinor } = await settle(tx, bookingId, reason, actor);
  if (b.status === 'COMPLETED' || collectedMinor > 0) await issueReceipt(tx, bookingId);
}
/** A receipt is written once and its words never change, even when the shop later renames a service or moves. */
export async function issueReceipt(tx: Tx, bookingId: string) {
  const b = await tx.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: {
      attendee: true,
      queueEntry: true,
      branch: { include: { business: true } },
      bookingItems: { include: { serviceVersion: { include: { service: true } } } },
    },
  });
  if (!ENDED.includes(b.status)) return;
  const snapshot: ReceiptSnapshot = {
    businessName: b.branch.business.name,
    isDemo: b.branch.business.isDemo,
    branchName: b.branch.name,
    address: [b.branch.addressLine, b.branch.locality, b.branch.city, b.branch.pinCode]
      .filter(Boolean)
      .join(', '),
    phone: b.branch.contactPhone,
    timezone: b.branch.timezone,
    reference: b.reference,
    token: b.queueEntry!.tokenNumber,
    attendee: b.attendee?.name ?? null,
    startedAt: iso(b.startedAt),
    endedAt: iso(b.completedAt ?? b.cancelledAt),
    outcome: b.status === 'COMPLETED' ? b.outcome! : b.status,
    items: b.bookingItems.map((i) => ({
      name: i.serviceVersion.service.name,
      nameHi: i.serviceVersion.service.nameHi,
      amountMinor: i.serviceVersion.pricingMode === 'FIXED' ? i.acceptedPriceMinor : null,
    })),
    agreedMinor: b.totalAmountMinor,
    finalMinor: b.status === 'COMPLETED' ? (b.finalAmountMinor ?? b.totalAmountMinor) : 0,
    feeMinor: b.cancelFeeMinor,
  };
  await tx.receipt.createMany({
    data: [
      { bookingId, number: `R-${b.reference}`, snapshot: snapshot as unknown as Prisma.InputJsonObject },
    ],
    skipDuplicates: true,
  });
}
export async function receiptOf(db: Db, b: Pick<Booking, 'id' | 'waivedMinor'>): Promise<ReceiptView> {
  const r = await db.receipt.findUnique({ where: { bookingId: b.id } });
  if (!r) throw notFound('Receipt');
  return {
    number: r.number,
    issuedAt: r.issuedAt.toISOString(),
    snapshot: r.snapshot as unknown as ReceiptSnapshot,
    waivedMinor: b.waivedMinor,
    money: await moneyOf(db, b.id),
  };
}
