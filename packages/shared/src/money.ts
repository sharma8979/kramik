import { z } from 'zod';
import { bookingInput } from './booking';
import { uuid } from './contracts';
import type { PolicyRules } from './marketplace';
import { ONLINE_PAYMENT, REFUND_REASONS, SHOP_MEANS } from './values';

const when = z.iso.datetime();
const paise = z.number().int().min(0).max(100_000_000);
const note = z.string().trim().min(5, 'Add a short reason').max(300);
export const shopMeans = z.enum(SHOP_MEANS);
export type ShopMeans = z.infer<typeof shopMeans>;
export type RefundReason = (typeof REFUND_REASONS)[number];
export type OnlinePayment = (typeof ONLINE_PAYMENT)[number];

/** Rules saved before online payment existed mean "pay at the shop". */
export const payRulesOf = (r: Pick<PolicyRules, 'payment'>) =>
  r.payment ?? { online: 'OFF' as const, advancePercent: 100 };

/* ---------- money of one booking ---------- */
export const refundView = z.object({
  id: uuid,
  amountMinor: paise,
  /** Asked for, sent to the bank, arrived, or failed. "Succeeded" only after confirmation. */
  status: z.enum(['REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED']),
  reason: z.enum(REFUND_REASONS),
  atShop: z.boolean(),
  at: when,
  updatedAt: when,
});
export type RefundView = z.infer<typeof refundView>;
export const paymentView = z.object({
  id: uuid,
  at: when,
  amountMinor: paise,
  means: z.enum(['GATEWAY', ...SHOP_MEANS]),
  /** Confirmed by the payment company. Otherwise it is what the shop's staff wrote down. */
  confirmed: z.boolean(),
  /** Test money: nothing was really charged. */
  simulated: z.boolean(),
  reference: z.string().nullable(),
  refunds: z.array(refundView),
});
export type PaymentView = z.infer<typeof paymentView>;
export const moneyView = z.object({
  state: z.string(),
  owedMinor: paise,
  dueMinor: paise,
  paidMinor: paise,
  refundedMinor: paise,
  refundPendingMinor: paise,
  payments: z.array(paymentView),
  /** Paying online is possible right now. */
  online: z.boolean(),
  /** An online payment that was started and not finished. */
  openOrderId: uuid.nullable(),
  /** The last online try did not work. */
  failure: z.string().nullable(),
  receipt: z.boolean(),
});
export type MoneyView = z.infer<typeof moneyView>;
export const shopMoneyView = moneyView.extend({
  canRecord: z.boolean(),
  canRefund: z.boolean(),
});
export type ShopMoneyView = z.infer<typeof shopMoneyView>;

/* ---------- paying online ---------- */
/** Either a held time that becomes a booking once it is paid, or what is still open on a booking. */
export const payOrderInput = z.union([bookingInput, z.object({ bookingId: uuid }).strict()]);
export const payOrderView = z.object({
  id: uuid,
  shop: z.string(),
  locality: z.string(),
  amountMinor: paise,
  totalMinor: paise,
  /** RETURNED: the money arrived but the time was gone, so all of it goes back. */
  status: z.enum(['OPEN', 'PAID', 'RETURNED', 'ENDED']),
  failure: z.string().nullable(),
  bookingId: uuid.nullable(),
  branchId: uuid,
  expiresAt: when.nullable(),
  now: when,
  /** The payment company is a stand-in. No money moves. */
  simulated: z.boolean(),
});
export type PayOrderView = z.infer<typeof payOrderView>;
export const testPayInput = z.object({ result: z.enum(['captured', 'failed']) }).strict();

/* ---------- at the shop ---------- */
export const recordPaymentInput = z.object({ amountMinor: paise.min(1), means: shopMeans }).strict();
export const shopRefundInput = z.object({ amountMinor: paise.min(1), note }).strict();
export const paymentRow = z.object({
  id: uuid,
  at: when,
  bookingId: uuid.nullable(),
  reference: z.string().nullable(),
  token: z.number().int().nullable(),
  amountMinor: paise,
  refundedMinor: paise,
  means: z.enum(['GATEWAY', ...SHOP_MEANS]),
  confirmed: z.boolean(),
  settled: z.boolean().nullable(),
});
export type PaymentRow = z.infer<typeof paymentRow>;
export const refundRow = refundView.extend({
  bookingId: uuid.nullable(),
  reference: z.string().nullable(),
  failure: z.string().nullable(),
});
export type RefundRow = z.infer<typeof refundRow>;
export const shopPayments = z.object({
  branch: z.object({ id: uuid, name: z.string(), businessName: z.string(), timezone: z.string() }),
  now: when,
  from: z.iso.date(),
  to: z.iso.date(),
  totals: z.object({
    atShopMinor: paise,
    onlineMinor: paise,
    refundedMinor: paise,
    refundPendingMinor: paise,
    unsettledMinor: paise,
    /** Finished visits that are not fully paid. */
    dueMinor: paise,
    dueCount: z.number().int(),
  }),
  payments: z.array(paymentRow),
  refunds: z.array(refundRow),
  unpaid: z.array(
    z.object({ bookingId: uuid, reference: z.string(), token: z.number().int(), at: when, dueMinor: paise }),
  ),
  /** Lists stop at this many rows; the file has them all. */
  limit: z.number().int(),
});
export type ShopPayments = z.infer<typeof shopPayments>;

/* ---------- receipt ---------- */
/** Written once, when the visit ends. Payments and refunds are added from the books when it is shown. */
export const receiptSnapshot = z.object({
  businessName: z.string(),
  isDemo: z.boolean(),
  branchName: z.string(),
  address: z.string(),
  phone: z.string().nullable(),
  timezone: z.string(),
  reference: z.string(),
  token: z.number().int(),
  attendee: z.string().nullable(),
  startedAt: when.nullable(),
  endedAt: when.nullable(),
  outcome: z.string(),
  items: z.array(
    z.object({ name: z.string(), nameHi: z.string().nullable(), amountMinor: paise.nullable() }),
  ),
  agreedMinor: paise,
  finalMinor: paise,
  feeMinor: paise,
});
export type ReceiptSnapshot = z.infer<typeof receiptSnapshot>;
export const receiptView = z.object({
  number: z.string(),
  issuedAt: when,
  snapshot: receiptSnapshot,
  waivedMinor: paise,
  money: moneyView,
});
export type ReceiptView = z.infer<typeof receiptView>;
