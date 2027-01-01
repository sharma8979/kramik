import { pulseOf, type Db } from '@kramik/server';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Numbers for a monitoring system (Prometheus text format). Labels hold route templates and fixed words only, never
 * an id, a phone number or a search term.
 */
export const registry = new Registry();
registry.setDefaultLabels({ service: 'api' });
collectDefaultMetrics({ register: registry, prefix: 'kramik_' });

const requests = new Histogram({
  name: 'kramik_http_request_seconds',
  help: 'Time to answer a request',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});
const refusals = new Counter({
  name: 'kramik_refusals_total',
  help: 'Requests the API refused, by reason. SLOT_UNAVAILABLE and CONFLICT are booking conflicts',
  labelNames: ['code'] as const,
  registers: [registry],
});
const live = new Histogram({
  name: 'kramik_live_delay_seconds',
  help: 'From the commit of a change to telling open pages about it',
  buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
  registers: [registry],
});
const sockets = new Gauge({
  name: 'kramik_live_connections',
  help: 'Pages connected for live updates',
  registers: [registry],
});
export const observeRequest = (method: string, route: string, status: number, ms: number) =>
  requests.observe({ method, route, status: `${Math.floor(status / 100)}xx` }, ms / 1000);
export const observeRefusal = (code: string) => refusals.inc({ code });
export const observeLive = (committedAt: string) =>
  live.observe(Math.max(0, (Date.now() - Date.parse(committedAt)) / 1000));
export const setConnections = (n: number) => sockets.set(n);

const gauge = (name: string, help: string, labelNames: string[] = []) =>
  new Gauge({ name: `kramik_${name}`, help, labelNames, registers: [registry] });
const g = {
  worker: gauge('worker_silent_seconds', 'Since the worker last gave a sign of life. Missing: never'),
  backup: gauge('backup_age_seconds', 'Since the last backup that was reported. Missing: never'),
  waiting: gauge('outbox_waiting', 'Changes not passed on yet'),
  oldest: gauge('outbox_oldest_seconds', 'Age of the oldest change not passed on yet'),
  dead: gauge('outbox_dead', 'Changes given up on'),
  messages: gauge('messages', 'Messages of the last 24 hours, by state', ['state']),
  queues: gauge('queues', 'Queues of today with someone in them, by state', ['state']),
  cases: gauge('money_cases_open', 'Money matters waiting for a person', ['kind']),
  refunds: gauge('refunds_waiting', 'Refunds on their way to the customer'),
  complaints: gauge('complaints_open', 'Complaints waiting for Kramik'),
  eta: gauge(
    'estimate_hits_ratio',
    'Share of visits of the last 24 hours that began inside the first estimate',
  ),
  visits: gauge('estimate_visits', 'Visits behind that share'),
};
const since = (d: Date | null) => (d ? (Date.now() - d.getTime()) / 1000 : null);
const set = (x: Gauge, v: number | null) => (v === null ? x.remove() : x.set(v));

/** Everything that lives in the database is counted when somebody asks, so it is right after any restart. */
export async function scrape(db: Db, staleSeconds: number): Promise<string> {
  const [p, [m], states, kinds] = await Promise.all([
    pulseOf(db, staleSeconds),
    db.$queryRaw<[{ refunds: number; complaints: number; hits: number; visits: number }]>`
      SELECT (SELECT count(*)::int FROM refunds WHERE status IN ('REQUESTED','PROCESSING') AND route = 'GATEWAY') refunds,
        (SELECT count(*)::int FROM complaints WHERE status IN ('OPEN','APPEALED')) complaints, e.*
      FROM (SELECT count(*)::int visits, count(*) FILTER (WHERE b.started_at BETWEEN q.first_low AND q.first_high)::int hits
        FROM bookings b JOIN queue_entries q ON q.booking_id = b.id
        WHERE b.started_at > now() - interval '24 hours' AND q.first_low IS NOT NULL AND q.first_high IS NOT NULL) e`,
    db.$queryRaw<{ state: string; n: number }[]>`
      SELECT status::text state, count(*)::int n FROM notifications
      WHERE channel <> 'IN_APP' AND created_at > now() - interval '24 hours' GROUP BY 1`,
    db.$queryRaw<{ kind: string; n: number }[]>`
      SELECT kind::text kind, count(*)::int n FROM finance_cases WHERE status = 'OPEN' GROUP BY 1`,
  ]);
  set(g.worker, since(p.worker));
  set(g.backup, since(p.backup));
  g.waiting.set(p.waiting);
  g.oldest.set(p.oldest);
  g.dead.set(p.dead);
  g.messages.reset();
  for (const s of states) g.messages.set({ state: s.state }, s.n);
  g.cases.reset();
  for (const k of kinds) g.cases.set({ kind: k.kind }, k.n);
  g.queues.set({ state: 'open' }, p.open);
  g.queues.set({ state: 'stale' }, p.stale);
  g.refunds.set(m.refunds);
  g.complaints.set(m.complaints);
  g.visits.set(m.visits);
  set(g.eta, m.visits ? m.hits / m.visits : null);
  return registry.metrics();
}
