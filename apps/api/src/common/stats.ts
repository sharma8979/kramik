const WINDOW_MS = 5 * 60_000;
const KEEP = 20_000;

/** The last five minutes of requests in this process: enough for a health page, without storing who asked for what. */
export class RequestStats {
  private seen: { at: number; ms: number; failed: boolean }[] = [];
  private readonly started = Date.now();
  add(ms: number, status: number, now = Date.now()) {
    this.seen.push({ at: now, ms, failed: status >= 500 });
    if (this.seen.length > KEEP) this.seen = this.seen.slice(-KEEP / 2);
  }
  read(now = Date.now()) {
    const since = Math.max(now - WINDOW_MS, this.started);
    this.seen = this.seen.filter((x) => x.at >= since);
    const ms = this.seen.map((x) => x.ms).sort((a, b) => a - b);
    const minutes = Math.max(1 / 60, (now - since) / 60_000);
    return {
      perMinute: Math.round((ms.length / minutes) * 10) / 10,
      errorPercent: ms.length
        ? Math.round((this.seen.filter((x) => x.failed).length / ms.length) * 1000) / 10
        : 0,
      p95Ms: ms.length ? Math.round(ms[Math.ceil(ms.length * 0.95) - 1]!) : null,
      since: new Date(since).toISOString(),
    };
  }
}
export const requestStats = new RequestStats();
