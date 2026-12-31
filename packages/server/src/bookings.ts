import {
  cancellationFee,
  deferredKey,
  transition,
  type Actor as ActorKind,
  type BookingAction,
  type TransitionContext,
} from '@kramik/domain';
import type { ClosedReason, HoldInput, PolicyRules, QuoteView } from '@kramik/shared';
import type { Booking, Prisma, ServiceEventType } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { audit } from './audit';
import { isOverlap, type Db, type Tx } from './db';
import { AppError, notFound } from './errors';
import { emit } from './outbox';
import {
  callable,
  closedReason,
  loadBoard,
  lockBranch,
  openSlots,
  planBoard,
  probeOf,
  recalculate,
  resourceOfStaff,
  type Board,
} from './queue';

const MINUTE = 60_000;
const MAX_ACTIVE_PER_BRANCH = 5;
const MAX_DEFERRALS = 3;
const OFFER_MINUTES = 5;
const MAX_OFFERS = 5;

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

const taken = () => new AppError('SLOT_UNAVAILABLE', 'This time is no longer free. Please choose another.');
const CLOSED: Record<ClosedReason, string> = {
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
const closed = (r: ClosedReason) => new AppError('CONFLICT', CLOSED[r]);

/* ---------- quote ---------- */
export async function quote(
  db: Db | Tx,
  branchId: string,
  serviceIds: string[],
  staffId: string | null,
): Promise<QuoteView> {
  const services = await db.service.findMany({
    where: {
      id: { in: serviceIds },
      branchId,
      status: 'ACTIVE',
      serviceVersions: { some: { active: true } },
    },
    include: { serviceVersions: { where: { active: true } } },
  });
  if (services.length !== serviceIds.length)
    throw new AppError('CONFLICT', 'One of these services is no longer offered. Please choose again.');
  const staff = staffId
    ? await db.staff.findFirst({ where: { id: staffId, branchId, status: 'ACTIVE' } })
    : null;
  if (staffId && !staff)
    throw new AppError('CONFLICT', 'This professional is not available. Choose someone else.');
  const versions = serviceIds.map((id) => {
    const s = services.find((x) => x.id === id)!;
    return { s, v: s.serviceVersions[0]! };
  });
  const sum = (f: (v: (typeof versions)[number]['v']) => number) => versions.reduce((n, x) => n + f(x.v), 0);
  const unknown = versions.some((x) => x.v.pricingMode === 'QUOTE');
  return {
    items: versions.map(({ s, v }) => ({
      serviceId: s.id,
      serviceVersionId: v.id,
      name: s.name,
      nameHi: s.nameHi,
      durationMin: v.durationMin,
      pricing:
        v.pricingMode === 'RANGE'
          ? { mode: 'RANGE', minPriceMinor: v.minPriceMinor!, maxPriceMinor: v.maxPriceMinor! }
          : v.pricingMode === 'QUOTE'
            ? { mode: 'QUOTE' }
            : { mode: 'FIXED', priceMinor: v.priceMinor },
    })),
    durationMin: sum((v) => v.durationMin),
    durationLowMin: sum((v) => v.durationLowMin),
    durationHighMin: sum((v) => v.durationHighMin),
    requiredTypes: [...new Set(versions.flatMap((x) => x.v.requiredResourceTypes))],
    totalMinor: sum((v) => v.priceMinor),
    maxTotalMinor: unknown ? null : sum((v) => (v.pricingMode === 'RANGE' ? v.maxPriceMinor! : v.priceMinor)),
    estimate: versions.some((x) => x.v.pricingMode !== 'FIXED'),
    currency: 'INR',
    staffId,
    staffName: staff?.displayName ?? null,
  };
}

/* ---------- shared steps ---------- */
/** Holds and offers that ran out stop blocking their time. Must run under the branch lock, before reserving. */
async function expire(tx: Tx, branchId: string) {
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
const lockAndExpire = async (tx: Tx, branchId: string) => {
  await lockBranch(tx, branchId);
  return expire(tx, branchId);
};
/** Locks the branch first, then reads the booking, so what is read cannot change underneath. */
async function open(tx: Tx, bookingId: string): Promise<Booking & { rules: PolicyRules }> {
  const found = await tx.booking.findUnique({ where: { id: bookingId }, select: { branchId: true } });
  if (!found) throw notFound('Booking');
  await lockAndExpire(tx, found.branchId);
  const { policyVersion, ...b } = await tx.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { policyVersion: true },
  });
  return { ...b, rules: policyVersion.rules as unknown as PolicyRules };
}
const REFUSED: Record<string, string> = {
  INVALID_TRANSITION: 'This booking has already moved on. Refresh to see its latest state.',
  NOT_ELIGIBLE: 'It is not this customer’s turn yet, or nobody is free',
  CUSTOMER_PRESENT: 'This customer has arrived, so they cannot be marked absent',
  CALL_NOT_COMMUNICATED: 'Tell the customer first, then say how you told them',
  GRACE_NOT_EXPIRED: 'The waiting time after the call has not ended yet',
};
function step(
  b: Booking,
  action: BookingAction,
  actor: Actor,
  now: Date,
  ctx: Partial<TransitionContext> = {},
) {
  const r = transition(b, action, { actor: actor.kind, now, ...ctx });
  if (!r.ok) throw new AppError('INVALID_TRANSITION', REFUSED[r.code] ?? 'This cannot be done now');
  return r.next;
}
const EVENTS = {
  CONFIRMED: 'booking.confirmed',
  CALLED: 'booking.called',
  CHECKED_IN: 'booking.checked_in',
  DEFERRED: 'booking.deferred',
  RESCHEDULED: 'booking.rescheduled',
  ASSIGNED: 'booking.assigned',
  CANCELLED: 'booking.cancelled',
  NO_SHOW: 'booking.no_show',
} satisfies Partial<Record<ServiceEventType, string>>;
/** History, outbox event and, for staff, an audit entry. Always in the transaction that changed the booking. */
async function record(
  tx: Tx,
  b: { id: string; branchId: string; version: number },
  type: keyof typeof EVENTS,
  actor: Actor,
  o: { reason?: string; metadata?: Prisma.InputJsonObject } = {},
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
    payload: {},
    traceId: actor.traceId,
  });
  if (actor.kind !== 'STAFF') return;
  const { businessId } = await tx.branch.findUniqueOrThrow({
    where: { id: b.branchId },
    select: { businessId: true },
  });
  await audit(tx, {
    actorId: actor.userId,
    action: EVENTS[type],
    targetType: 'booking',
    targetId: b.id,
    businessId,
    branchId: b.branchId,
    reason: o.reason,
    changes: o.metadata,
    traceId: actor.traceId,
  });
}
const refresh = (tx: Tx, branchId: string, actor: Actor, c: QueueConfig) =>
  recalculate(tx, branchId, {
    changed: true,
    staleAfterSeconds: c.QUEUE_STALE_AFTER_SECONDS,
    traceId: actor.traceId,
  });
const bump = (tx: Tx, id: string, data: Prisma.BookingUncheckedUpdateInput) =>
  tx.booking.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
const release = (tx: Tx, bookingId: string) =>
  tx.resourceReservation.updateMany({
    where: { bookingId, status: { in: ['CONFIRMED', 'EXECUTING'] } },
    data: { status: 'RELEASED' },
  });
async function reserve(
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
async function nextToken(tx: Tx, branchId: string, queueDate: Date) {
  const top = await tx.queueEntry.aggregate({ where: { branchId, queueDate }, _max: { tokenNumber: true } });
  return (top._max.tokenNumber ?? 0) + 1;
}
/** Easy to read aloud: no 0/O, 1/I/L or U. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const reference = () =>
  `KR-${Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

/** Ends any earlier-slot interest and frees the time an open offer was holding. */
async function closeWaitlist(tx: Tx, bookingId: string, status: 'CANCELLED' | 'FULFILLED' = 'CANCELLED') {
  const entries = await tx.waitlistEntry.findMany({
    where: { bookingId, status: { in: ['WAITING', 'OFFERED'] } },
    include: { slotOffers: { where: { status: 'OFFERED' } } },
  });
  for (const e of entries) {
    for (const o of e.slotOffers) await closeOffer(tx, o, 'DECLINED');
    await tx.waitlistEntry.update({ where: { id: e.id }, data: { status } });
  }
}
async function closeOffer(
  tx: Tx,
  o: { id: string; holdId: string | null },
  status: 'DECLINED' | 'EXPIRED' | 'ACCEPTED',
) {
  await tx.slotOffer.update({ where: { id: o.id }, data: { status } });
  if (o.holdId && status !== 'ACCEPTED') await releaseHoldRow(tx, o.holdId);
}
async function releaseHoldRow(tx: Tx, holdId: string) {
  await tx.resourceReservation.updateMany({
    where: { holdId, status: 'HELD' },
    data: { status: 'RELEASED' },
  });
  await tx.bookingHold.updateMany({ where: { id: holdId, status: 'ACTIVE' }, data: { status: 'RELEASED' } });
}

/* ---------- hold and confirm ---------- */
/**
 * Reserves a time for a few minutes, or fixes the quote for joining the live queue. A live place is only taken when
 * the booking is confirmed. One open hold per customer and branch: choosing again replaces it.
 */
export async function createHold(tx: Tx, input: HoldInput, owner: Owner, c: QueueConfig) {
  await lockAndExpire(tx, input.branchId);
  const old = await tx.bookingHold.findMany({
    where: { ...owner, branchId: input.branchId, status: 'ACTIVE', slotOffers: { none: {} } },
  });
  for (const h of old) await releaseHoldRow(tx, h.id);
  const start = input.startAt === null ? null : Date.parse(input.startAt);
  const board = await loadBoard(tx, input.branchId, { at: start === null ? undefined : new Date(start) });
  const why = closedReason(board, input.mode, c.QUEUE_STALE_AFTER_SECONDS);
  if (why) throw closed(why);
  const q = await quote(tx, input.branchId, input.serviceIds, input.staffId);
  const probe = probeOf(q, resourceOfStaff(board, input.staffId));
  let slot: { start: number; end: number; resourceIds: string[] } | undefined;
  if (start === null) {
    const a = planBoard(board, { probes: [probe] }).get('probe')!;
    if (!a.feasible) throw closed(a.reason);
  } else {
    if (board.branch.date > board.branch.lastDate) throw taken();
    slot = openSlots(board, probe).find((s) => s.start === start);
    if (!slot) throw taken();
  }
  const held: HeldQuote = { ...q, source: input.source, rebookOfId: input.rebookOfId };
  const expiresAt = new Date(board.now + board.branch.rules.holdSeconds * 1000);
  const hold = await tx.bookingHold.create({
    data: {
      ...owner,
      branchId: input.branchId,
      policyVersionId: board.branch.policyId,
      mode: input.mode,
      quote: held as unknown as Prisma.InputJsonObject,
      totalAmountMinor: q.totalMinor,
      startAt: slot && new Date(slot.start),
      endAt: slot && new Date(slot.end),
      expiresAt,
    },
  });
  if (slot) await reserve(tx, { ...slot, hold });
  return hold;
}
const ownedHold = async (tx: Tx, holdId: string, owner: Owner) => {
  const h = await tx.bookingHold.findFirst({
    where: { id: holdId, ...owner, slotOffers: { none: {} } },
    include: { booking: { select: { id: true } } },
  });
  if (!h) throw notFound('Hold');
  return h;
};
export async function releaseHold(tx: Tx, holdId: string, owner: Owner) {
  const { branchId } = await ownedHold(tx, holdId, owner);
  await lockAndExpire(tx, branchId);
  await releaseHoldRow(tx, holdId);
}

export async function confirmHold(
  tx: Tx,
  o: {
    holdId: string;
    owner: Owner;
    actor: Actor;
    attendee?: { id: string } | { name: string; relationship: string } | null;
  },
  c: QueueConfig,
): Promise<string> {
  await lockAndExpire(tx, (await ownedHold(tx, o.holdId, o.owner)).branchId);
  const hold = await ownedHold(tx, o.holdId, o.owner);
  if (hold.booking) return hold.booking.id;
  const board = await loadBoard(tx, hold.branchId, { at: hold.startAt ?? undefined });
  if (hold.status !== 'ACTIVE' || hold.expiresAt.getTime() <= board.now)
    throw new AppError('EXPIRED', 'Your reserved time has ended. Please choose again.');
  const mode = hold.mode as 'FIXED' | 'LIVE_QUEUE';
  const why = closedReason(board, mode, c.QUEUE_STALE_AFTER_SECONDS);
  if (why) throw closed(why);
  // A guest who verifies the same number again gets a new session, so guests are counted by number.
  const person: Prisma.BookingWhereInput =
    'customerId' in o.owner
      ? o.owner
      : {
          guestSession: {
            verifiedPhone: (
              await tx.guestSession.findUniqueOrThrow({ where: { id: o.owner.guestSessionId } })
            ).verifiedPhone,
          },
        };
  const active = await tx.booking.count({
    where: { ...person, branchId: hold.branchId, status: { in: ['SCHEDULED', 'WAITING', 'CALLED'] } },
  });
  if (active >= MAX_ACTIVE_PER_BRANCH)
    throw new AppError('CONFLICT', `You already have ${MAX_ACTIVE_PER_BRANCH} open bookings here`);
  const q = hold.quote as unknown as HeldQuote;
  let attendeeId: string | undefined;
  if (o.attendee && 'id' in o.attendee) {
    const mine =
      'customerId' in o.owner ? { userId: o.owner.customerId } : { guestSessionId: o.owner.guestSessionId };
    if (!(await tx.attendee.count({ where: { id: o.attendee.id, ...mine } }))) throw notFound('Person');
    attendeeId = o.attendee.id;
  } else if (o.attendee) {
    const { id } = await tx.attendee.create({
      data: {
        ...o.attendee,
        consentAt: board.branch.now,
        ...('customerId' in o.owner
          ? { userId: o.owner.customerId }
          : { guestSessionId: o.owner.guestSessionId }),
      },
    });
    attendeeId = id;
  }
  const { id } = await createBooking(
    tx,
    board,
    {
      ...o.owner,
      holdId: hold.id,
      attendeeId,
      source: q.source === 'QR' ? 'QR' : 'guestSessionId' in o.owner ? 'GUEST' : 'ONLINE',
      rebookOfId: q.rebookOfId,
      policyVersionId: hold.policyVersionId,
    },
    q,
    hold.startAt && { start: hold.startAt.getTime(), end: hold.endAt!.getTime() },
    o.actor,
  );
  await tx.resourceReservation.updateMany({
    where: { holdId: hold.id, status: 'HELD' },
    data: { status: 'CONFIRMED', bookingId: id, expiresAt: null },
  });
  await tx.bookingHold.update({ where: { id: hold.id }, data: { status: 'CONSUMED' } });
  await refresh(tx, hold.branchId, o.actor, c);
  return id;
}

/** Shared by online, guest, QR and walk-in bookings, so everyone enters the same queue with the same token series. */
async function createBooking(
  tx: Tx,
  board: Board,
  data: Partial<Prisma.BookingUncheckedCreateInput> & Pick<Booking, 'source' | 'policyVersionId'>,
  q: QuoteView,
  slot: { start: number; end: number } | null,
  actor: Actor,
) {
  if (!slot) {
    const probe = probeOf(q, resourceOfStaff(board, q.staffId));
    const a = planBoard(board, { probes: [probe] }).get('probe')!;
    if (!a.feasible) throw closed(a.reason);
  }
  const queueDate = new Date(board.branch.date);
  const booking = await tx.booking.create({
    data: {
      ...data,
      reference: reference(),
      branchId: board.branch.id,
      mode: slot ? 'FIXED' : 'LIVE_QUEUE',
      status: slot ? 'SCHEDULED' : 'WAITING',
      preferredStaffId: q.staffId,
      scheduledStart: slot && new Date(slot.start),
      scheduledEnd: slot && new Date(slot.end),
      totalAmountMinor: q.totalMinor,
      bookingItems: {
        create: q.items.map((i) => ({
          serviceVersionId: i.serviceVersionId,
          expectedDurationMin: i.durationMin,
          acceptedPriceMinor:
            i.pricing.mode === 'FIXED'
              ? i.pricing.priceMinor
              : i.pricing.mode === 'RANGE'
                ? i.pricing.minPriceMinor
                : 0,
        })),
      },
      queueEntry: {
        create: {
          branch: { connect: { id: board.branch.id } },
          queueDate,
          tokenNumber: await nextToken(tx, board.branch.id, queueDate),
          orderKey: BigInt(board.now),
          estimatedStart: slot && new Date(slot.start),
          estimatedEnd: slot && new Date(slot.end),
        },
      },
    } as Prisma.BookingUncheckedCreateInput,
  });
  await record(tx, booking, 'CONFIRMED', actor);
  return booking;
}

/* ---------- changes by the customer or staff ---------- */
export const feeNow = (
  b: Pick<Booking, 'mode' | 'scheduledStart' | 'totalAmountMinor'>,
  rules: PolicyRules,
  now: number,
) =>
  cancellationFee({
    now,
    scheduledStart: b.mode === 'FIXED' ? (b.scheduledStart?.getTime() ?? null) : null,
    totalMinor: b.totalAmountMinor,
    ...rules.cancellation,
  });
const clock = async (tx: Tx) => (await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() now`)[0]!.now;

export async function cancel(
  tx: Tx,
  o: { bookingId: string; actor: Actor; acceptedFeeMinor?: number; reason?: string },
  c: QueueConfig,
) {
  const b = await open(tx, o.bookingId);
  if (b.status === 'CANCELLED') return;
  const now = await clock(tx);
  step(b, 'CANCEL', o.actor, now);
  const fee = o.actor.kind === 'CUSTOMER' ? feeNow(b, b.rules, now.getTime()) : 0;
  if (o.actor.kind === 'CUSTOMER' && fee !== o.acceptedFeeMinor)
    throw new AppError('CONFLICT', 'The cancellation fee has changed. Please check it and confirm again.');
  await release(tx, b.id);
  await closeWaitlist(tx, b.id);
  const done = await bump(tx, b.id, {
    status: 'CANCELLED',
    cancelledAt: now,
    cancelReason: o.reason,
    cancelFeeMinor: fee,
  });
  await tx.queueEntry.update({ where: { bookingId: b.id }, data: { eligibility: 'DONE', position: null } });
  await record(tx, done, 'CANCELLED', o.actor, { reason: o.reason, metadata: { feeMinor: fee } });
  await refresh(tx, b.branchId, o.actor, c);
}

/** After free cancellation has ended, moving to another day would sidestep the fee, so only later today is allowed. */
export const sameDayOnly = (
  b: Pick<Booking, 'scheduledStart'>,
  rules: PolicyRules,
  now: number,
  actor: ActorKind,
) =>
  actor === 'CUSTOMER' &&
  rules.cancellation.lateFeePercent > 0 &&
  now > b.scheduledStart!.getTime() - rules.cancellation.freeUntilMinutesBefore * MINUTE;

async function itemsQuote(tx: Db | Tx, bookingId: string): Promise<QuoteView> {
  const b = await tx.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: {
      preferredStaff: true,
      bookingItems: { include: { serviceVersion: { include: { service: true } } } },
    },
  });
  return bookingQuote(b);
}
/** The accepted quote, rebuilt from the versions the booking points at. Later catalogue changes do not affect it. */
export function bookingQuote(
  b: Prisma.BookingGetPayload<{
    include: {
      preferredStaff: true;
      bookingItems: { include: { serviceVersion: { include: { service: true } } } };
    };
  }>,
): QuoteView {
  const vs = b.bookingItems.map((i) => i.serviceVersion);
  const sum = (f: (v: (typeof vs)[number]) => number) => vs.reduce((n, v) => n + f(v), 0);
  return {
    items: vs.map((v) => ({
      serviceId: v.serviceId,
      serviceVersionId: v.id,
      name: v.service.name,
      nameHi: v.service.nameHi,
      durationMin: v.durationMin,
      pricing:
        v.pricingMode === 'RANGE'
          ? { mode: 'RANGE', minPriceMinor: v.minPriceMinor!, maxPriceMinor: v.maxPriceMinor! }
          : v.pricingMode === 'QUOTE'
            ? { mode: 'QUOTE' }
            : { mode: 'FIXED', priceMinor: v.priceMinor },
    })),
    durationMin: sum((v) => v.durationMin),
    durationLowMin: sum((v) => v.durationLowMin),
    durationHighMin: sum((v) => v.durationHighMin),
    requiredTypes: [...new Set(vs.flatMap((v) => v.requiredResourceTypes))],
    totalMinor: b.totalAmountMinor,
    maxTotalMinor: vs.some((v) => v.pricingMode === 'QUOTE')
      ? null
      : sum((v) => (v.pricingMode === 'RANGE' ? v.maxPriceMinor! : v.priceMinor)),
    estimate: vs.some((v) => v.pricingMode !== 'FIXED'),
    currency: 'INR',
    staffId: b.preferredStaffId,
    staffName: b.preferredStaff?.displayName ?? null,
  };
}

/** Times this booking could move to on one day. Its own reserved time counts as free. */
export async function rescheduleSlots(
  db: Db | Tx,
  b: Booking & { rules: PolicyRules },
  actor: ActorKind,
  o: { at?: Date | string; staffId?: string | null },
) {
  const staffId = o.staffId === undefined ? b.preferredStaffId : o.staffId;
  const board = await loadBoard(db, b.branchId, { at: o.at ?? b.scheduledStart ?? undefined, without: b.id });
  const q = await itemsQuote(db, b.id);
  const onlyDay = sameDayOnly(b, b.rules, board.now, actor);
  const s = board.branch;
  const possible =
    s.date >= s.today &&
    s.date <= s.lastDate &&
    s.listed &&
    s.categoryStatus === 'ENABLED' &&
    (!onlyDay || (b.scheduledStart! >= s.dayStart && b.scheduledStart! < s.dayEnd));
  const slots = possible
    ? openSlots(board, probeOf(q, resourceOfStaff(board, staffId))).filter(
        (x) =>
          (x.start !== b.scheduledStart!.getTime() || staffId !== b.preferredStaffId) &&
          (!onlyDay || x.start > b.scheduledStart!.getTime()),
      )
    : [];
  return { board, onlyDay, slots, staffId };
}

export async function reschedule(
  tx: Tx,
  o: { bookingId: string; startAt: string; staffId?: string | null; actor: Actor; reason?: string },
  c: QueueConfig,
) {
  const b = await open(tx, o.bookingId);
  step(b, 'RESCHEDULE', o.actor, new Date());
  if (b.checkedInAt)
    throw new AppError('INVALID_TRANSITION', 'You have already arrived. Please speak to the shop.');
  const start = Date.parse(o.startAt);
  const { board, slots, staffId } = await rescheduleSlots(tx, b, o.actor.kind, {
    at: new Date(start),
    staffId: o.staffId,
  });
  const slot = slots.find((s) => s.start === start);
  if (!slot) throw taken();
  // Old and new change together: if the new time cannot be reserved, everything rolls back and the old one stays.
  await release(tx, b.id);
  await closeWaitlist(tx, b.id);
  await moveTo(tx, b, slot, board, o.actor, { staffId, reason: o.reason });
  await refresh(tx, b.branchId, o.actor, c);
}
async function moveTo(
  tx: Tx,
  b: Booking,
  slot: { start: number; end: number; resourceIds: string[] },
  board: Board,
  actor: Actor,
  o: { staffId?: string | null; reason?: string } = {},
) {
  await reserve(tx, { ...slot, bookingId: b.id });
  const moved = await bump(tx, b.id, {
    scheduledStart: new Date(slot.start),
    scheduledEnd: new Date(slot.end),
    ...(o.staffId === undefined ? {} : { preferredStaffId: o.staffId }),
  });
  const entry = await tx.queueEntry.findUniqueOrThrow({ where: { bookingId: b.id } });
  const queueDate = new Date(board.branch.date);
  await tx.queueEntry.update({
    where: { id: entry.id },
    data: {
      ...(entry.queueDate.getTime() === queueDate.getTime()
        ? {}
        : { queueDate, tokenNumber: await nextToken(tx, b.branchId, queueDate) }),
      eligibility: 'NOT_YET',
      position: null,
      estimatedStart: new Date(slot.start),
      estimatedStartLow: null,
      estimatedStartHigh: null,
      estimatedEnd: new Date(slot.end),
    },
  });
  await record(tx, moved, 'RESCHEDULED', actor, {
    reason: o.reason,
    metadata: { from: b.scheduledStart!.toISOString(), to: new Date(slot.start).toISOString() },
  });
}

/** Where someone would land if they asked for this many more minutes. Null when it no longer fits today. */
function deferral(board: Board, bookingId: string, minutes: number) {
  const me = board.bookings.find((x) => x.row.id === bookingId)!;
  const readyAt = board.now + minutes * MINUTE;
  // Someone already called stops occupying the chair while they are away.
  const freed: Board = {
    ...board,
    resources: board.resources.map((r) => ({ ...r, busy: r.busy.filter((x) => x.bookingId !== bookingId) })),
    bookings: board.bookings.filter((x) => x !== me),
  };
  const rest = planBoard(freed);
  const others = freed.bookings
    .filter((x) => x.row.status === 'WAITING')
    .map((x) => {
      const a = rest.get(x.row.id);
      return { orderKey: x.request.orderKey, start: a?.feasible ? a.start : null };
    });
  const orderKey = deferredKey(me.request.orderKey, readyAt, others);
  const request = { ...me.request, pinned: undefined, orderKey, notBefore: readyAt };
  const waiting = { row: { ...me.row, status: 'WAITING' as const }, request };
  const a = planBoard({ ...freed, bookings: [...freed.bookings, waiting] }).get(bookingId);
  return a?.feasible ? { readyAt, orderKey, assignment: a } : null;
}
const mayDefer = async (db: Db | Tx, b: Booking, actor: ActorKind) =>
  (b.status === 'WAITING' || b.status === 'CALLED') &&
  !b.checkedInAt &&
  (actor === 'STAFF' ||
    (await db.serviceEvent.count({ where: { bookingId: b.id, type: 'DEFERRED' } })) < MAX_DEFERRALS);
export async function deferOptions(db: Db | Tx, b: Booking, minutes: readonly number[]) {
  if (!(await mayDefer(db, b, 'CUSTOMER'))) return { board: null, options: [] };
  const board = await loadBoard(db, b.branchId);
  if (!board.bookings.some((x) => x.row.id === b.id)) return { board: null, options: [] };
  // Being ready before the turn is expected anyway changes nothing, so it is not a choice.
  const now = b.status === 'WAITING' ? planBoard(board).get(b.id) : undefined;
  return {
    board,
    options: minutes.flatMap((m) => {
      const d = deferral(board, b.id, m);
      return d && !(now?.feasible && d.assignment.start <= now.start)
        ? { minutes: m, assignment: d.assignment }
        : [];
    }),
  };
}
export async function defer(tx: Tx, o: { bookingId: string; minutes: number; actor: Actor }, c: QueueConfig) {
  const b = await open(tx, o.bookingId);
  if (b.checkedInAt) throw new AppError('INVALID_TRANSITION', 'This customer has already arrived');
  step(b, 'DEFER', o.actor, new Date());
  if (!(await mayDefer(tx, b, o.actor.kind)))
    throw new AppError('CONFLICT', `You can move back at most ${MAX_DEFERRALS} times`);
  const d = deferral(await loadBoard(tx, b.branchId), b.id, o.minutes);
  if (!d) throw new AppError('CONFLICT', 'There is no later place today. Your place has not changed.');
  await release(tx, b.id);
  const later = await bump(tx, b.id, {
    status: 'WAITING',
    calledAt: null,
    callSeenAt: null,
    graceDeadline: null,
  });
  await tx.queueEntry.update({
    where: { bookingId: b.id },
    data: { orderKey: BigInt(d.orderKey), notBefore: new Date(d.readyAt) },
  });
  await record(tx, later, 'DEFERRED', o.actor, { metadata: { minutes: o.minutes } });
  await refresh(tx, b.branchId, o.actor, c);
}

/** The customer's own page showed the call. This is the evidence a no-show needs. */
export async function callSeen(tx: Tx, bookingId: string) {
  const b = await open(tx, bookingId);
  if (b.status !== 'CALLED' || b.callSeenAt) return;
  const seen = await bump(tx, b.id, { callSeenAt: await clock(tx) });
  await emit(tx, {
    aggregateType: 'booking',
    aggregateId: b.id,
    eventType: 'booking.call_seen',
    branchId: b.branchId,
    version: seen.version,
    payload: {},
  });
}

/** A walk-in customer takes over their own booking from the link staff gave them. The link works once. */
export async function claim(tx: Tx, o: { shareId: string; owner: Owner; actor: Actor }) {
  const { bookingId } = await tx.bookingShare.findUniqueOrThrow({ where: { id: o.shareId } });
  const b = await open(tx, bookingId);
  const used = await tx.bookingShare.updateMany({
    where: { id: o.shareId, claimable: true, revokedAt: null },
    data: { claimable: false },
  });
  if (!used.count || b.customerId || b.guestSessionId)
    throw new AppError('CONFLICT', 'This booking has already been claimed');
  await bump(tx, b.id, o.owner);
  await audit(tx, {
    actorId: o.actor.userId,
    action: 'booking.claimed',
    targetType: 'booking',
    targetId: b.id,
    branchId: b.branchId,
    traceId: o.actor.traceId,
  });
  return b.id;
}

/* ---------- staff operations ---------- */
/** Staff working on the queue is what makes its estimates trustworthy. */
export async function touch(tx: Tx, branchId: string) {
  await tx.$executeRaw`UPDATE branches SET last_queue_heartbeat = clock_timestamp() WHERE id = ${branchId}::uuid`;
}
/** Opens a booking for staff, checking it belongs to a branch they were already authorised for. */
async function openForStaff(tx: Tx, bookingId: string) {
  const b = await open(tx, bookingId);
  await touch(tx, b.branchId);
  return b;
}
export async function call(tx: Tx, o: { bookingId: string; actor: Actor }, c: QueueConfig) {
  const b = await openForStaff(tx, o.bookingId);
  if (b.status === 'CALLED') return;
  const board = await loadBoard(tx, b.branchId);
  const resourceIds = callable(board).get(b.id);
  step(b, 'CALL', o.actor, board.branch.now, { eligible: !!resourceIds });
  const me = board.bookings.find((x) => x.row.id === b.id)!;
  const promised = b.status === 'SCHEDULED' ? b.scheduledStart!.getTime() : null;
  // A late appointment keeps the time it was promised. Anyone else gets the resource from now.
  if (promised === null || board.now < promised) {
    await release(tx, b.id);
    await reserve(tx, {
      resourceIds: resourceIds!,
      start: board.now,
      end: board.now + me.request.durationMs,
      bookingId: b.id,
    });
  }
  const called = await bump(tx, b.id, {
    status: 'CALLED',
    calledAt: board.branch.now,
    // Being called early never costs anyone their waiting time.
    graceDeadline: new Date(Math.max(board.now, promised ?? 0) + b.rules.graceMinutes * MINUTE),
  });
  await closeWaitlist(tx, b.id);
  await record(tx, called, 'CALLED', o.actor);
  await refresh(tx, b.branchId, o.actor, c);
}
export async function checkInByStaff(tx: Tx, o: { bookingId: string; actor: Actor }, c: QueueConfig) {
  const b = await openForStaff(tx, o.bookingId);
  const now = await clock(tx);
  step(b, 'CHECK_IN', o.actor, now);
  if (b.checkedInAt) return;
  const [today] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT q.queue_date = (clock_timestamp() AT TIME ZONE br.timezone)::date ok
    FROM queue_entries q JOIN branches br ON br.id = q.branch_id WHERE q.booking_id = ${b.id}::uuid`;
  if (!today?.ok) throw new AppError('CONFLICT', 'This booking is for another day');
  await arrive(tx, b, o.actor, now);
  await refresh(tx, b.branchId, o.actor, c);
}
async function arrive(tx: Tx, b: { id: string }, actor: Actor, now: Date) {
  await tx.checkIn.create({
    data: { bookingId: b.id, method: 'RECEPTIONIST', actorId: actor.userId, recordedAt: now },
  });
  await record(tx, await bump(tx, b.id, { checkedInAt: now }), 'CHECKED_IN', actor);
}
export async function noShow(
  tx: Tx,
  o: { bookingId: string; actor: Actor; told?: 'PHONED' | 'ANNOUNCED' | null },
  c: QueueConfig,
) {
  const b = o.actor.kind === 'STAFF' ? await openForStaff(tx, o.bookingId) : await open(tx, o.bookingId);
  if (b.status === 'NO_SHOW') return;
  step(b, 'NO_SHOW', o.actor, await clock(tx), { callCommunicated: !!b.callSeenAt || !!o.told });
  await release(tx, b.id);
  const done = await bump(tx, b.id, { status: 'NO_SHOW' });
  await tx.queueEntry.update({ where: { bookingId: b.id }, data: { eligibility: 'DONE', position: null } });
  await record(tx, done, 'NO_SHOW', o.actor, {
    metadata: {
      calledAt: b.calledAt!.toISOString(),
      evidence: b.callSeenAt ? 'SEEN_ON_PAGE' : o.told!,
      ...(b.callSeenAt ? { seenAt: b.callSeenAt.toISOString() } : {}),
    },
  });
  await refresh(tx, b.branchId, o.actor, c);
}
/** Gives a booking to someone else, or to whoever is free first. A customer's own choice needs their agreement. */
export async function assign(
  tx: Tx,
  o: { bookingId: string; staffId: string | null; customerAgreed: boolean; reason: string; actor: Actor },
  c: QueueConfig,
) {
  const b = await openForStaff(tx, o.bookingId);
  if (b.status !== 'SCHEDULED' && b.status !== 'WAITING')
    throw new AppError('INVALID_TRANSITION', REFUSED.INVALID_TRANSITION!);
  if (b.preferredStaffId && b.preferredStaffId !== o.staffId && !o.customerAgreed)
    throw new AppError('VALIDATION_FAILED', 'This customer chose their professional', {
      fieldErrors: { customerAgreed: ['Confirm that the customer agreed'] },
    });
  if (
    o.staffId &&
    !(await tx.staff.count({ where: { id: o.staffId, branchId: b.branchId, status: 'ACTIVE' } }))
  )
    throw notFound('Team member');
  const board = await loadBoard(tx, b.branchId, { at: b.scheduledStart ?? undefined, without: b.id });
  const probe = probeOf(await itemsQuote(tx, b.id), resourceOfStaff(board, o.staffId));
  if (b.status === 'SCHEDULED') {
    const slot = openSlots(board, probe, b.scheduledStart!.getTime())[0];
    if (!slot) throw taken();
    await release(tx, b.id);
    await reserve(tx, { ...slot, bookingId: b.id });
  } else {
    const a = planBoard(board, { probes: [probe] }).get('probe')!;
    if (!a.feasible) throw closed(a.reason);
  }
  const done = await bump(tx, b.id, { preferredStaffId: o.staffId });
  await record(tx, done, 'ASSIGNED', o.actor, {
    reason: o.reason,
    metadata: { from: b.preferredStaffId, to: o.staffId, customerAgreed: o.customerAgreed },
  });
  await refresh(tx, b.branchId, o.actor, c);
}
/** Someone at the counter joins now, or staff book a time for a caller. No phone is needed. */
export async function walkIn(
  tx: Tx,
  o: {
    branchId: string;
    serviceIds: string[];
    staffId: string | null;
    label: string | null;
    startAt: string | null;
    actor: Actor;
  },
  c: QueueConfig,
): Promise<string> {
  await lockAndExpire(tx, o.branchId);
  await touch(tx, o.branchId);
  const start = o.startAt === null ? null : Date.parse(o.startAt);
  const board = await loadBoard(tx, o.branchId, { at: start === null ? undefined : new Date(start) });
  if (!board.branch.listed) throw closed('NOT_LISTED');
  if (board.branch.categoryStatus !== 'ENABLED') throw closed('CATEGORY_CLOSED');
  const q = await quote(tx, o.branchId, o.serviceIds, o.staffId);
  let slot: ReturnType<typeof openSlots>[number] | undefined;
  if (start !== null) {
    slot =
      board.branch.date <= board.branch.lastDate
        ? openSlots(board, probeOf(q, resourceOfStaff(board, o.staffId))).find((s) => s.start === start)
        : undefined;
    if (!slot) throw taken();
  }
  const b = await createBooking(
    tx,
    board,
    { source: 'WALK_IN', walkInLabel: o.label, policyVersionId: board.branch.policyId },
    q,
    slot ?? null,
    o.actor,
  );
  if (slot) await reserve(tx, { ...slot, bookingId: b.id });
  else await arrive(tx, b, o.actor, board.branch.now);
  await refresh(tx, o.branchId, o.actor, c);
  return b.id;
}

/* ---------- earlier slots ---------- */
export async function joinWaitlist(tx: Tx, bookingId: string) {
  const b = await open(tx, bookingId);
  if (b.status !== 'SCHEDULED' || b.checkedInAt)
    throw new AppError('INVALID_TRANSITION', 'Only a booked appointment can move earlier');
  const waiting = await tx.waitlistEntry.count({
    where: { bookingId: b.id, status: { in: ['WAITING', 'OFFERED'] } },
  });
  if (waiting) return;
  const e = await tx.waitlistEntry.create({
    data: {
      bookingId: b.id,
      branchId: b.branchId,
      latestAt: b.scheduledStart,
      userId: b.customerId,
      guestSessionId: b.guestSessionId,
    },
  });
  await offerTo(tx, e.id);
}
export async function leaveWaitlist(tx: Tx, bookingId: string) {
  const b = await open(tx, bookingId);
  await closeWaitlist(tx, b.id);
}
/** Offers the best earlier time on the appointment's own day, holding it so the acceptance cannot fail. */
async function offerTo(tx: Tx, entryId: string): Promise<void> {
  const e = await tx.waitlistEntry.findUniqueOrThrow({
    where: { id: entryId },
    include: { booking: { include: { policyVersion: true } }, slotOffers: true },
  });
  const b = e.booking!;
  if (b.status !== 'SCHEDULED' || b.checkedInAt || e.slotOffers.length >= MAX_OFFERS) {
    await tx.waitlistEntry.update({ where: { id: e.id }, data: { status: 'CANCELLED' } });
    return;
  }
  const board = await loadBoard(tx, b.branchId, { at: b.scheduledStart!, without: b.id });
  if (closedReason(board, 'FIXED', 0)) return;
  const q = await itemsQuote(tx, b.id);
  const tried = new Set(e.slotOffers.map((o) => o.proposedStart.getTime()));
  // Their current time must stay reserved until they accept, so the new one may not overlap it on the same resource.
  const own = await tx.resourceReservation.findMany({ where: { bookingId: b.id, status: 'CONFIRMED' } });
  const slot = openSlots(board, probeOf(q, resourceOfStaff(board, b.preferredStaffId))).find(
    (s) =>
      s.start < b.scheduledStart!.getTime() &&
      !tried.has(s.start) &&
      !own.some((r) => s.resourceIds.includes(r.resourceId) && s.end > r.startAt.getTime()),
  );
  if (!slot) return;
  const expiresAt = new Date(board.now + OFFER_MINUTES * MINUTE);
  const hold = await tx.bookingHold.create({
    data: {
      ...(b.customerId ? { customerId: b.customerId } : { guestSessionId: b.guestSessionId }),
      branchId: b.branchId,
      policyVersionId: b.policyVersionId,
      mode: 'FIXED',
      quote: q as unknown as Prisma.InputJsonObject,
      totalAmountMinor: b.totalAmountMinor,
      startAt: new Date(slot.start),
      endAt: new Date(slot.end),
      expiresAt,
    },
  });
  await reserve(tx, { ...slot, hold });
  await tx.slotOffer.create({
    data: {
      waitlistEntryId: e.id,
      holdId: hold.id,
      proposedStart: new Date(slot.start),
      proposedEnd: new Date(slot.end),
      expiresAt,
    },
  });
  await tx.waitlistEntry.update({ where: { id: e.id }, data: { status: 'OFFERED' } });
  await emit(tx, {
    aggregateType: 'booking',
    aggregateId: b.id,
    eventType: 'offer.created',
    branchId: b.branchId,
    version: b.version,
    payload: {},
  });
}
/** Goes through everyone waiting, longest first, and offers each the best time still free. */
export async function makeOffers(tx: Tx, branchId: string) {
  await lockAndExpire(tx, branchId);
  const waiting = await tx.waitlistEntry.findMany({
    where: { branchId, status: 'WAITING', bookingId: { not: null } },
    orderBy: { createdAt: 'asc' },
    take: 20,
  });
  for (const e of waiting) await offerTo(tx, e.id);
}
const ownedOffer = async (tx: Tx, offerId: string) => {
  const o = await tx.slotOffer.findUnique({
    where: { id: offerId },
    include: { waitlistEntry: true, hold: { include: { resourceReservations: true } } },
  });
  if (!o?.waitlistEntry.bookingId || !o.hold) throw notFound('Offer');
  return { ...o, hold: o.hold, bookingId: o.waitlistEntry.bookingId };
};
export const offerBooking = async (tx: Db | Tx, offerId: string) =>
  (await ownedOffer(tx as Tx, offerId)).bookingId;
export async function acceptOffer(tx: Tx, o: { offerId: string; actor: Actor }, c: QueueConfig) {
  const b = await open(tx, (await ownedOffer(tx, o.offerId)).bookingId);
  const offer = await ownedOffer(tx, o.offerId);
  if (offer.status === 'ACCEPTED') return;
  if (offer.status !== 'OFFERED' || offer.expiresAt <= (await clock(tx)))
    throw new AppError('EXPIRED', 'This offer has ended. Your original time has not changed.');
  step(b, 'RESCHEDULE', o.actor, new Date());
  const board = await loadBoard(tx, b.branchId, { at: offer.proposedStart });
  await release(tx, b.id);
  await releaseHoldRow(tx, offer.hold.id);
  await moveTo(
    tx,
    b,
    {
      start: offer.proposedStart.getTime(),
      end: offer.proposedEnd.getTime(),
      resourceIds: offer.hold.resourceReservations.map((r) => r.resourceId),
    },
    board,
    o.actor,
  );
  await closeOffer(tx, offer, 'ACCEPTED');
  await tx.waitlistEntry.update({ where: { id: offer.waitlistEntryId }, data: { status: 'FULFILLED' } });
  await refresh(tx, b.branchId, o.actor, c);
}
export async function declineOffer(tx: Tx, offerId: string) {
  const { bookingId } = await ownedOffer(tx, offerId);
  const b = await open(tx, bookingId);
  const offer = await ownedOffer(tx, offerId);
  if (offer.status !== 'OFFERED') return;
  await closeOffer(tx, offer, 'DECLINED');
  // Declining means "I will keep my time": stop asking. They can ask for earlier times again.
  await tx.waitlistEntry.update({ where: { id: offer.waitlistEntryId }, data: { status: 'CANCELLED' } });
  await emit(tx, {
    aggregateType: 'booking',
    aggregateId: b.id,
    eventType: 'offer.closed',
    branchId: b.branchId,
    version: b.version,
    payload: {},
  });
}

/* ---------- periodic work ---------- */
/**
 * Runs on a timer for branches with something open: ends expired holds and offers, closes bookings left over from
 * earlier days, marks absent customers where the policy allows, and refreshes estimates.
 */
export async function sweepBranch(tx: Tx, branchId: string, c: QueueConfig) {
  await lockAndExpire(tx, branchId);
  const left = await tx.$queryRaw<{ id: string }[]>`
    SELECT b.id FROM bookings b JOIN queue_entries q ON q.booking_id = b.id JOIN branches br ON br.id = b.branch_id
    WHERE b.branch_id = ${branchId}::uuid AND b.status IN ('SCHEDULED','WAITING','CALLED')
      AND q.queue_date < (clock_timestamp() AT TIME ZONE br.timezone)::date LIMIT 20`;
  for (const { id } of left) await cancel(tx, { bookingId: id, actor: SYSTEM, reason: 'DAY_ENDED' }, c);
  const absent = await tx.$queryRaw<{ id: string }[]>`
    SELECT b.id FROM bookings b JOIN policy_versions p ON p.id = b.policy_version_id
    WHERE b.branch_id = ${branchId}::uuid AND b.status = 'CALLED' AND b.checked_in_at IS NULL
      AND b.call_seen_at IS NOT NULL AND b.grace_deadline < clock_timestamp()
      AND (p.rules ->> 'automaticNoShow')::boolean LIMIT 20`;
  for (const { id } of absent) await noShow(tx, { bookingId: id, actor: SYSTEM }, c);
  await recalculate(tx, branchId, { changed: false, staleAfterSeconds: c.QUEUE_STALE_AFTER_SECONDS });
  await makeOffers(tx, branchId);
}
/** Estimates only drift slowly, so a shop is planned again at most this often unless something has come due. */
const REFRESH_SECONDS = 25;
/** Branches where time alone has changed something: a deadline has passed, or a shop in use has an old estimate. */
export const branchesToSweep = async (db: Db, c: QueueConfig) =>
  (
    await db.$queryRaw<{ id: string }[]>`
      WITH open AS (
        SELECT b.branch_id, b.status, b.checked_in_at, b.call_seen_at, b.grace_deadline, b.policy_version_id,
          q.queue_date, (now() AT TIME ZONE br.timezone)::date today
        FROM bookings b JOIN queue_entries q ON q.booking_id = b.id JOIN branches br ON br.id = b.branch_id
        WHERE b.status IN ('SCHEDULED','WAITING','CALLED','IN_SERVICE') AND q.queue_date <= (now() AT TIME ZONE br.timezone)::date)
      SELECT h.branch_id id FROM booking_holds h WHERE h.status = 'ACTIVE' AND h.expires_at <= now()
      UNION SELECT w.branch_id FROM slot_offers o JOIN waitlist_entries w ON w.id = o.waitlist_entry_id
        WHERE o.status = 'OFFERED' AND o.expires_at <= now()
      UNION SELECT branch_id FROM open WHERE queue_date < today AND status <> 'IN_SERVICE'
      UNION SELECT o.branch_id FROM open o JOIN policy_versions p ON p.id = o.policy_version_id
        WHERE o.status = 'CALLED' AND o.checked_in_at IS NULL AND o.call_seen_at IS NOT NULL
          AND o.grace_deadline < now() AND (p.rules ->> 'automaticNoShow')::boolean
      UNION SELECT br.id FROM branches br
        LEFT JOIN queue_snapshots s ON s.branch_id = br.id AND s.version = br.queue_version
        WHERE (s.calculated_at IS NULL OR s.calculated_at < now() - make_interval(secs => ${REFRESH_SECONDS}::int))
          AND (br.last_queue_heartbeat > now() - make_interval(secs => ${c.QUEUE_STALE_AFTER_SECONDS * 2}::int)
            OR EXISTS (SELECT 1 FROM open o WHERE o.branch_id = br.id)
            OR EXISTS (SELECT 1 FROM waitlist_entries w WHERE w.branch_id = br.id AND w.status = 'WAITING'))`
  ).map((r) => r.id);
