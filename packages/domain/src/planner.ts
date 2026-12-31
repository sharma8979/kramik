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
}
export interface PlannerInput {
  now: number;
  bufferMs: number;
  resources: readonly PlannerResource[];
  requests: readonly PlannerRequest[];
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
      /** 1-based place among requests competing for at least one common resource. */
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

export function orderRequests(requests: readonly PlannerRequest[]): PlannerRequest[] {
  return [...requests].sort(
    (a, b) =>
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
  const preferred = request.preferredResourceId
    ? resources.find((r) => r.id === request.preferredResourceId)
    : undefined;
  if (request.preferredResourceId && !preferred) return request.requiredTypes.map(() => []);
  return request.requiredTypes.map((type) =>
    resources.filter(
      (r) =>
        r.type === type &&
        (preferred?.type !== type || r.id === preferred.id) &&
        (r.serviceIds === null || request.serviceIds.every((s) => r.serviceIds!.includes(s))),
    ),
  );
}

function combinations(groups: PlannerResource[][]): PlannerResource[][] {
  return groups.reduce<PlannerResource[][]>(
    (acc, group) => acc.flatMap((c) => group.filter((r) => !c.includes(r)).map((r) => [...c, r])),
    [[]],
  );
}

/** Earliest start at which every resource is on shift and free for the whole duration, respecting buffers. */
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
      const window = [...c.windows].sort(byStart).find((w) => Math.max(w.start, next) + durationMs <= w.end);
      if (!window) return null;
      next = Math.max(next, window.start);
      for (const b of [...c.busy].sort(byStart)) {
        if (next < b.end + bufferMs && next + durationMs + bufferMs > b.start) next = b.end + bufferMs;
      }
    }
    if (next === t) return t;
    t = next;
  }
}

function simulate(
  input: PlannerInput,
  ordered: PlannerRequest[],
  scenario: Scenario,
): Map<string, Slot | null> {
  const calendars = new Map(
    input.resources.map((r) => [
      r.id,
      {
        windows: r.windows,
        busy: r.busy.map((b) => ({
          start: b.start,
          end: scenario === 'low' ? (b.endLow ?? b.end) : scenario === 'high' ? (b.endHigh ?? b.end) : b.end,
        })) as Interval[],
      },
    ]),
  );
  const out = new Map<string, Slot | null>();
  for (const req of ordered) {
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
    if (best)
      for (const id of best.resourceIds) calendars.get(id)!.busy.push({ start: best.start, end: best.end });
    out.set(req.id, best);
  }
  return out;
}

export function planQueue(input: PlannerInput): Assignment[] {
  const ordered = orderRequests(input.requests);
  const expected = simulate(input, ordered, 'expected');
  const low = simulate(input, ordered, 'low');
  const high = simulate(input, ordered, 'high');
  const lanes = new Map(
    ordered.map((r) => [
      r.id,
      new Set(
        eligibleResources(r, input.resources)
          .flat()
          .map((x) => x.id),
      ),
    ]),
  );
  return ordered.map((req, index) => {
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
    const ahead = ordered
      .slice(0, index)
      .filter((o) => expected.get(o.id) && [...lanes.get(o.id)!].some((x) => mine.has(x))).length;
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
