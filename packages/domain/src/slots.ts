import { combinations, earliestCommonStart, eligibleResources } from './planner';
import type { Interval, PlannerRequest, PlannerResource } from './planner';

const byStart = (a: Interval, b: Interval) => a.start - b.start;

export const intersect = (a: readonly Interval[], b: readonly Interval[]): Interval[] =>
  a
    .flatMap((x) => b.map((y) => ({ start: Math.max(x.start, y.start), end: Math.min(x.end, y.end) })))
    .filter((x) => x.end > x.start)
    .sort(byStart);

export const subtract = (from: readonly Interval[], cuts: readonly Interval[]): Interval[] =>
  cuts
    .reduce<Interval[]>(
      (rest, c) =>
        rest
          .flatMap((w) => [
            { start: w.start, end: Math.min(w.end, c.start) },
            { start: Math.max(w.start, c.end), end: w.end },
          ])
          .filter((w) => w.end > w.start),
      [...from],
    )
    .sort(byStart);

export interface FreeSlot extends Interval {
  resourceIds: string[];
}
/**
 * Bookable start times on a fixed grid. Every required resource must be free for the whole duration plus buffers.
 * When several people could do the job, the one with the least work that day is proposed.
 */
export function freeSlots(q: {
  resources: readonly PlannerResource[];
  request: PlannerRequest;
  bufferMs: number;
  from: number;
  to: number;
  stepMs: number;
}): FreeSlot[] {
  const calendars = new Map(
    q.resources.map((r) => [
      r.id,
      {
        windows: [...r.windows].sort(byStart),
        busy: [...r.busy].sort(byStart),
        load: r.busy.reduce((sum, b) => sum + b.end - b.start, 0),
      },
    ]),
  );
  const load = (c: PlannerResource[]) => c.reduce((sum, r) => sum + calendars.get(r.id)!.load, 0);
  const options = combinations(eligibleResources(q.request, q.resources))
    .filter((c) => c.length > 0)
    .sort((a, b) => load(a) - load(b));
  const grid = (t: number) => Math.ceil(t / q.stepMs) * q.stepMs;
  const found = new Map<number, FreeSlot>();
  for (const option of options) {
    const cal = option.map((r) => calendars.get(r.id)!);
    for (let t = grid(q.from); t < q.to;) {
      const start = earliestCommonStart(cal, t, q.request.durationMs, q.bufferMs);
      if (start === null || start >= q.to) break;
      if (start === t && !found.has(t))
        found.set(t, { start: t, end: t + q.request.durationMs, resourceIds: option.map((r) => r.id) });
      t = start === t ? t + q.stepMs : grid(start);
    }
  }
  return [...found.values()].sort(byStart);
}
