/**
 * Deterministic hybrid queue planner. Pure: no clock, I/O or randomness.
 * Its output is a FORECAST. Real capacity is only ever granted by a PostgreSQL transaction.
 */
export interface Interval {
  start: number;
  end: number;
}
/** Busy time. Active services may supply optimistic/pessimistic ends so uncertainty reaches later estimates. */
export interface Busy extends Interval {
  endLow?: number;
  endHigh?: number;
}
export interface PlannerResource {
  id: string;
  type: string;
  /** Services this resource may perform. `null` = no skill restriction (e.g. a chair). */
  serviceIds: readonly string[] | null;
  /** Working windows, already net of breaks/leave. */
  windows: readonly Interval[];
  /** Active services, protected appointments and unexpired holds, each listed exactly once. */
  busy: readonly Busy[];
  /** False while paused: accepted appointments stay, nobody new is planned here. */
  accepting?: boolean;
}
export interface PlannerRequest {
  id: string;
  /** Join order; lower is served first among equals. */
  orderKey: number;
  /** Only an authorised, audited override may raise this above 0. */
  priority?: number;
  serviceIds: readonly string[];
  durationMs: number;
  durationLowMs: number;
  durationHighMs: number;
  requiredTypes: readonly string[];
  preferredResourceId?: string | null;
  notBefore?: number;
  /** Resources already reserved for an accepted appointment. It is placed on exactly these, ahead of flexible work. */
  pinned?: readonly string[];
}
export interface PlannerInput {
  now: number;
  bufferMs: number;
  resources: readonly PlannerResource[];
  requests: readonly PlannerRequest[];
  /** "What if this joined now?" Each is placed last and on its own, so it never affects anyone. */
  probes?: readonly PlannerRequest[];
}
export type Unavailable = 'NO_QUALIFIED_RESOURCE' | 'NO_FEASIBLE_SLOT';
export type Assignment =
  | {
      id: string;
      feasible: true;
      resourceIds: string[];
      start: number;
      end: number;
      startLow: number;
      startHigh: number;
      /** 1 + how many people sharing a possible resource are expected to be served first. */
      position: number;
    }
  | { id: string; feasible: false; reason: Unavailable };

type Scenario = 'expected' | 'low' | 'high';
interface Slot {
  start: number;
  end: number;
  resourceIds: string[];
}

const byStart = (a: Interval, b: Interval) => a.start - b.start;

/** Accepted appointments by time, then flexible requests by priority and join order. */
export function orderRequests(requests: readonly PlannerRequest[]): PlannerRequest[] {
  return [...requests].sort(
    (a, b) =>
      Number(!a.pinned) - Number(!b.pinned) ||
      (a.pinned ? (a.notBefore ?? 0) - (b.notBefore ?? 0) : 0) ||
      (b.priority ?? 0) - (a.priority ?? 0) ||
      a.orderKey - b.orderKey ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** One candidate list per required type, honouring skills and a preferred professional. */
export function eligibleResources(
  request: PlannerRequest,
  resources: readonly PlannerResource[],
): PlannerResource[][] {
  if (request.pinned) return request.pinned.map((id) => resources.filter((r) => r.id === id));
  const preferred = request.preferredResourceId
    ? resources.find((r) => r.id === request.preferredResourceId)
    : undefined;
  if (request.preferredResourceId && !preferred) return request.requiredTypes.map(() => []);
  return request.requiredTypes.map((type) =>
    resources.filter(
      (r) =>
        r.type === type &&
        r.accepting !== false &&
        (preferred?.type !== type || r.id === preferred.id) &&
        (r.serviceIds === null || request.serviceIds.every((s) => r.serviceIds!.includes(s))),
    ),
  );
}

export function combinations(groups: PlannerResource[][]): PlannerResource[][] {
  return groups.reduce<PlannerResource[][]>(
    (acc, group) => acc.flatMap((c) => group.filter((r) => !c.includes(r)).map((r) => [...c, r])),
    [[]],
  );
}

/**
 * Earliest start at which every resource is on shift and free for the whole duration, respecting buffers.
 * Windows and busy times must be sorted by start.
 */
export function earliestCommonStart(
  calendars: readonly { windows: readonly Interval[]; busy: readonly Interval[] }[],
  from: number,
  durationMs: number,
  bufferMs: number,
): number | null {
  let t = from;
  for (;;) {
    let next = t;
    for (const c of calendars) {
      const window = c.windows.find((w) => Math.max(w.start, next) + durationMs <= w.end);
      if (!window) return null;
      next = Math.max(next, window.start);
      for (const b of c.busy) {
        if (next < b.end + bufferMs && next + durationMs + bufferMs > b.start) next = b.end + bufferMs;
      }
    }
    if (next === t) return t;
    t = next;
  }
}

function simulate(
  input: PlannerInput,
  ordered: readonly PlannerRequest[],
  probes: readonly PlannerRequest[],
  scenario: Scenario,
): Map<string, Slot | null> {
  const calendars = new Map(
    input.resources.map((r) => [
      r.id,
      {
        windows: [...r.windows].sort(byStart),
        busy: r.busy
          .map((b): Interval => ({
            start: b.start,
            end:
              scenario === 'low' ? (b.endLow ?? b.end) : scenario === 'high' ? (b.endHigh ?? b.end) : b.end,
          }))
          .sort(byStart),
      },
    ]),
  );
  const out = new Map<string, Slot | null>();
  for (const req of [...ordered, ...probes]) {
    const duration =
      scenario === 'low' ? req.durationLowMs : scenario === 'high' ? req.durationHighMs : req.durationMs;
    let best: Slot | null = null;
    for (const combo of combinations(eligibleResources(req, input.resources))) {
      if (!combo.length) continue;
      const start = earliestCommonStart(
        combo.map((r) => calendars.get(r.id)!),
        Math.max(input.now, req.notBefore ?? input.now),
        duration,
        input.bufferMs,
      );
      if (start !== null && (!best || start < best.start))
        best = { start, end: start + duration, resourceIds: combo.map((r) => r.id) };
    }
    if (best && !probes.includes(req))
      for (const id of best.resourceIds) {
        const { busy } = calendars.get(id)!;
        busy.push({ start: best.start, end: best.end });
        busy.sort(byStart);
      }
    out.set(req.id, best);
  }
  return out;
}

/** Assignments for the requests, in planning order, followed by the probes. */
export function planQueue(input: PlannerInput): Assignment[] {
  const ordered = orderRequests(input.requests);
  const probes = input.probes ?? [];
  const all = [...ordered, ...probes];
  const [expected, low, high] = (['expected', 'low', 'high'] as const).map((s) =>
    simulate(input, ordered, probes, s),
  ) as [Map<string, Slot | null>, Map<string, Slot | null>, Map<string, Slot | null>];
  const lanes = new Map(
    all.map((r) => [
      r.id,
      new Set(
        eligibleResources(r, input.resources)
          .flat()
          .map((x) => x.id),
      ),
    ]),
  );
  return all.map((req, index) => {
    const slot = expected.get(req.id);
    if (!slot) {
      const qualified = eligibleResources(req, input.resources).every((g) => g.length > 0);
      return {
        id: req.id,
        feasible: false,
        reason: qualified ? 'NO_FEASIBLE_SLOT' : 'NO_QUALIFIED_RESOURCE',
      };
    }
    const mine = lanes.get(req.id)!;
    // An appointment later today is not "ahead", and neither is a short job that only fills a gap.
    const ahead = ordered.filter((o, i) => {
      const other = expected.get(o.id);
      if (!other || o.id === req.id || ![...lanes.get(o.id)!].some((x) => mine.has(x))) return false;
      return o.pinned || req.pinned ? other.start < slot.start : i < index && other.start <= slot.start;
    }).length;
    return {
      id: req.id,
      feasible: true,
      ...slot,
      startLow: Math.min(slot.start, low.get(req.id)?.start ?? slot.start),
      startHigh: Math.max(slot.start, high.get(req.id)?.start ?? slot.start),
      position: ahead + 1,
    };
  });
}
