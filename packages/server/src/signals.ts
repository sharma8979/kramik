import type { AlertView, HealthView, RiskSignal } from '@kramik/shared';
import type { Prisma } from '@prisma/client';
import type { Db } from './db';

/** A sign of life from a background part. Health pages read these; nothing is ever assumed to be well. */
export const signal = (db: Db, key: 'worker' | 'backup', data: Prisma.InputJsonObject = {}) =>
  db.systemSignal.upsert({ where: { key }, create: { key, data }, update: { at: new Date(), data } });
export const WORKER_SILENT_SECONDS = 60;
export const BACKUP_MAX_HOURS = 26;

interface Pulse {
  worker: Date | null;
  backup: Date | null;
  workerSilent: boolean;
  backupOld: boolean;
  waiting: number;
  oldest: number;
  oldestAt: Date | null;
  dead: number;
  queued: number;
  failed: number;
  given: number;
  open: number;
  stale: number;
}
export async function pulseOf(db: Db, staleSeconds: number): Promise<Pulse> {
  const [p] = await db.$queryRaw<[Pulse]>`
    SELECT w.at worker, k.at backup,
      COALESCE(w.at < now() - make_interval(secs => ${WORKER_SILENT_SECONDS}::int), true) "workerSilent",
      COALESCE(k.at < now() - make_interval(hours => ${BACKUP_MAX_HOURS}::int), true) "backupOld",
      o.*, n.*, q.*
    FROM (SELECT 1) one LEFT JOIN system_signals w ON w.key = 'worker' LEFT JOIN system_signals k ON k.key = 'backup'
    CROSS JOIN (SELECT count(*) FILTER (WHERE dead_at IS NULL)::int waiting, count(*) FILTER (WHERE dead_at IS NOT NULL)::int dead,
        COALESCE(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE dead_at IS NULL)), 0)::int oldest,
        min(created_at) FILTER (WHERE dead_at IS NULL) "oldestAt"
      FROM outbox_events WHERE processed_at IS NULL) o
    CROSS JOIN (SELECT count(*) FILTER (WHERE status IN ('SCHEDULED','QUEUED'))::int queued,
        count(*) FILTER (WHERE status = 'FAILED')::int failed, count(*) FILTER (WHERE status = 'DEAD')::int given
      FROM notifications WHERE channel <> 'IN_APP' AND created_at > now() - interval '24 hours') n
    CROSS JOIN (SELECT count(*)::int open, count(*) FILTER (WHERE last_queue_heartbeat IS NULL
          OR last_queue_heartbeat < now() - make_interval(secs => ${staleSeconds}::int))::int stale
      FROM branches br WHERE active AND availability <> 'TEMPORARILY_CLOSED' AND EXISTS (SELECT 1 FROM queue_entries e
        JOIN bookings b ON b.id = e.booking_id WHERE e.branch_id = br.id AND b.status IN ('WAITING','CALLED','IN_SERVICE')
          AND e.queue_date = business_day(now(), br.timezone, br.day_ends_min))) q`;
  return p;
}
/** What needs a person. Every number is counted now, from the records themselves. */
export async function alertsOf(db: Db, staleSeconds: number): Promise<AlertView[]> {
  const [p, [w]] = await Promise.all([
    pulseOf(db, staleSeconds),
    db.$queryRaw<
      [Record<'money' | 'refunds' | 'cases' | 'checks' | 'reviews', { n: number; since: string | null }>]
    >`
      SELECT (SELECT jsonb_build_object('n', count(*), 'since', min(created_at)) FROM finance_cases WHERE status = 'OPEN') money,
        (SELECT jsonb_build_object('n', count(*), 'since', min(created_at)) FROM finance_cases WHERE status = 'OPEN' AND kind = 'REFUND_FAILED') refunds,
        (SELECT jsonb_build_object('n', count(*), 'since', min(updated_at)) FROM complaints WHERE status IN ('OPEN','APPEALED')) cases,
        (SELECT jsonb_build_object('n', count(*), 'since', min(submitted_at)) FROM verification_cases WHERE status = 'PENDING') checks,
        (SELECT jsonb_build_object('n', count(*), 'since', min(reported_at)) FROM reviews WHERE reported_at IS NOT NULL) reviews`,
  ]);
  const at = (s: string | Date | null) => (s ? new Date(s).toISOString() : null);
  const all: AlertView[] = [
    { key: 'WORKER_SILENT', n: p.workerSilent ? 1 : 0, since: at(p.worker) },
    {
      key: 'QUEUE_WORK_LATE',
      n: p.dead + (p.oldest > WORKER_SILENT_SECONDS ? p.waiting : 0),
      since: at(p.oldestAt),
    },
    { key: 'STALE_QUEUES', n: p.stale, since: null },
    { key: 'MESSAGES_FAILED', n: p.given, since: null },
    { key: 'REFUNDS_FAILED', n: w.refunds.n, since: at(w.refunds.since) },
    { key: 'MONEY_CASES', n: w.money.n - w.refunds.n, since: at(w.money.since) },
    { key: 'CASES_WAITING', n: w.cases.n, since: at(w.cases.since) },
    { key: 'VERIFICATION_WAITING', n: w.checks.n, since: at(w.checks.since) },
    { key: 'REVIEWS_REPORTED', n: w.reviews.n, since: at(w.reviews.since) },
    { key: 'NO_BACKUP', n: p.backupOld ? 1 : 0, since: at(p.backup) },
  ];
  return all.filter((a) => a.n > 0);
}
export const healthOf = (p: Pulse): Pick<HealthView, 'outbox' | 'messages' | 'queues'> => ({
  outbox: { waiting: p.waiting, oldestSeconds: p.oldest, dead: p.dead },
  messages: { queued: p.queued, failed: p.failed, dead: p.given },
  queues: { open: p.open, stale: p.stale },
});

/** Patterns worth a look by a person. They never block, hide or punish anything by themselves. */
export const risksOf = (db: Db) =>
  db.$queryRaw<RiskSignal[]>`
    WITH recent AS (SELECT b.*, br.business_id FROM bookings b JOIN branches br ON br.id = b.branch_id
      WHERE b.created_at > now() - interval '90 days'),
    people AS (SELECT customer_id, count(*)::int n, count(*) FILTER (WHERE status = 'NO_SHOW')::int missed,
        count(*) FILTER (WHERE status = 'CANCELLED')::int gone FROM recent WHERE customer_id IS NOT NULL GROUP BY 1),
    shops AS (SELECT business_id, count(*) FILTER (WHERE started_at IS NOT NULL)::int n,
        count(*) FILTER (WHERE start_method = 'EXCEPTION' AND start_exception <> 'CLINICAL')::int no_pin,
        count(*) FILTER (WHERE status = 'COMPLETED')::int done,
        count(*) FILTER (WHERE status = 'COMPLETED' AND mode <> 'DROP_OFF' AND outcome = 'DONE' AND completed_at - started_at < interval '2 minutes')::int quick
      FROM recent GROUP BY 1),
    praise AS (SELECT business_id, max(n)::int n FROM (SELECT business_id, count(*) n FROM reviews
        WHERE created_at > now() - interval '90 days' AND rating = 5 GROUP BY business_id, date_trunc('day', created_at)) d GROUP BY 1)
    SELECT * FROM (
      SELECT 'MANY_NO_SHOWS' kind, COALESCE(u.name, 'No name') subject, NULL::uuid "businessId", u.id "customerId", missed n, p.n "of"
        FROM people p JOIN users u ON u.id = p.customer_id WHERE missed >= 3 AND missed * 2 >= p.n
      UNION ALL SELECT 'MANY_CANCELLATIONS', COALESCE(u.name, 'No name'), NULL, u.id, gone, p.n
        FROM people p JOIN users u ON u.id = p.customer_id WHERE gone >= 8 AND gone * 2 >= p.n
      UNION ALL SELECT 'NO_PIN_STARTS', b.name, b.id, NULL, no_pin, s.n FROM shops s JOIN businesses b ON b.id = s.business_id
        WHERE s.n >= 10 AND no_pin * 10 >= s.n * 3
      UNION ALL SELECT 'FAST_COMPLETIONS', b.name, b.id, NULL, quick, done FROM shops s JOIN businesses b ON b.id = s.business_id
        WHERE done >= 10 AND quick * 10 >= done * 3
      UNION ALL SELECT 'REVIEW_BURST', b.name, b.id, NULL, p.n, NULL FROM praise p JOIN businesses b ON b.id = p.business_id WHERE p.n >= 10
    ) x ORDER BY n DESC LIMIT 50`;
