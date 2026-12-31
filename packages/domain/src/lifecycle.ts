/** Booking state machine. Payment, reservation and arrival are separate concerns and never encoded in `status`. */
export type BookingStatus =
  'SCHEDULED' | 'WAITING' | 'CALLED' | 'IN_SERVICE' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
export type BookingAction =
  'CHECK_IN' | 'CALL' | 'START' | 'COMPLETE' | 'DEFER' | 'RESCHEDULE' | 'CANCEL' | 'NO_SHOW';
export type Actor = 'CUSTOMER' | 'STAFF' | 'SYSTEM';

export interface BookingState {
  status: BookingStatus;
  checkedInAt: Date | null;
  calledAt: Date | null;
  graceDeadline: Date | null;
}
export interface TransitionContext {
  actor: Actor;
  now: Date;
  /** CALL: planner/dispatch says this booking is next and its resource is physically free. */
  eligible?: boolean;
  /** START: how consent to begin was established. */
  verification?: 'PIN' | 'EXCEPTION';
  /** NO_SHOW: the turn call was actually communicated. A predicted ETA is not a call. */
  callCommunicated?: boolean;
}
export type TransitionResult =
  { ok: true; next: BookingStatus; alreadyApplied?: boolean } | { ok: false; code: TransitionError };
export type TransitionError =
  | 'INVALID_TRANSITION'
  | 'ACTOR_NOT_ALLOWED'
  | 'NOT_ELIGIBLE'
  | 'NOT_CHECKED_IN'
  | 'VERIFICATION_REQUIRED'
  | 'GRACE_NOT_EXPIRED'
  | 'CALL_NOT_COMMUNICATED'
  | 'CUSTOMER_PRESENT';

interface Rule {
  from: readonly BookingStatus[];
  /** null = status unchanged */
  to: BookingStatus | null;
  actors: readonly Actor[];
}
export const TRANSITIONS: Readonly<Record<BookingAction, Rule>> = {
  CHECK_IN: { from: ['SCHEDULED', 'WAITING', 'CALLED'], to: null, actors: ['CUSTOMER', 'STAFF'] },
  CALL: { from: ['SCHEDULED', 'WAITING'], to: 'CALLED', actors: ['STAFF'] },
  START: { from: ['CALLED'], to: 'IN_SERVICE', actors: ['STAFF'] },
  COMPLETE: { from: ['IN_SERVICE'], to: 'COMPLETED', actors: ['STAFF'] },
  DEFER: { from: ['WAITING', 'CALLED'], to: 'WAITING', actors: ['CUSTOMER', 'STAFF'] },
  RESCHEDULE: { from: ['SCHEDULED'], to: 'SCHEDULED', actors: ['CUSTOMER', 'STAFF'] },
  CANCEL: {
    from: ['SCHEDULED', 'WAITING', 'CALLED'],
    to: 'CANCELLED',
    actors: ['CUSTOMER', 'STAFF', 'SYSTEM'],
  },
  NO_SHOW: { from: ['CALLED'], to: 'NO_SHOW', actors: ['STAFF', 'SYSTEM'] },
};
export const TERMINAL: readonly BookingStatus[] = ['COMPLETED', 'CANCELLED', 'NO_SHOW'];

export function transition(b: BookingState, action: BookingAction, ctx: TransitionContext): TransitionResult {
  const rule = TRANSITIONS[action];
  const fail = (code: TransitionError): TransitionResult => ({ ok: false, code });
  if (!rule.actors.includes(ctx.actor)) return fail('ACTOR_NOT_ALLOWED');
  if (!rule.from.includes(b.status)) return fail('INVALID_TRANSITION');
  switch (action) {
    case 'CHECK_IN':
      return { ok: true, next: b.status, ...(b.checkedInAt ? { alreadyApplied: true } : {}) };
    case 'CALL':
      if (!ctx.eligible) return fail('NOT_ELIGIBLE');
      break;
    case 'START':
      if (!ctx.verification) return fail('VERIFICATION_REQUIRED');
      if (!b.checkedInAt) return fail('NOT_CHECKED_IN');
      break;
    case 'NO_SHOW':
      if (b.checkedInAt) return fail('CUSTOMER_PRESENT');
      if (!b.calledAt || !ctx.callCommunicated) return fail('CALL_NOT_COMMUNICATED');
      if (!b.graceDeadline || ctx.now < b.graceDeadline) return fail('GRACE_NOT_EXPIRED');
      break;
  }
  return { ok: true, next: rule.to ?? b.status };
}
