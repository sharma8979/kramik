import {
  transition,
  type Actor as ActorKind,
  type BookingAction,
  type TransitionContext,
} from '@kramik/domain';
import type { ClosedReason, PolicyRules, QuoteView } from '@kramik/shared';
import type { Booking, CheckInMethod, Prisma, ServiceEventType } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { audit } from './audit';
import { isOverlap, type Tx } from './db';
import { AppError, notFound } from './errors';
import { emit } from './outbox';
import { lockBranch, recalculate } from './queue';

/** Steps shared by everything that changes a booking. Not part of the package's public surface. */
export const MINUTE = 60_000;
export interface Actor {
  kind: ActorKind;
  /** Null for guests and the system. */
  userId: string | null;
  traceId?: string;
}
export const SYSTEM: Actor = { kind: 'SYSTEM', userId: null };
/** Exactly one of the two is set. */
export type Owner = { customerId: string } | { guestSessionId: string };
export interface QueueConfig {
  QUEUE_STALE_AFTER_SECONDS: number;
}
/** What a hold remembers: the accepted quote and how the customer arrived. */
export type HeldQuote = QuoteView & { source: 'ONLINE' | 'QR'; rebookOfId: string | null };

export const taken = () =>
  new AppError('SLOT_UNAVAILABLE', 'This time is no longer free. Please choose another.');
export const CLOSED: Record<ClosedReason, string> = {
  NOT_LISTED: 'This business is not taking bookings',
  CATEGORY_CLOSED: 'Bookings for this category are not open yet',
  MODE_NOT_OFFERED: 'This shop does not offer this way to book',
  PAUSED: 'This shop has paused new bookings',
  FULL: 'This shop is fully booked today',
  CLOSED: 'This shop is closed at this time',
  NOT_OPERATING: 'This shop is not running its live queue right now',
  NO_QUALIFIED_RESOURCE: 'Nobody available can do all of these services',
  NO_FEASIBLE_SLOT: 'There is not enough time left today',
};
export const closed = (r: ClosedReason) => new AppError('CONFLICT', CLOSED[r]);

/* ---------- shared steps ---------- */
/** Holds and offers that ran out stop blocking their time. Must run under the branch lock, before reserving. */
export async function expire(tx: Tx, branchId: string) {
  await tx.$executeRaw`
    UPDATE resource_reservations r SET status = 'EXPIRED', updated_at = now() FROM booking_holds h
    WHERE h.id = r.hold_id AND h.branch_id = ${branchId}::uuid AND r.status = 'HELD' AND r.expires_at <= clock_timestamp()`;
  await tx.$executeRaw`
    UPDATE booking_holds SET status = 'EXPIRED', updated_at = now()
    WHERE branch_id = ${branchId}::uuid AND status = 'ACTIVE' AND expires_at <= clock_timestamp()`;
  const offers = await tx.$executeRaw`
    WITH gone AS (
      UPDATE slot_offers o SET status = 'EXPIRED', updated_at = now() FROM waitlist_entries w
      WHERE w.id = o.waitlist_entry_id AND w.branch_id = ${branchId}::uuid
        AND o.status = 'OFFERED' AND o.expires_at <= clock_timestamp()
      RETURNING w.id)
    UPDATE waitlist_entries SET status = 'WAITING', updated_at = now() WHERE id IN (SELECT id FROM gone) AND status = 'OFFERED'`;
  return offers;
}
export const lockAndExpire = async (tx: Tx, branchId: string) => {
  await lockBranch(tx, branchId);
  return expire(tx, branchId);
};
/** Locks the branch first, then reads the booking, so what is read cannot change underneath. */
export async function open(tx: Tx, bookingId: string): Promise<Booking & { rules: PolicyRules }> {
  const found = await tx.booking.findUnique({ where: { id: bookingId }, select: { branchId: true } });
  if (!found) throw notFound('Booking');
  await lockAndExpire(tx, found.branchId);
  const { policyVersion, ...b } = await tx.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { policyVersion: true },
  });
  return { ...b, rules: policyVersion.rules as unknown as PolicyRules };
}
export const REFUSED: Record<string, string> = {
  INVALID_TRANSITION: 'This booking has already moved on. Refresh to see its latest state.',
  NOT_ELIGIBLE: 'It is not this customer’s turn yet, or nobody is free',
  NOT_CHECKED_IN: 'This customer has not arrived yet',
  CUSTOMER_PRESENT: 'This customer has arrived, so they cannot be marked absent',
  CALL_NOT_COMMUNICATED: 'Tell the customer first, then say how you told them',
  GRACE_NOT_EXPIRED: 'The waiting time after the call has not ended yet',
};
export function step(
  b: Booking,
  action: BookingAction,
  actor: Actor,
  now: Date,
  ctx: Partial<TransitionContext> = {},
) {
  // Dropped-off work follows its own steps; until it is handed over it can only be cancelled.
  if (b.mode === 'DROP_OFF' && action !== 'CANCEL')
    throw new AppError('INVALID_TRANSITION', 'This is a drop-off job. Use the jobs page.');
  const r = transition(b, action, { actor: actor.kind, now, ...ctx });
  if (!r.ok) throw new AppError('INVALID_TRANSITION', REFUSED[r.code] ?? 'This cannot be done now');
  return r.next;
}
export const EVENTS = {
  CONFIRMED: 'booking.confirmed',
  CALLED: 'booking.called',
  CHECKED_IN: 'booking.checked_in',
  DEFERRED: 'booking.deferred',
  RESCHEDULED: 'booking.rescheduled',
  ASSIGNED: 'booking.assigned',
  CANCELLED: 'booking.cancelled',
  NO_SHOW: 'booking.no_show',
  STARTED: 'service.started',
  START_EXCEPTION: 'service.started',
  COMPLETED: 'service.completed',
  PIN_FAILED: 'booking.pin_failed',
  PRIORITY_CHANGED: 'booking.priority_changed',
  JOB_UPDATED: 'job.updated',
} satisfies Partial<Record<ServiceEventType, string>>;
/** History, outbox event and, for staff, an audit entry. Always in the transaction that changed the booking. */
export async function record(
  tx: Tx,
  b: { id: string; branchId: string; version: number },
  type: keyof typeof EVENTS,
  actor: Actor,
  o: { reason?: string; metadata?: Prisma.InputJsonObject; payload?: Prisma.InputJsonObject } = {},
) {
  await tx.serviceEvent.create({
    data: {
      bookingId: b.id,
      type,
      actorId: actor.userId,
      reason: o.reason,
      metadata: { by: actor.kind, ...o.metadata },
    },
  });
  await emit(tx, {
    aggregateType: 'booking',
    aggregateId: b.id,
    eventType: EVENTS[type],
    branchId: b.branchId,
    version: b.version,
    payload: { by: actor.kind, ...o.payload },
    traceId: actor.traceId,
  });
  if (actor.kind !== 'STAFF') return;
  const { businessId } = await tx.branch.findUniqueOrThrow({
    where: { id: b.branchId },
    select: { businessId: true },
  });
  await audit(tx, {
    actorId: actor.userId,
    // Starting without a PIN must stand out in the audit list.
    action: type === 'START_EXCEPTION' ? 'service.start_exception' : EVENTS[type],
    targetType: 'booking',
    targetId: b.id,
    businessId,
    branchId: b.branchId,
    reason: o.reason,
    changes: o.metadata,
    traceId: actor.traceId,
  });
}
export const refresh = (tx: Tx, branchId: string, actor: Actor, c: QueueConfig) =>
  recalculate(tx, branchId, {
    changed: true,
    staleAfterSeconds: c.QUEUE_STALE_AFTER_SECONDS,
    traceId: actor.traceId,
  });
export const bump = (tx: Tx, id: string, data: Prisma.BookingUncheckedUpdateInput) =>
  tx.booking.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
export const release = (tx: Tx, bookingId: string) =>
  tx.resourceReservation.updateMany({
    where: { bookingId, status: { in: ['CONFIRMED', 'EXECUTING'] } },
    data: { status: 'RELEASED' },
  });
export async function reserve(
  tx: Tx,
  o: {
    resourceIds: string[];
    start: number;
    end: number;
    bookingId?: string;
    hold?: { id: string; expiresAt: Date };
  },
) {
  await tx.resourceReservation
    .createMany({
      data: o.resourceIds.map((resourceId) => ({
        resourceId,
        startAt: new Date(o.start),
        endAt: new Date(o.end),
        ...(o.hold
          ? { status: 'HELD' as const, holdId: o.hold.id, expiresAt: o.hold.expiresAt }
          : { status: 'CONFIRMED' as const, bookingId: o.bookingId }),
      })),
    })
    .catch((e: unknown) => {
      throw isOverlap(e) ? taken() : e;
    });
}
export async function nextToken(tx: Tx, branchId: string, queueDate: Date) {
  const top = await tx.queueEntry.aggregate({ where: { branchId, queueDate }, _max: { tokenNumber: true } });
  return (top._max.tokenNumber ?? 0) + 1;
}
/** Easy to read aloud: no 0/O, 1/I/L or U. */
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const reference = () =>
  `KR-${Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

/** Ends any earlier-slot interest and frees the time an open offer was holding. */
export async function closeWaitlist(
  tx: Tx,
  bookingId: string,
  status: 'CANCELLED' | 'FULFILLED' = 'CANCELLED',
) {
  const entries = await tx.waitlistEntry.findMany({
    where: { bookingId, status: { in: ['WAITING', 'OFFERED'] } },
    include: { slotOffers: { where: { status: 'OFFERED' } } },
  });
  for (const e of entries) {
    for (const o of e.slotOffers) await closeOffer(tx, o, 'DECLINED');
    await tx.waitlistEntry.update({ where: { id: e.id }, data: { status } });
  }
}
export async function closeOffer(
  tx: Tx,
  o: { id: string; holdId: string | null },
  status: 'DECLINED' | 'EXPIRED' | 'ACCEPTED',
) {
  await tx.slotOffer.update({ where: { id: o.id }, data: { status } });
  if (o.holdId && status !== 'ACCEPTED') await releaseHoldRow(tx, o.holdId);
}
export async function releaseHoldRow(tx: Tx, holdId: string) {
  await tx.resourceReservation.updateMany({
    where: { holdId, status: 'HELD' },
    data: { status: 'RELEASED' },
  });
  await tx.bookingHold.updateMany({ where: { id: holdId, status: 'ACTIVE' }, data: { status: 'RELEASED' } });
}

export const clock = async (tx: Tx) =>
  (await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() now`)[0]!.now;

/** Staff working on the queue is what makes its estimates trustworthy. */
export async function touch(tx: Tx, branchId: string) {
  await tx.$executeRaw`UPDATE branches SET last_queue_heartbeat = clock_timestamp() WHERE id = ${branchId}::uuid`;
}
/** Opens a booking for staff, checking it belongs to a branch they were already authorised for. */
export async function openForStaff(tx: Tx, bookingId: string) {
  const b = await open(tx, bookingId);
  await touch(tx, b.branchId);
  return b;
}
export async function arrive(
  tx: Tx,
  b: { id: string },
  actor: Actor,
  now: Date,
  method: CheckInMethod = 'RECEPTIONIST',
) {
  await tx.checkIn.create({ data: { bookingId: b.id, method, actorId: actor.userId, recordedAt: now } });
  await record(tx, await bump(tx, b.id, { checkedInAt: now }), 'CHECKED_IN', actor);
}
