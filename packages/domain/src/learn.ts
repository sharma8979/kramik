/** Fewer visits than this say nothing reliable, so the shop's own published duration is used. */
export const MIN_SAMPLES = 10;
/** Only recent visits count, so a shop that gets faster or slower is followed within weeks. */
export const MAX_SAMPLES = 30;

/**
 * How long a service really takes, from recent visits, oldest or newest first alike. Null until there are enough.
 * Visits shorter than a third or longer than three times the published time are left out: they are usually a
 * service that was started or finished on the screen at the wrong moment.
 */
export function typicalDuration(minutes: readonly number[], published: number) {
  const kept = minutes
    .filter((m) => m >= published / 3 && m <= published * 3)
    .slice(0, MAX_SAMPLES)
    .sort((a, b) => a - b);
  if (kept.length < MIN_SAMPLES) return null;
  const at = (q: number) => kept[Math.round((kept.length - 1) * q)]!;
  const typical = Math.max(1, Math.round(at(0.5)));
  return {
    samples: kept.length,
    typical,
    low: Math.min(typical, Math.max(1, Math.round(at(0.2)))),
    high: Math.max(typical, Math.round(at(0.8))),
  };
}
