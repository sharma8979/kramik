import {
  confidence,
  freeSlots,
  intersect,
  occupancy,
  planQueue,
  subtract,
  type Assignment,
  type Busy,
  type Interval,
  type PlannerRequest,
  type PlannerResource,
} from '@kramik/domain';
import type { ClosedReason, EtaView, PolicyRules, QuoteView, WaitView } from '@kramik/shared';
import type { BranchAvailability, Prisma, ResourceType } from '@prisma/client';
import type { Db, Tx } from './db';
import { notFound } from './errors';
import { emit } from './outbox';

const MINUTE = 60_000;
export const SLOT_STEP_MS = 15 * MINUTE;
/** An appointment online must be at least this far ahead. */
export const LEAD_MS = 15 * MINUTE;
export const HORIZON_DAYS = 30;
/** An appointment may be called this early if someone is free and nobody else is delayed. */
const EARLY_CALL_MS = 5 * MINUTE;

export interface BranchState {
  id: string;
  businessId: string;
  businessName: string;
  name: string;
  isDemo: boolean;
  timezone: string;
  queueVersion: number;
  heartbeat: Date | null;
  admissionsPaused: boolean;
  availability: BranchAvailability;
  listed: boolean;
  categoryStatus: string;
  modes: string[];
  policyId: string;
  rules: PolicyRules;
  /** Database clock. Everything is decided against this one clock. */
  now: Date;
  today: string;
  date: string;
  lastDate: string;
  /** Minutes after midnight when the working day ends. More than 0 only for a shop that closes after midnight. */
  dayEndsMin: number;
  dayStart: Date;
  dayEnd: Date;
}
type Loaded = Prisma.BookingGetPayload<{ include: typeof INCLUDE }>;
const INCLUDE = {
  bookingItems: { include: { serviceVersion: { include: { service: { include: { duration: true } } } } } },
  resourceReservations: { where: { status: { in: ['CONFIRMED', 'EXECUTING'] } } },
  queueEntry: true,
  policyVersion: { select: { rules: true } },
  customer: { select: { name: true, phone: true } },
  guestSession: { select: { verifiedPhone: true } },
  attendee: { select: { name: true } },
} satisfies Prisma.BookingInclude;
export interface BoardResource extends PlannerResource {
  staffId: string | null;
  name: string;
  type: ResourceType;
  busy: (Busy & { bookingId?: string })[];
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  /** Times promised to someone, whatever is happening right now. */
  promised: (Interval & { bookingId: string | null; held: boolean })[];
  /** Time off inside this day. */
  timeOff: Interval[];
}
export interface BoardBooking {
  row: Loaded;
  request: PlannerRequest;
}
export interface Board {
  branch: BranchState;
  now: number;
  isToday: boolean;
  open: Interval[];
  resources: BoardResource[];
  bookings: BoardBooking[];
}

/**
 * Every change to a branch's queue, bookings, shifts or settings takes this lock first, so all of them happen one
 * after another. The exclusion constraint on reservations is the second line of defence.
 */
export async function lockBranch(tx: Tx, branchId: string) {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM branches WHERE id = ${branchId}::uuid FOR NO KEY UPDATE`;
  if (!rows.length) throw notFound('Branch');
}

async function branchState(db: Db | Tx, branchId: string, at?: Date | string): Promise<BranchState> {
  const date = typeof at === 'string' ? at : null;
  const instant = at instanceof Date ? at : null;
  const [row] = await db.$queryRaw<BranchState[]>`
    WITH b AS (
      SELECT br.*, clock_timestamp() clock,
        COALESCE(${date}::date, business_day(COALESCE(${instant}::timestamptz, clock_timestamp()), br.timezone, br.day_ends_min)) AS local_day,
        business_day(clock_timestamp(), br.timezone, br.day_ends_min) AS today
      FROM branches br WHERE br.id = ${branchId}::uuid)
    SELECT b.id, b.business_id "businessId", biz.name "businessName", b.name, biz.is_demo "isDemo", b.timezone,
      b.queue_version "queueVersion", b.last_queue_heartbeat heartbeat, b.admissions_paused "admissionsPaused",
      b.availability::text availability, (b.active AND biz.verification_status = 'VERIFIED') listed,
      c.status::text "categoryStatus", branch_modes(b.id) modes, p.id "policyId", p.rules, b.clock now,
      b.today::text today, b.local_day::text date, b.day_ends_min "dayEndsMin",
      (b.today + ${HORIZON_DAYS}::int)::text "lastDate",
      day_start(b.local_day, b.timezone, b.day_ends_min) "dayStart", day_start(b.local_day + 1, b.timezone, b.day_ends_min) "dayEnd"
    FROM b JOIN businesses biz ON biz.id = b.business_id JOIN categories c ON c.id = biz.category_id
    JOIN policy_versions p ON p.id = effective_policy_id(b.id)`;
  if (!row) throw notFound('Branch');
  return row;
}

const span = (r: { startAt: Date; endAt: Date }): Interval => ({
  start: r.startAt.getTime(),
  end: r.endAt.getTime(),
});
/** Estimates use what recent visits really took, once there are enough of them. Prices and promises never change. */
const add = (
  items: {
    serviceVersion: {
      durationMin: number;
      durationLowMin: number;
      durationHighMin: number;
      service: { duration: { typicalMin: number; lowMin: number; highMin: number } | null };
    };
  }[],
) => {
  const sum = (
    published: 'durationMin' | 'durationLowMin' | 'durationHighMin',
    real: 'typicalMin' | 'lowMin' | 'highMin',
  ) =>
    items.reduce((n, { serviceVersion: v }) => n + (v.service.duration?.[real] ?? v[published]), 0) * MINUTE;
  return {
    durationMs: sum('durationMin', 'typicalMin'),
    durationLowMs: sum('durationLowMin', 'lowMin'),
    durationHighMs: sum('durationHighMin', 'highMin'),
  };
};

/** Everything the planner needs for one branch and one working day, read once. `at` is a day or an instant. */
export async function loadBoard(
  db: Db | Tx,
  branchId: string,
  o: { at?: Date | string; without?: string } = {},
): Promise<Board> {
  const branch = await branchState(db, branchId, o.at);
  const now = branch.now.getTime();
  const day = { startAt: { lt: branch.dayEnd }, endAt: { gt: branch.dayStart } };
  const windows = await db.$queryRaw<{ startAt: Date; endAt: Date }[]>`
    SELECT start_at "startAt", end_at "endAt" FROM branch_windows(${branchId}::uuid, ${branch.date}::date, ${branch.date}::date)`;
  const closures = await db.availabilityException.findMany({ where: { branchId, resourceId: null, ...day } });
  const resources = await db.resource.findMany({
    where: { branchId, status: { not: 'ARCHIVED' } },
    include: {
      staff: { select: { displayName: true } },
      resourceServices: true,
      shifts: { where: day },
      availabilityExceptions: { where: day },
      resourceReservations: { where: { ...day, status: { in: ['HELD', 'CONFIRMED', 'EXECUTING'] } } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const rows = await db.booking.findMany({
    where: {
      branchId,
      id: { not: o.without },
      // Dropped-off work takes no turn and no time slot; see jobs.ts.
      mode: { not: 'DROP_OFF' },
      status: { in: ['SCHEDULED', 'WAITING', 'CALLED', 'IN_SERVICE'] },
      queueEntry: { queueDate: new Date(branch.date) },
    },
    include: INCLUDE,
  });
  const isToday = branch.date === branch.today;
  const shut = isToday && branch.availability === 'TEMPORARILY_CLOSED';
  const open = shut ? [] : subtract(windows.map(span), closures.map(span));
  const resourceOf = new Map(resources.map((r) => [r.staffId, r.id]));

  const bookings = rows.map((row): BoardBooking => {
    const required = [...new Set(row.bookingItems.flatMap((i) => i.serviceVersion.requiredResourceTypes))];
    return {
      row,
      request: {
        id: row.id,
        orderKey: Number(row.queueEntry!.orderKey),
        serviceIds: row.bookingItems.map((i) => i.serviceVersion.serviceId),
        ...add(row.bookingItems),
        requiredTypes: required,
        preferredResourceId: row.preferredStaffId && (resourceOf.get(row.preferredStaffId) ?? 'gone'),
        ...(row.status === 'SCHEDULED'
          ? {
              pinned: row.resourceReservations.map((r) => r.resourceId),
              notBefore: row.scheduledStart!.getTime(),
            }
          : { notBefore: row.queueEntry!.notBefore?.getTime() }),
      },
    };
  });
  const occupied = (resourceId: string): BoardResource['busy'] =>
    bookings.flatMap(({ row, request }) =>
      (row.status === 'CALLED' || row.status === 'IN_SERVICE') &&
      row.resourceReservations.some((r) => r.resourceId === resourceId)
        ? {
            bookingId: row.id,
            ...occupancy({
              now,
              startedAt: row.startedAt?.getTime() ?? null,
              graceDeadline: row.checkedInAt ? null : (row.graceDeadline?.getTime() ?? null),
              durationMs: request.durationMs,
              durationLowMs: request.durationLowMs,
              durationHighMs: request.durationHighMs,
            }),
          }
        : [],
    );
  return {
    branch,
    now,
    isToday,
    open,
    bookings,
    resources: resources.map((r) => {
      const active = r.resourceReservations.filter(
        (x) => x.status !== 'HELD' || x.expiresAt!.getTime() > now,
      );
      const timeOff = r.availabilityExceptions.map(span);
      return {
        id: r.id,
        staffId: r.staffId,
        name: r.staff?.displayName ?? r.name,
        type: r.type,
        status: r.status,
        accepting: r.status === 'ACTIVE',
        serviceIds: r.resourceServices.map((s) => s.serviceId),
        windows: subtract(intersect(r.shifts.map(span), open), timeOff),
        busy: [...active.filter((x) => x.status === 'HELD').map(span), ...occupied(r.id)],
        promised: active
          .filter((x) => x.bookingId === null || x.bookingId !== o.without)
          .map((x) => ({ ...span(x), bookingId: x.bookingId, held: x.status === 'HELD' })),
        timeOff,
      };
    }),
  };
}

export const planBoard = (
  b: Board,
  o: { probes?: PlannerRequest[]; without?: string } = {},
): Map<string, Assignment> =>
  new Map(
    planQueue({
      now: b.now,
      bufferMs: b.branch.rules.bufferMinutes * MINUTE,
      resources: b.resources,
      requests: b.bookings
        .filter((x) => (x.row.status === 'SCHEDULED' || x.row.status === 'WAITING') && x.row.id !== o.without)
        .map((x) => x.request),
      probes: o.probes,
    }).map((a) => [a.id, a]),
  );

export const probeOf = (q: QuoteView, preferredResourceId: string | null, id = 'probe'): PlannerRequest => ({
  id,
  orderKey: Number.MAX_SAFE_INTEGER,
  serviceIds: q.items.map((i) => i.serviceId),
  durationMs: q.durationMin * MINUTE,
  durationLowMs: q.durationLowMin * MINUTE,
  durationHighMs: q.durationHighMin * MINUTE,
  requiredTypes: q.requiredTypes,
  preferredResourceId,
});
export const resourceOfStaff = (b: Board, staffId: string | null) =>
  staffId && (b.resources.find((r) => r.staffId === staffId)?.id ?? 'gone');

/**
 * Times that can be reserved. Promised times, people being served, holds and the projected live queue all count as
 * taken, so an appointment never pushes back someone who is already waiting.
 */
export function openSlots(b: Board, request: PlannerRequest, exact?: number) {
  const plan = [...planBoard(b).values()];
  const resources = b.resources.map((r) => ({
    ...r,
    busy: [
      ...r.busy,
      ...r.promised,
      ...plan.flatMap((a) =>
        a.feasible && a.resourceIds.includes(r.id) ? [{ start: a.start, end: a.end }] : [],
      ),
    ],
  }));
  return freeSlots({
    resources,
    request: { ...request, pinned: undefined, notBefore: undefined },
    bufferMs: b.branch.rules.bufferMinutes * MINUTE,
    from: exact ?? Math.max(b.now + LEAD_MS, b.branch.dayStart.getTime()),
    to: exact === undefined ? b.branch.dayEnd.getTime() : exact + 1,
    stepMs: exact === undefined ? SLOT_STEP_MS : 1,
  });
}

/** Bookings whose turn it is, with the resources free for them right now. */
export function callable(b: Board, plan = planBoard(b)): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!b.isToday) return out;
  for (const { row, request } of b.bookings) {
    const a = plan.get(row.id);
    if (a?.feasible && a.start <= b.now) out.set(row.id, a.resourceIds);
    else if (row.status === 'SCHEDULED' && (row.checkedInAt || request.notBefore! - b.now <= EARLY_CALL_MS)) {
      const urgent = row.queueEntry!.priority && !!row.checkedInAt;
      const early = planBoard({
        ...b,
        bookings: b.bookings.map((x) =>
          x.row.id === row.id ? { ...x, request: { ...request, notBefore: b.now } } : x,
        ),
      });
      const mine = early.get(row.id);
      const nobodyDelayed = [...early].every(([id, after]) => {
        const before = plan.get(id);
        return id === row.id || !before?.feasible || (after.feasible && after.start <= before.start);
      });
      if (mine?.feasible && mine.start <= b.now && (urgent || nobodyDelayed))
        out.set(row.id, mine.resourceIds);
    }
  }
  return out;
}

export const boardConfidence = (
  b: Pick<BranchState, 'now' | 'heartbeat' | 'availability'>,
  staleAfterSeconds: number,
) =>
  confidence({
    now: b.now.getTime(),
    heartbeat: b.heartbeat?.getTime() ?? null,
    staleAfterMs: staleAfterSeconds * 1000,
    disrupted: b.availability !== 'OPEN',
  });

/** Why this shop takes no bookings at all, or none of this kind, right now. */
export function closedReason(
  b: Board,
  mode: 'LIVE_QUEUE' | 'FIXED' | 'DROP_OFF',
  staleAfterSeconds: number,
): ClosedReason | null {
  const s = b.branch;
  if (!s.listed) return 'NOT_LISTED';
  if (s.categoryStatus !== 'ENABLED') return 'CATEGORY_CLOSED';
  if (!s.modes.includes(mode)) return 'MODE_NOT_OFFERED';
  if (s.admissionsPaused) return 'PAUSED';
  if (mode === 'DROP_OFF') return null;
  if (b.isToday && s.availability === 'FULLY_BOOKED') return 'FULL';
  if (mode === 'FIXED') return b.open.length ? null : 'CLOSED';
  if (!b.open.some((w) => w.start <= b.now && w.end > b.now)) return 'CLOSED';
  return boardConfidence(s, staleAfterSeconds) === 'STALE' ? 'NOT_OPERATING' : null;
}

export const DROP_OFF_DAYS = 14;
/** Someone needs at least this long before closing to hand something over. */
const LAST_DROP_OFF_MS = 30 * MINUTE;
export interface DropOffDay {
  date: string;
  from: Date;
  to: Date;
  /** Places left for customers booking online. */
  left: number;
}
/** Opening times and free places for dropped-off work on the coming days, or on one day. */
export async function dropOffDays(
  db: Db | Tx,
  b: Pick<BranchState, 'id' | 'now' | 'today'>,
  day?: string,
): Promise<DropOffDay[]> {
  const from = day ?? b.today;
  const latest = new Date(b.now.getTime() + LAST_DROP_OFF_MS);
  return db.$queryRaw<DropOffDay[]>`
    SELECT d.day::text date, GREATEST(d.opens, ${b.now}::timestamptz) "from", d.closes "to",
      GREATEST(0, d.places - (
        SELECT count(*) FROM bookings k JOIN queue_entries q ON q.booking_id = k.id
        WHERE k.branch_id = d.id AND k.mode = 'DROP_OFF' AND k.status IN ('SCHEDULED','IN_SERVICE','COMPLETED')
          AND q.queue_date = d.day))::int AS left
    FROM (
      SELECT br.id, br.drop_off_per_day places, (w.start_at AT TIME ZONE br.timezone)::date AS day,
        min(w.start_at) opens, max(w.end_at) closes
      FROM branches br, branch_windows(br.id, ${from}::date,
        LEAST(${from}::date + ${day ? 0 : DROP_OFF_DAYS - 1}::int, ${b.today}::date + ${DROP_OFF_DAYS - 1}::int)) w
      WHERE br.id = ${b.id}::uuid GROUP BY br.id, 3) d
    WHERE d.closes > ${latest}::timestamptz ORDER BY d.day`;
}

const iso = (ms: number) => new Date(ms).toISOString();
/** An estimate people may see, or null when it would be made up. Times already past are shown as "now". */
export function etaOf(
  a: { start: number; low: number; high: number; ahead: number },
  b: Pick<BranchState, 'now' | 'heartbeat' | 'availability'>,
  staleAfterSeconds: number,
): EtaView | null {
  const c = boardConfidence(b, staleAfterSeconds);
  if (c === 'STALE' || !b.heartbeat) return null;
  const now = b.now.getTime();
  return {
    start: iso(Math.max(a.start, now)),
    low: iso(Math.max(a.low, now)),
    high: iso(Math.max(a.high, now)),
    ahead: a.ahead,
    confidence: c,
    asOf: b.heartbeat.toISOString(),
  };
}
export const etaOfPlan = (a: Assignment | undefined, b: BranchState, staleAfterSeconds: number) =>
  a?.feasible
    ? etaOf(
        { start: a.start, low: a.startLow, high: a.startHigh, ahead: a.position - 1 },
        b,
        staleAfterSeconds,
      )
    : null;

/** What `branch_wait` found, made safe to show. */
export function publicWait(
  w: { start: string; low: string; high: string; durationMin: number; asOf: string } | null,
  b: { now: Date; availability: BranchAvailability },
  staleAfterSeconds: number,
): WaitView | null {
  if (!w) return null;
  const eta = etaOf(
    { start: Date.parse(w.start), low: Date.parse(w.low), high: Date.parse(w.high), ahead: 0 },
    { ...b, heartbeat: new Date(w.asOf) },
    staleAfterSeconds,
  );
  if (!eta) return null;
  const { ahead: _, ...times } = eta;
  const minutes = (iso: string) => Math.max(0, Math.round((Date.parse(iso) - b.now.getTime()) / 60_000));
  return { ...times, fromMin: minutes(eta.low), toMin: minutes(eta.high), durationMin: w.durationMin };
}

export interface SnapshotData {
  entries: {
    token: number;
    status: string;
    start: string | null;
    position: number | null;
    resourceIds: string[];
  }[];
  /** Soonest start for someone joining now, for the shop's quickest available service. */
  next: { start: string; low: string; high: string; durationMin: number } | null;
}

/**
 * Forecasts today's queue again, stores it with a new version and tells clients, all in the caller's transaction.
 * With `changed: false` (the periodic refresh) a new version is published only when an estimate really moved.
 */
export async function recalculate(
  tx: Tx,
  branchId: string,
  o: { changed: boolean; staleAfterSeconds: number; traceId?: string },
): Promise<Board> {
  const b = await loadBoard(tx, branchId);
  const services = await tx.service.findMany({
    where: { branchId, status: 'ACTIVE' },
    include: { serviceVersions: { where: { active: true } }, duration: true },
  });
  const probes = services.flatMap((s) =>
    s.serviceVersions.map((v): PlannerRequest => ({
      id: `next:${s.id}`,
      orderKey: Number.MAX_SAFE_INTEGER,
      serviceIds: [s.id],
      ...add([{ serviceVersion: { ...v, service: s } }]),
      requiredTypes: v.requiredResourceTypes,
    })),
  );
  const plan = planBoard(b, { probes });
  const ready = callable(b, plan);
  const trust = boardConfidence(b.branch, o.staleAfterSeconds);
  let moved = o.changed;
  const rows = b.bookings.map(({ row, request }) => {
    const e = row.queueEntry!;
    const a = plan.get(row.id);
    const ok = a?.feasible ? a : null;
    const waiting = row.status === 'SCHEDULED' || row.status === 'WAITING';
    const next = {
      id: e.id,
      eligibility:
        ready.has(row.id) || !waiting
          ? 'ELIGIBLE'
          : row.status === 'WAITING' && request.notBefore && request.notBefore > b.now
            ? 'DEFERRED'
            : 'NOT_YET',
      resource: ok ? ok.resourceIds[0]! : waiting ? null : (row.resourceReservations[0]?.resourceId ?? null),
      position: ok ? ok.position : null,
      start: ok ? iso(ok.start) : waiting ? null : (row.startedAt ?? row.calledAt)!.toISOString(),
      low: ok ? iso(ok.startLow) : null,
      high: ok ? iso(ok.startHigh) : null,
      finish: ok ? iso(ok.end) : null,
      confidence: waiting && !ok ? 'UNAVAILABLE' : trust,
    };
    const shift = Math.abs((e.estimatedStart?.getTime() ?? 0) - (next.start ? Date.parse(next.start) : 0));
    moved ||=
      shift >= MINUTE ||
      e.eligibility !== next.eligibility ||
      e.position !== next.position ||
      e.confidence !== next.confidence ||
      e.assignedResourceId !== next.resource;
    return next;
  });
  const version = b.branch.queueVersion + (moved ? 1 : 0);
  if (rows.length)
    await tx.$executeRaw`
      UPDATE queue_entries q SET eligibility = v.eligibility::"EligibilityState", assigned_resource_id = v.resource,
        position = v.position, estimated_start = v.start, estimated_start_low = v.low, estimated_start_high = v.high,
        first_low = COALESCE(q.first_low, v.low), first_high = COALESCE(q.first_high, v.high),
        estimated_end = v.finish, confidence = v.confidence::"EtaConfidence", version = ${version}, updated_at = now()
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) v(id uuid, eligibility text, resource uuid, position int,
        start timestamptz, low timestamptz, high timestamptz, finish timestamptz, confidence text)
      WHERE q.id = v.id`;
  const soonest = probes
    .flatMap((p) => {
      const a = plan.get(p.id);
      return a?.feasible ? { a, durationMin: p.durationMs / MINUTE } : [];
    })
    .sort((x, y) => x.a.start - y.a.start || x.durationMin - y.durationMin)[0];
  const data: SnapshotData = {
    entries: b.bookings.map(({ row }, i) => ({
      token: row.queueEntry!.tokenNumber,
      status: row.status,
      start: rows[i]!.start,
      position: rows[i]!.position,
      resourceIds: rows[i]!.resource ? [rows[i]!.resource!] : [],
    })),
    next: soonest
      ? {
          start: iso(soonest.a.start),
          low: iso(soonest.a.startLow),
          high: iso(soonest.a.startHigh),
          durationMin: soonest.durationMin,
        }
      : null,
  };
  await tx.queueSnapshot.upsert({
    where: { branchId_version: { branchId, version } },
    create: {
      branchId,
      version,
      calculatedAt: b.branch.now,
      data: data as unknown as Prisma.InputJsonObject,
    },
    update: { calculatedAt: b.branch.now, data: data as unknown as Prisma.InputJsonObject },
  });
  if (moved) {
    await tx.$executeRaw`UPDATE branches SET queue_version = ${version} WHERE id = ${branchId}::uuid`;
    await emit(tx, {
      aggregateType: 'branch',
      aggregateId: branchId,
      eventType: 'queue.updated',
      branchId,
      version,
      payload: {},
      traceId: o.traceId,
    });
  }
  return b;
}
