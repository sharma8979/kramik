import type { Busy } from './planner';

export type Confidence = 'LIVE' | 'LIMITED' | 'STALE';
/**
 * How far a live estimate may be trusted. It depends on staff actually running the queue, not on how recently a
 * computer repeated the sum. Never show a wait when this is STALE.
 */
export function confidence(o: {
  now: number;
  heartbeat: number | null;
  staleAfterMs: number;
  /** The shop says it is on a break, busy or running late. */
  disrupted: boolean;
}): Confidence {
  const age = o.heartbeat === null ? Infinity : o.now - o.heartbeat;
  if (age > o.staleAfterMs) return 'STALE';
  return o.disrupted || age > o.staleAfterMs / 3 ? 'LIMITED' : 'LIVE';
}

const OVERRUN_MS = 5 * 60_000;
/** Time a called or running customer is expected to keep a resource. An overrun never makes it look free. */
export function occupancy(b: {
  now: number;
  startedAt: number | null;
  /** Set while a called customer has not arrived. */
  graceDeadline: number | null;
  durationMs: number;
  durationLowMs: number;
  durationHighMs: number;
}): Busy {
  if (b.startedAt === null) {
    const latestStart = Math.max(b.now, b.graceDeadline ?? b.now);
    return {
      start: b.now,
      end: b.now + b.durationMs,
      endLow: b.now + b.durationLowMs,
      endHigh: latestStart + b.durationHighMs,
    };
  }
  const end = Math.max(b.startedAt + b.durationMs, b.now + OVERRUN_MS);
  return {
    start: b.startedAt,
    end,
    endLow: Math.min(end, Math.max(b.startedAt + b.durationLowMs, b.now)),
    endHigh: Math.max(b.startedAt + b.durationHighMs, end + OVERRUN_MS),
  };
}

/** Fee the accepted policy allows for cancelling now. Only a reserved time can cost anything. */
export function cancellationFee(b: {
  now: number;
  scheduledStart: number | null;
  totalMinor: number;
  freeUntilMinutesBefore: number;
  lateFeePercent: number;
}): number {
  if (b.scheduledStart === null || b.now <= b.scheduledStart - b.freeUntilMinutesBefore * 60_000) return 0;
  return Math.round((b.totalMinor * b.lateFeePercent) / 100);
}

/**
 * New place for someone who needs more time: behind everyone expected to start before they are ready, and never
 * ahead of where they were. People already behind them keep their order.
 */
export const deferredKey = (
  own: number,
  readyAt: number,
  others: readonly { orderKey: number; start: number | null }[],
): number =>
  Math.max(own, ...others.filter((o) => o.start !== null && o.start < readyAt).map((o) => o.orderKey + 1));
