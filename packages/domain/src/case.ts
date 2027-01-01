export type CaseStatus = 'OPEN' | 'ASSIGNED' | 'AWAITING_CUSTOMER' | 'RESOLVED' | 'APPEALED' | 'CLOSED';
export type Viewer = 'CUSTOMER' | 'BUSINESS' | 'PLATFORM';
export const APPEAL_DAYS = 14;
const DAY = 86_400_000;

/** Problems with one visit are for the shop to answer too. Everything else stays between the customer and Kramik. */
const WITH_SHOP = ['REFUND', 'PAYMENT', 'SERVICE', 'WRONG_COMPLETION', 'NOT_SERVED', 'WRONG_PRICE'];
export const sharedWithShop = (category: string, hasBooking: boolean) =>
  hasBooking && WITH_SHOP.includes(category);

export interface CaseEntry {
  type: string;
  by: 'CUSTOMER' | 'BUSINESS' | 'PLATFORM' | 'SYSTEM';
  internal: boolean;
}
/** Who may read an entry of a case. `shared` cases are open to the shop; in others it only sees what it was asked. */
export function mayRead(viewer: Viewer, shared: boolean, e: CaseEntry): boolean {
  if (viewer === 'PLATFORM') return true;
  if (e.internal) return false;
  if (viewer === 'BUSINESS') return shared || e.type === 'ASK_SHOP' || e.by === 'BUSINESS';
  return shared || (e.type !== 'ASK_SHOP' && e.by !== 'BUSINESS');
}

export type CaseStep =
  | 'TAKE'
  | 'REPLY'
  | 'ASK_CUSTOMER'
  | 'ASK_SHOP'
  | 'NOTE'
  | 'RESOLVE'
  | 'CLOSE'
  | 'REFUND'
  | 'CUSTOMER_WRITES'
  | 'SHOP_WRITES'
  | 'APPEAL';
/** The state after a step, or null when it is not possible now. */
export function caseNext(
  status: CaseStatus,
  step: CaseStep,
  o: { assigned: boolean; resolvedAt: Date | null; appealed: boolean; now: Date },
): CaseStatus | null {
  if (step === 'NOTE') return status;
  if (status === 'CLOSED') return null;
  const working = status !== 'RESOLVED';
  switch (step) {
    case 'TAKE':
      return working ? 'ASSIGNED' : null;
    case 'REPLY':
    case 'ASK_SHOP':
    case 'REFUND':
      return working && o.assigned ? 'ASSIGNED' : null;
    case 'ASK_CUSTOMER':
      return working && o.assigned ? 'AWAITING_CUSTOMER' : null;
    case 'RESOLVE':
      return working && o.assigned ? 'RESOLVED' : null;
    case 'CLOSE':
      return o.assigned || status === 'RESOLVED' ? 'CLOSED' : null;
    case 'CUSTOMER_WRITES':
      if (!working) return null;
      // An appeal waits for someone new, and an answer brings the case back to whoever has it.
      return status === 'APPEALED' ? 'APPEALED' : o.assigned ? 'ASSIGNED' : 'OPEN';
    case 'SHOP_WRITES':
      return working ? status : null;
    case 'APPEAL':
      return status === 'RESOLVED' && !o.appealed && appealUntil(o.resolvedAt!) > o.now ? 'APPEALED' : null;
  }
}
export const appealUntil = (resolvedAt: Date) => new Date(resolvedAt.getTime() + APPEAL_DAYS * DAY);
