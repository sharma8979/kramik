import { typicalDuration } from '@kramik/domain';
import {
  ARRIVAL_METRES,
  type CheckInInput,
  type CompleteInput,
  type StartExceptionKey,
} from '@kramik/shared';
import type { Booking } from '@prisma/client';
import { audit } from './audit';
import { keyedDigest, safeEqual, seal, sixDigitCode, unseal } from './crypto';
import type { Tx } from './db';
import { AppError } from './errors';
import { loadBoard } from './queue';
import { finishMoney } from './receipts';
import {
  arrive,
  bump,
  clock,
  MINUTE,
  open,
  openForStaff,
  record,
  refresh,
  release,
  reserve,
  step,
  type Actor,
  type QueueConfig,
} from './steps';

export interface PinConfig {
  PIN_SECRET: string;
}

/* ---------- the code on the shop's screen ---------- */
const WINDOW_MS = 60_000;
/** A code keeps working this long after it left the screen, so nobody has to hurry. */
const PAST_WINDOWS = 2;
const codeOf = (c: PinConfig, branchId: string, window: number) =>
  Buffer.from(keyedDigest(c.PIN_SECRET, 'arrival', branchId, String(window)), 'hex')
    .toString('base64url')
    .slice(0, 16);
/** Changes every minute, so a photo of the screen soon stops working. Nothing is stored. */
export function arrivalCode(c: PinConfig, branchId: string, now: Date) {
  const window = Math.floor(now.getTime() / WINDOW_MS);
  return {
    path: `/check-in/${branchId}?c=${codeOf(c, branchId, window)}`,
    expiresAt: new Date((window + 1) * WINDOW_MS),
  };
}
function arrivalCodeValid(c: PinConfig, branchId: string, now: Date, code: string) {
  const window = Math.floor(now.getTime() / WINDOW_MS);
  return Array.from({ length: PAST_WINDOWS + 1 }, (_, i) => codeOf(c, branchId, window - i)).some((x) =>
    safeEqual(x, code),
  );
}

/** The booking's own working day, by the shop's clock. */
export async function isToday(tx: Tx, bookingId: string) {
  const [r] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT q.queue_date = business_day(clock_timestamp(), br.timezone, br.day_ends_min) ok
    FROM queue_entries q JOIN branches br ON br.id = q.branch_id WHERE q.booking_id = ${bookingId}::uuid`;
  return !!r?.ok;
}
/** Arriving never starts a service and never moves anyone ahead. */
export async function checkIn(
  tx: Tx,
  o: { bookingId: string; actor: Actor; proof: CheckInInput },
  c: QueueConfig & PinConfig,
) {
  const b = await open(tx, o.bookingId);
  const now = await clock(tx);
  step(b, 'CHECK_IN', o.actor, now);
  if (b.checkedInAt) return;
  if (!(await isToday(tx, b.id))) throw new AppError('CONFLICT', 'This booking is for another day');
  if ('code' in o.proof) {
    if (!arrivalCodeValid(c, b.branchId, now, o.proof.code))
      throw new AppError('EXPIRED', 'This code has changed. Please scan the one on the screen now.');
  } else {
    const { lat, lng, accuracy } = o.proof;
    const [{ far }] = (await tx.$queryRaw`
      SELECT ST_Distance(location, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography) far
      FROM branches WHERE id = ${b.branchId}::uuid`) as [{ far: number }];
    // Indoors a phone is often 50 to 100 metres out. Anything vaguer proves nothing.
    if (accuracy > ARRIVAL_METRES || far - Math.min(accuracy, 100) > ARRIVAL_METRES)
      throw new AppError(
        'CONFLICT',
        'You do not seem to be at the shop yet. Scan the code there or tell the staff.',
      );
  }
  await arrive(tx, b, o.actor, now, 'code' in o.proof ? 'QR' : 'SECURE_PAGE');
  await refresh(tx, b.branchId, o.actor, c);
}

/* ---------- PIN ---------- */
type Opened = Awaited<ReturnType<typeof open>>;
const digestOf = (c: PinConfig, bookingId: string, generation: number, pin: string) =>
  keyedDigest(c.PIN_SECRET, 'service-pin', bookingId, String(generation), pin);
const live = (tx: Tx, bookingId: string) =>
  tx.servicePin.findFirst({ where: { bookingId, usedAt: null, revokedAt: null } });

/** Whether this booking's customer may see a PIN now: their turn and they are here, or their job is ready. */
export async function pinAvailable(tx: Tx, b: Pick<Booking, 'id' | 'mode' | 'status' | 'checkedInAt'>) {
  if (b.mode !== 'DROP_OFF') return b.status === 'CALLED' && !!b.checkedInAt;
  const job = await tx.jobStatusEvent.findFirst({
    where: { bookingId: b.id },
    orderBy: [{ createdAt: 'desc' }],
  });
  return b.status === 'IN_SERVICE' && job?.stage === 'READY';
}
async function issue(tx: Tx, b: Opened, now: Date, c: PinConfig, actor: Actor) {
  const last = await tx.servicePin.findFirst({
    where: { bookingId: b.id },
    orderBy: { generation: 'desc' },
  });
  if (last && !last.usedAt && !last.revokedAt)
    await tx.servicePin.update({ where: { id: last.id }, data: { revokedAt: now } });
  const generation = (last?.generation ?? 0) + 1;
  // Never the same digits twice in a row, so an old PIN someone saw is certainly dead.
  let pin = sixDigitCode();
  while (last && unseal(c.PIN_SECRET, last.pinCiphertext, `${b.id}:${last.generation}`) === pin)
    pin = sixDigitCode();
  const row = await tx.servicePin.create({
    data: {
      bookingId: b.id,
      generation,
      pinDigest: digestOf(c, b.id, generation, pin),
      pinCiphertext: seal(c.PIN_SECRET, pin, `${b.id}:${generation}`),
      maxAttempts: b.rules.pin.maxAttempts,
      // A new PIN does not wipe out wrong tries, or asking for one would be a way around the limit.
      attempts: Math.min(last?.usedAt ? 0 : (last?.attempts ?? 0), b.rules.pin.maxAttempts),
      cooldownUntil: last?.usedAt ? null : last?.cooldownUntil,
      expiresAt: new Date(now.getTime() + b.rules.pin.ttlMinutes * MINUTE),
    },
  });
  await tx.serviceEvent.create({
    data: {
      bookingId: b.id,
      type: 'PIN_ISSUED',
      actorId: actor.userId,
      metadata: { by: actor.kind, generation },
    },
  });
  return row;
}
/** The current PIN, for the booking's own customer only. A new one is made when none is valid or on request. */
export async function customerPin(
  tx: Tx,
  o: { bookingId: string; actor: Actor; renew?: boolean },
  c: PinConfig,
) {
  const b = await open(tx, o.bookingId);
  if (!b.rules.pin.required && b.mode !== 'DROP_OFF')
    throw new AppError('CONFLICT', 'This shop does not ask for a PIN');
  if (!(await pinAvailable(tx, b)))
    throw new AppError('INVALID_TRANSITION', 'Your PIN appears when it is your turn and you have arrived');
  const now = await clock(tx);
  let row = await live(tx, b.id);
  if (!row || row.expiresAt <= now || o.renew) row = await issue(tx, b, now, c, o.actor);
  const lockedUntil = row.cooldownUntil && row.cooldownUntil > now ? row.cooldownUntil : null;
  return {
    pin: lockedUntil ? null : unseal(c.PIN_SECRET, row.pinCiphertext, `${b.id}:${row.generation}`),
    expiresAt: row.expiresAt.toISOString(),
    lockedUntil: lockedUntil?.toISOString() ?? null,
    now: now.toISOString(),
  };
}
/** The outcome of checking a PIN. A failure is returned, not thrown, so the wrong try is saved. */
export type Checked = { ok: true } | { ok: false; error: AppError };
const wrong = (message: string) => ({ ok: false as const, error: new AppError('PIN_INVALID', message) });

export async function usePin(tx: Tx, b: Opened, pin: string, actor: Actor, c: PinConfig): Promise<Checked> {
  const now = await clock(tx);
  const row = await live(tx, b.id);
  const locked = (until: Date) => ({
    ok: false as const,
    error: new AppError(
      'PIN_LOCKED',
      'Too many wrong tries. Wait, or ask for help from the person in charge.',
      {
        retryAfterSeconds: Math.ceil((until.getTime() - now.getTime()) / 1000),
      },
    ),
  });
  if (row?.cooldownUntil && row.cooldownUntil > now) return locked(row.cooldownUntil);
  if (!row) return wrong('Ask the customer to open their booking page. The PIN is shown there.');
  if (row.expiresAt <= now)
    return wrong('This PIN has expired. Ask the customer for the new one on their page.');
  if (safeEqual(row.pinDigest, digestOf(c, b.id, row.generation, pin))) {
    await tx.servicePin.update({ where: { id: row.id }, data: { usedAt: now } });
    return { ok: true };
  }
  // After a pause the count starts again.
  const attempts = (row.cooldownUntil ? 0 : row.attempts) + 1;
  const max = attempts >= row.maxAttempts;
  const until = new Date(now.getTime() + b.rules.pin.cooldownMinutes * MINUTE);
  await tx.servicePin.update({
    where: { id: row.id },
    data: { attempts, cooldownUntil: max ? until : null },
  });
  await record(tx, b, 'PIN_FAILED', actor, { metadata: { attempt: attempts, locked: max } });
  return max ? locked(until) : wrong('This PIN is not right. Check the digits with the customer.');
}

/* ---------- start ---------- */
/** Marks the person or bay as busy from now, for as long as fits before the next promise. */
async function execute(tx: Tx, bookingId: string, now: Date, durationMs: number) {
  const mine = await tx.resourceReservation.findMany({ where: { bookingId, status: 'CONFIRMED' } });
  for (const r of mine) {
    const next = await tx.resourceReservation.findFirst({
      where: {
        resourceId: r.resourceId,
        id: { not: r.id },
        status: { in: ['HELD', 'CONFIRMED', 'EXECUTING'] },
        endAt: { gt: now },
      },
      orderBy: { startAt: 'asc' },
    });
    const end = Math.min(now.getTime() + durationMs, next?.startAt.getTime() ?? Infinity);
    await tx.resourceReservation.update({
      where: { id: r.id },
      data: {
        status: 'EXECUTING',
        // When the next promise has already begun, the old range stays; the live plan counts the overrun.
        ...(end > now.getTime() ? { startAt: now, endAt: new Date(end) } : {}),
      },
    });
  }
}
/** Only the person this customer was called to, unless they may run the whole queue. */
export type Reach = { all: true } | { resourceIds: string[] };
async function mayServe(tx: Tx, bookingId: string, reach: Reach) {
  if ('all' in reach) return;
  const mine = await tx.resourceReservation.count({
    where: {
      bookingId,
      resourceId: { in: reach.resourceIds },
      status: { in: ['CONFIRMED', 'EXECUTING'] },
    },
  });
  if (!mine) throw new AppError('FORBIDDEN', 'This customer is with someone else');
}
async function begin(
  tx: Tx,
  b: Opened,
  now: Date,
  actor: Actor,
  how: { method: 'PIN' | 'NOT_REQUIRED' } | { method: 'EXCEPTION'; reason: StartExceptionKey; note: string },
  c: QueueConfig,
) {
  const board = await loadBoard(tx, b.branchId);
  const me = board.bookings.find((x) => x.row.id === b.id);
  await execute(tx, b.id, now, me?.request.durationMs ?? 30 * MINUTE);
  const done = await bump(tx, b.id, {
    status: 'IN_SERVICE',
    startedAt: now,
    startMethod: how.method,
    startException: how.method === 'EXCEPTION' ? how.reason : null,
  });
  if (how.method === 'EXCEPTION') {
    await tx.servicePin.updateMany({
      where: { bookingId: b.id, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    await record(tx, done, 'START_EXCEPTION', actor, {
      reason: how.note,
      metadata: { method: how.method, reason: how.reason },
      payload: { exception: how.reason },
    });
  } else await record(tx, done, 'STARTED', actor, { metadata: { method: how.method } });
  await refresh(tx, b.branchId, actor, c);
}

export async function startService(
  tx: Tx,
  o: { bookingId: string; pin: string | null; actor: Actor; reach: Reach },
  c: QueueConfig & PinConfig,
): Promise<Checked> {
  const b = await openForStaff(tx, o.bookingId);
  await mayServe(tx, b.id, o.reach);
  if (b.status === 'IN_SERVICE') {
    // The same answer for a repeated tap, and a clear one for anything else.
    const used = await tx.servicePin.findFirst({ where: { bookingId: b.id, usedAt: { not: null } } });
    if (
      b.startMethod === 'NOT_REQUIRED' ||
      (used && o.pin && safeEqual(used.pinDigest, digestOf(c, b.id, used.generation, o.pin)))
    )
      return { ok: true };
  }
  const now = await clock(tx);
  step(b, 'START', o.actor, now, { verification: 'PIN' });
  if (b.rules.pin.required) {
    if (!o.pin)
      return {
        ok: false,
        error: new AppError('VALIDATION_FAILED', 'Enter the customer’s PIN', {
          fieldErrors: { pin: ['Enter the 6-digit PIN'] },
        }),
      };
    const checked = await usePin(tx, b, o.pin, o.actor, c);
    if (!checked.ok) return checked;
  }
  await begin(tx, b, now, o.actor, { method: b.rules.pin.required ? 'PIN' : 'NOT_REQUIRED' }, c);
  return { ok: true };
}

export interface Rights {
  /** service.start_exception */
  except: boolean;
  /** clinical.override */
  clinical: boolean;
}
/** Which reasons this person may give. A walk-in without a linked phone has no PIN, so any verifier may start them. */
export function mayExcept(
  b: Pick<Booking, 'customerId' | 'guestSessionId'>,
  r: Rights,
  reason: StartExceptionKey,
) {
  if (reason === 'CLINICAL') return r.clinical;
  if (reason === 'NO_PHONE' && !b.customerId && !b.guestSessionId) return true;
  return r.except;
}
/** Begins without a PIN, never pretending there was one. The customer is told. */
export async function startByException(
  tx: Tx,
  o: {
    bookingId: string;
    reason: StartExceptionKey;
    note: string;
    actor: Actor;
    reach: Reach;
    rights: Rights;
  },
  c: QueueConfig,
) {
  let b = await openForStaff(tx, o.bookingId);
  if (!mayExcept(b, o.rights, o.reason))
    throw new AppError('FORBIDDEN', 'Your role cannot start a service without the PIN for this reason');
  if (b.status === 'IN_SERVICE' && b.startException === o.reason) return;
  // Care comes first: someone authorised can begin before the turn was called, with whoever is free.
  if (o.reason === 'CLINICAL' && (b.status === 'WAITING' || b.status === 'SCHEDULED')) {
    await seatNow(tx, b, o.actor);
    b = await open(tx, b.id);
  } else await mayServe(tx, b.id, o.reach);
  const now = await clock(tx);
  step(b, 'START', o.actor, now, { verification: 'EXCEPTION' });
  await begin(tx, b, now, o.actor, { method: 'EXCEPTION', reason: o.reason, note: o.note }, c);
}
/** Arrival and call in one step, on any suitable person who is not in the middle of serving someone. */
async function seatNow(tx: Tx, b: Opened, actor: Actor) {
  const board = await loadBoard(tx, b.branchId);
  const me = board.bookings.find((x) => x.row.id === b.id);
  if (!me) throw new AppError('CONFLICT', 'This booking is for another day');
  await release(tx, b.id);
  const taken = new Set<string>();
  const ids: string[] = [];
  for (const type of me.request.requiredTypes) {
    const r = board.resources.find(
      (x) =>
        x.type === type &&
        x.accepting &&
        !taken.has(x.id) &&
        (!x.serviceIds || me.request.serviceIds.every((s) => x.serviceIds!.includes(s))) &&
        !x.busy.some((y) => y.bookingId && y.bookingId !== b.id) &&
        !x.promised.some((p) => p.bookingId !== b.id && p.start <= board.now && p.end > board.now),
    );
    if (!r)
      throw new AppError(
        'CONFLICT',
        'Nobody suitable is free right now. Finish a service or move the appointment that is due.',
      );
    taken.add(r.id);
    ids.push(r.id);
  }
  const promise = Math.min(
    ...board.resources
      .filter((r) => taken.has(r.id))
      .flatMap((r) => r.promised)
      .filter((p) => p.bookingId !== b.id && p.end > board.now)
      .map((p) => p.start),
  );
  await reserve(tx, {
    resourceIds: ids,
    start: board.now,
    end: Math.min(board.now + me.request.durationMs, promise),
    bookingId: b.id,
  });
  if (!b.checkedInAt) await arrive(tx, b, actor, board.branch.now);
  await bump(tx, b.id, {
    status: 'CALLED',
    calledAt: board.branch.now,
    graceDeadline: new Date(board.now + b.rules.graceMinutes * MINUTE),
  });
}

/** A private decision by clinical staff, with their reason. The software never suggests or scores anyone. */
export async function prioritise(
  tx: Tx,
  o: { bookingId: string; reason: string; actor: Actor },
  c: QueueConfig,
) {
  const b = await openForStaff(tx, o.bookingId);
  if (b.status !== 'WAITING' && b.status !== 'SCHEDULED')
    throw new AppError(
      'INVALID_TRANSITION',
      'This booking has already moved on. Refresh to see its latest state.',
    );
  if (!(await isToday(tx, b.id))) throw new AppError('CONFLICT', 'This booking is for another day');
  if (b.status === 'SCHEDULED' && !b.checkedInAt)
    throw new AppError('CONFLICT', 'Mark this person as arrived first');
  const [{ first }] = (await tx.$queryRaw`
    SELECT COALESCE(min(q.order_key), 0) first FROM queue_entries q JOIN bookings k ON k.id = q.booking_id
    WHERE q.branch_id = ${b.branchId}::uuid AND k.status IN ('SCHEDULED','WAITING')
      AND q.queue_date = (SELECT queue_date FROM queue_entries WHERE booking_id = ${b.id}::uuid)`) as [
    { first: bigint },
  ];
  await tx.queueEntry.update({
    where: { bookingId: b.id },
    data: { priority: true, notBefore: null, orderKey: BigInt(first) - 1n },
  });
  // The reason is for the shop's own record and never leaves it.
  await record(tx, await bump(tx, b.id, {}), 'PRIORITY_CHANGED', o.actor, { reason: o.reason });
  await refresh(tx, b.branchId, o.actor, c);
}

/* ---------- finish ---------- */
/** Checks the amount against what was agreed. A higher one needs the customer's clear yes. */
export function finalAmount(
  agreed: { totalMinor: number; maxTotalMinor: number | null; estimate: boolean },
  entered: number | null,
  o: { customerAgreed: boolean; note: string | null },
) {
  if (entered === null) {
    if (agreed.estimate)
      throw new AppError('VALIDATION_FAILED', 'Enter the final price', {
        fieldErrors: { finalAmountMinor: ['Enter the final price'] },
      });
    return agreed.totalMinor;
  }
  const max = agreed.estimate ? agreed.maxTotalMinor : agreed.totalMinor;
  if (max !== null && entered > max && !(o.customerAgreed && (o.note?.length ?? 0) >= 3))
    throw new AppError('VALIDATION_FAILED', 'This is more than was agreed', {
      fieldErrors: { finalAmountMinor: ['Confirm that the customer agreed, and say why in the note'] },
    });
  return entered;
}
export async function completeService(
  tx: Tx,
  o: { bookingId: string; actor: Actor; reach: Reach; input: CompleteInput },
  c: QueueConfig,
) {
  const b = await openForStaff(tx, o.bookingId);
  await mayServe(tx, b.id, o.reach);
  if (b.status === 'COMPLETED') return;
  const now = await clock(tx);
  step(b, 'COMPLETE', o.actor, now);
  const items = await tx.bookingItem.findMany({
    where: { bookingId: b.id },
    include: { serviceVersion: true },
  });
  const modes = items.map((i) => i.serviceVersion);
  const { outcome, note, finalAmountMinor, customerAgreed } = o.input;
  const estimate = modes.some((v) => v.pricingMode !== 'FIXED');
  // A service that was stopped may cost anything up to the agreed price, so its price must be entered.
  const amount = finalAmount(
    {
      totalMinor: b.totalAmountMinor,
      maxTotalMinor: modes.some((v) => v.pricingMode === 'QUOTE')
        ? null
        : items.reduce((n, i) => n + (i.serviceVersion.maxPriceMinor ?? i.acceptedPriceMinor), 0),
      estimate: estimate || outcome === 'STOPPED_EARLY',
    },
    finalAmountMinor,
    { customerAgreed, note },
  );
  await tx.$executeRaw`
    UPDATE resource_reservations SET status = 'COMPLETED', updated_at = now(),
      end_at = GREATEST(${now}::timestamptz, start_at + interval '1 second')
    WHERE booking_id = ${b.id}::uuid AND status = 'EXECUTING'`;
  const done = await bump(tx, b.id, {
    status: 'COMPLETED',
    completedAt: now,
    outcome,
    finalAmountMinor: amount,
  });
  await tx.queueEntry.update({ where: { bookingId: b.id }, data: { eligibility: 'DONE', position: null } });
  await record(tx, done, 'COMPLETED', o.actor, {
    reason: note ?? undefined,
    metadata: { outcome, agreedMinor: b.totalAmountMinor, finalMinor: amount, customerAgreed },
  });
  await finishMoney(tx, b.id, 'LOWER_PRICE', o.actor);
  if (outcome === 'DONE' && items.length === 1 && b.startMethod !== 'EXCEPTION')
    await learn(tx, items[0]!.serviceVersion.serviceId, items[0]!.serviceVersion.durationMin);
  await refresh(tx, b.branchId, o.actor, c);
}
/** Only clean visits for one service teach anything: started normally and finished, not stopped. */
async function learn(tx: Tx, serviceId: string, published: number) {
  const rows = await tx.$queryRaw<{ minutes: number }[]>`
    SELECT EXTRACT(EPOCH FROM b.completed_at - b.started_at)::float8 / 60 minutes
    FROM bookings b JOIN booking_items i ON i.booking_id = b.id JOIN service_versions v ON v.id = i.service_version_id
    WHERE v.service_id = ${serviceId}::uuid AND b.status = 'COMPLETED' AND b.outcome = 'DONE'
      AND b.start_method IN ('PIN','NOT_REQUIRED') AND b.completed_at > now() - interval '60 days'
      AND NOT EXISTS (SELECT 1 FROM booking_items o WHERE o.booking_id = b.id AND o.id <> i.id)
    ORDER BY b.completed_at DESC LIMIT 60`;
  const t = typicalDuration(
    rows.map((r) => r.minutes),
    published,
  );
  if (!t) return;
  const data = {
    samples: t.samples,
    typicalMin: t.typical,
    lowMin: t.low,
    highMin: t.high,
    updatedAt: new Date(),
  };
  await tx.serviceDuration.upsert({ where: { serviceId }, create: { serviceId, ...data }, update: data });
}

/* ---------- lobby display ---------- */
export async function setDisplay(
  tx: Tx,
  o: { branchId: string; businessId: string; tokenDigest: string | null; actor: Actor },
) {
  await tx.branch.update({
    where: { id: o.branchId },
    data: { displayEnabled: !!o.tokenDigest, displayTokenDigest: o.tokenDigest },
  });
  await audit(tx, {
    actorId: o.actor.userId,
    action: o.tokenDigest ? 'display.link_created' : 'display.turned_off',
    targetType: 'branch',
    targetId: o.branchId,
    businessId: o.businessId,
    branchId: o.branchId,
    traceId: o.actor.traceId,
  });
}
