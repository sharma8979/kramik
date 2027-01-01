/** All amounts are whole paise. */
export interface Money {
  /** What the booking costs now: the price, the final price, or only the fee once it was cancelled. */
  owedMinor: number;
  /** Money that really arrived. */
  collectedMinor: number;
  /** Given back, or on its way back. Failed refunds do not count. */
  refundedMinor: number;
  /** The part of `refundedMinor` that has not reached the customer yet. */
  refundPendingMinor: number;
  /** An online payment has been started and its result is not known. */
  paying: boolean;
  /** The last online try failed. */
  failed: boolean;
}
export type MoneyState =
  | 'NOT_REQUIRED'
  | 'UNPAID'
  | 'PENDING'
  | 'PART_PAID'
  | 'PAID'
  | 'FAILED'
  | 'REFUND_PENDING'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED';

export function balance(m: Money): { dueMinor: number; overMinor: number; state: MoneyState } {
  const kept = m.collectedMinor - m.refundedMinor;
  const dueMinor = Math.max(0, m.owedMinor - kept);
  return { dueMinor, overMinor: Math.max(0, kept - m.owedMinor), state: stateOf(m, kept, dueMinor) };
}
function stateOf(m: Money, kept: number, due: number): MoneyState {
  // Money that is too much belongs to the customer, also when giving it back has not started or has failed.
  if (m.refundPendingMinor > 0 || kept > m.owedMinor) return 'REFUND_PENDING';
  if (kept <= 0 && m.refundedMinor > 0) return 'REFUNDED';
  if (kept > 0 && due === 0) return m.refundedMinor > 0 ? 'PARTIALLY_REFUNDED' : 'PAID';
  if (m.paying) return 'PENDING';
  if (kept > 0) return 'PART_PAID';
  if (m.owedMinor === 0) return 'NOT_REQUIRED';
  return m.failed ? 'FAILED' : 'UNPAID';
}

/** The part to pay in advance, rounded up to whole rupees and never more than the price. */
export const advance = (totalMinor: number, percent: number) =>
  Math.min(totalMinor, Math.ceil((totalMinor * percent) / 10_000) * 100);

/**
 * Splits money to give back over the payments it came from, newest first, so no payment ever returns more than it
 * brought in. Online money can go back by itself; money taken at the shop has to be handed back there.
 */
export function splitRefund<P extends { id: string; leftMinor: number; online: boolean }>(
  payments: readonly P[],
  amountMinor: number,
): { payment: P; amountMinor: number }[] {
  const out: { payment: P; amountMinor: number }[] = [];
  let left = amountMinor;
  for (const payment of [...payments].sort((a, b) => Number(b.online) - Number(a.online))) {
    const part = Math.min(left, payment.leftMinor);
    if (part > 0) out.push({ payment, amountMinor: part });
    left -= part;
    if (left <= 0) break;
  }
  return out;
}
