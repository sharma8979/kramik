import {
  MIN_SAMPLE,
  type Measured,
  type ReliabilityView,
  type ReportQuery,
  type ReportView,
} from '@kramik/shared';
import { Prisma } from '@prisma/client';
import type { Db } from './db';

/** An appointment counts as on time up to this many minutes after it was due. */
export const ON_TIME_MINUTES = 10;
const RELIABILITY_DAYS = 90;
const round = (n: number, digits = 0) => Math.round(n * 10 ** digits) / 10 ** digits;
/** Hides numbers that rest on too few visits. `n` still says how many there were. */
const measured = (value: number | null, n: number, digits = 0): Measured => ({
  value: value === null || n < MIN_SAMPLE ? null : round(value, digits),
  n,
});
const share = (part: number, n: number) => measured(n ? (part / n) * 100 : null, n);

interface Span {
  branchId: string;
  timezone: string;
  /** Minutes after midnight when the shop's working day ends. */
  dayEndsMin: number;
  from: string;
  to: string;
}
type Filter = Pick<ReportQuery, 'serviceId' | 'staffId'>;
/**
 * The bookings a report is about, by the shop's own working day. Everything is read from the bookings, reservations
 * and payments themselves, so a report can always be checked against them.
 */
const chosen = (s: Span, f: Filter) => Prisma.sql`
  picked AS (
    SELECT b.*, q.queue_date, q.first_low, q.first_high,
      EXTRACT(EPOCH FROM b.completed_at - b.started_at)::float8 / 60 minutes,
      (SELECT r.staff_id FROM resource_reservations rr JOIN resources r ON r.id = rr.resource_id
        WHERE rr.booking_id = b.id AND r.staff_id IS NOT NULL AND rr.status IN ('HELD','CONFIRMED','EXECUTING','COMPLETED')
        ORDER BY rr.start_at DESC LIMIT 1) staff_id
    FROM bookings b JOIN queue_entries q ON q.booking_id = b.id
    WHERE b.branch_id = ${s.branchId}::uuid AND q.queue_date BETWEEN ${s.from}::date AND ${s.to}::date),
  mine AS (
    SELECT * FROM picked p WHERE (${f.staffId ?? null}::uuid IS NULL OR p.staff_id = ${f.staffId ?? null}::uuid)
      AND (${f.serviceId ?? null}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM booking_items i JOIN service_versions v ON v.id = i.service_version_id
        WHERE i.booking_id = p.id AND v.service_id = ${f.serviceId ?? null}::uuid)))`;

/** The working day a visit began on, and the moment a working day starts. */
const dayOf = (s: Span) => Prisma.sql`business_day(started_at, ${s.timezone}, ${s.dayEndsMin}::int)`;
const dayStart = (s: Span, day: Prisma.Sql) =>
  Prisma.sql`day_start(${day}, ${s.timezone}, ${s.dayEndsMin}::int)`;

export async function reportOf(
  db: Db,
  s: Span,
  f: Filter,
  withMoney: boolean,
): Promise<Omit<ReportView, 'branch' | 'from' | 'to' | 'now' | 'filters'>> {
  const base = chosen(s, f);
  const [[c], days, hours, weekdays, services, staff, [q], [m]] = await Promise.all([
    db.$queryRaw<[ReportView['counts']]>`
      WITH ${base} SELECT count(*)::int booked,
        count(*) FILTER (WHERE status = 'COMPLETED')::int completed,
        count(*) FILTER (WHERE status = 'CANCELLED')::int cancelled,
        count(*) FILTER (WHERE status = 'NO_SHOW')::int "noShow",
        count(*) FILTER (WHERE status IN ('SCHEDULED','WAITING','CALLED','IN_SERVICE'))::int open,
        count(*) FILTER (WHERE source IN ('ONLINE','GUEST'))::int online,
        count(*) FILTER (WHERE source = 'WALK_IN')::int "walkIn",
        count(*) FILTER (WHERE source = 'QR')::int qr
      FROM mine`,
    db.$queryRaw<ReportView['days']>`
      WITH ${base} SELECT to_char(d, 'YYYY-MM-DD') date,
        count(m.id) FILTER (WHERE status = 'COMPLETED')::int completed,
        count(m.id) FILTER (WHERE status = 'CANCELLED')::int cancelled,
        count(m.id) FILTER (WHERE status = 'NO_SHOW')::int "noShow",
        count(m.id) FILTER (WHERE status IN ('SCHEDULED','WAITING','CALLED','IN_SERVICE'))::int open
      FROM generate_series(${s.from}::date, ${s.to}::date, interval '1 day') d LEFT JOIN mine m ON m.queue_date = d::date
      GROUP BY d ORDER BY d`,
    db.$queryRaw<ReportView['hours']>`
      WITH ${base} SELECT floor(EXTRACT(EPOCH FROM (started_at AT TIME ZONE ${s.timezone}) - ${dayOf(s)}::timestamp) / 3600)::int "hour", count(*)::int visits
      FROM mine WHERE started_at IS NOT NULL GROUP BY 1 ORDER BY 1`,
    db.$queryRaw<ReportView['weekdays']>`
      WITH ${base} SELECT EXTRACT(ISODOW FROM ${dayOf(s)})::int "day", count(*)::int visits
      FROM mine WHERE started_at IS NOT NULL GROUP BY 1 ORDER BY 1`,
    db.$queryRaw<
      {
        id: string;
        name: string;
        nameHi: string | null;
        completed: number;
        n: number;
        planned: number | null;
        median: number | null;
        p80: number | null;
      }[]
    >`
      WITH ${base}, lines AS (
        SELECT m.id booking_id, m.minutes, m.outcome, m.mode, v.service_id, v.duration_min,
          count(*) OVER (PARTITION BY m.id) items
        FROM mine m JOIN booking_items i ON i.booking_id = m.id JOIN service_versions v ON v.id = i.service_version_id
        WHERE m.status = 'COMPLETED')
      SELECT s.id, s.name, s.name_hi "nameHi", count(*)::int completed,
        count(*) FILTER (WHERE clean)::int n, (avg(duration_min) FILTER (WHERE clean))::float8 planned,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) FILTER (WHERE clean) median,
        percentile_cont(0.8) WITHIN GROUP (ORDER BY minutes) FILTER (WHERE clean) p80
      FROM (SELECT *, items = 1 AND outcome = 'DONE' AND mode <> 'DROP_OFF' clean FROM lines) l
      JOIN services s ON s.id = l.service_id GROUP BY s.id ORDER BY completed DESC, s.name LIMIT 50`,
    db.$queryRaw<ReportView['staff']>`
      WITH ${base}, worked AS (
        SELECT r.staff_id, sum(EXTRACT(EPOCH FROM upper(part) - lower(part)) / 60)::int minutes
        FROM shifts h JOIN resources r ON r.id = h.resource_id AND r.staff_id IS NOT NULL
        CROSS JOIN LATERAL unnest(
          tstzmultirange(tstzrange(h.start_at, h.end_at)) * tstzmultirange(tstzrange(
            LEAST(now(), ${dayStart(s, Prisma.sql`${s.from}::date`)}),
            LEAST(now(), ${dayStart(s, Prisma.sql`${s.to}::date + 1`)})))
          - COALESCE((SELECT range_agg(tstzrange(x.start_at, x.end_at)) FROM availability_exceptions x
              WHERE x.branch_id = r.branch_id AND (x.resource_id IS NULL OR x.resource_id = r.id)
                AND x.start_at < h.end_at AND x.end_at > h.start_at), '{}'::tstzmultirange)) part
        WHERE r.branch_id = ${s.branchId}::uuid AND h.end_at > ${dayStart(s, Prisma.sql`${s.from}::date`)}
          AND h.start_at < LEAST(now(), ${dayStart(s, Prisma.sql`${s.to}::date + 1`)})
        GROUP BY r.staff_id)
      SELECT t.id, t.display_name "name", count(m.id) FILTER (WHERE m.status = 'COMPLETED')::int completed,
        COALESCE(sum(m.minutes) FILTER (WHERE m.status = 'COMPLETED' AND m.mode <> 'DROP_OFF'), 0)::int "busyMinutes",
        COALESCE(max(w.minutes), 0)::int "shiftMinutes"
      FROM staff t LEFT JOIN mine m ON m.staff_id = t.id LEFT JOIN worked w ON w.staff_id = t.id
      WHERE t.branch_id = ${s.branchId}::uuid AND (${f.staffId ?? null}::uuid IS NULL OR t.id = ${f.staffId ?? null}::uuid)
      GROUP BY t.id HAVING count(m.id) > 0 OR max(w.minutes) > 0 ORDER BY completed DESC, t.display_name`,
    db.$queryRaw<[Quality & { people: number; repeat: number; rating: number | null; reviews: number }]>`
      WITH ${base} SELECT ${quality},
        count(DISTINCT person)::int people, count(DISTINCT person) FILTER (WHERE again)::int repeat,
        avg(stars)::float8 rating, count(stars)::int reviews
      FROM (SELECT m.*, v.rating stars, COALESCE(m.customer_id::text, g.verified_phone) person,
          EXISTS (SELECT 1 FROM bookings o LEFT JOIN guest_sessions og ON og.id = o.guest_session_id
            WHERE o.branch_id = m.branch_id AND o.status = 'COMPLETED' AND o.id <> m.id AND o.completed_at < m.created_at
              AND (o.customer_id = m.customer_id OR og.verified_phone = g.verified_phone)) again
        FROM mine m LEFT JOIN reviews v ON v.booking_id = m.id AND v.moderation = 'PUBLISHED'
        LEFT JOIN guest_sessions g ON g.id = m.guest_session_id) m`,
    withMoney
      ? db.$queryRaw<[NonNullable<ReportView['money']>]>`
          WITH ${base}, books AS (
            SELECT m.id, m.status, m.cancel_fee_minor fee, m.waived_minor waived,
              COALESCE(m.final_amount_minor, m.total_amount_minor) price, x.*
            FROM mine m CROSS JOIN LATERAL (
              SELECT COALESCE(sum(p.amount_minor) FILTER (WHERE p.status = 'CAPTURED'), 0)::int online,
                COALESCE(sum(p.amount_minor) FILTER (WHERE p.status = 'RECORDED_AT_SHOP'), 0)::int shop,
                COALESCE(sum(p.amount_minor) FILTER (WHERE p.settlement_status = 'SETTLED'), 0)::int settled,
                COALESCE(sum(f.done), 0)::int back, COALESCE(sum(f.waiting), 0)::int going
              FROM payment_orders o JOIN payments p ON p.order_id = o.id AND p.status <> 'FAILED'
              CROSS JOIN LATERAL (SELECT sum(amount_minor) FILTER (WHERE status = 'SUCCEEDED') done,
                sum(amount_minor) FILTER (WHERE status IN ('REQUESTED','PROCESSING')) waiting
                FROM refunds WHERE payment_id = p.id) f
              WHERE o.booking_id = m.id) x)
          SELECT COALESCE(sum(price) FILTER (WHERE status = 'COMPLETED'), 0)::int "serviceValueMinor",
            COALESCE(sum(fee) FILTER (WHERE status IN ('CANCELLED','NO_SHOW')), 0)::int "feesMinor",
            COALESCE(sum(online), 0)::int "paidOnlineMinor", COALESCE(sum(shop), 0)::int "paidAtShopMinor",
            COALESCE(sum(back), 0)::int "refundedMinor", COALESCE(sum(going), 0)::int "refundPendingMinor",
            COALESCE(sum(GREATEST(0, price - waived - (online + shop - back - going))) FILTER (WHERE status = 'COMPLETED'), 0)::int "dueMinor",
            COALESCE(sum(settled), 0)::int "settledMinor"
          FROM books`
      : [null],
  ]);
  return {
    minSample: MIN_SAMPLE,
    counts: c,
    money: m,
    days,
    hours,
    weekdays,
    services: services.map(({ n, planned, median, p80, ...s }) => ({
      ...s,
      plannedMin: measured(planned, n),
      medianMin: measured(median, n),
      p80Min: measured(p80, n),
    })),
    staff,
    quality: {
      ...qualityOf(q),
      repeat: share(q.repeat, q.people),
      rating: measured(q.rating, q.reviews, 1),
    },
  };
}

interface Quality {
  told: number;
  within: number;
  miss: number | null;
  due: number;
  punctual: number;
  waited: number;
  wait: number | null;
  started: number;
  noPin: number;
}
/** Over rows of `m`. Someone who came late themselves says nothing about the shop's punctuality. */
const quality = Prisma.sql`
  count(*) FILTER (WHERE m.mode = 'LIVE_QUEUE' AND started_at IS NOT NULL AND first_high IS NOT NULL)::int told,
  count(*) FILTER (WHERE m.mode = 'LIVE_QUEUE' AND started_at BETWEEN first_low AND first_high)::int "within",
  percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(EXTRACT(EPOCH FROM started_at - (first_low + (first_high - first_low) / 2))) / 60)
    FILTER (WHERE m.mode = 'LIVE_QUEUE' AND started_at IS NOT NULL AND first_high IS NOT NULL) miss,
  count(*) FILTER (WHERE m.mode = 'FIXED' AND started_at IS NOT NULL AND checked_in_at <= scheduled_start + make_interval(mins => ${ON_TIME_MINUTES}::int))::int due,
  count(*) FILTER (WHERE m.mode = 'FIXED' AND checked_in_at <= scheduled_start + make_interval(mins => ${ON_TIME_MINUTES}::int)
    AND started_at <= scheduled_start + make_interval(mins => ${ON_TIME_MINUTES}::int))::int punctual,
  count(*) FILTER (WHERE m.mode <> 'DROP_OFF' AND started_at IS NOT NULL AND checked_in_at IS NOT NULL)::int waited,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY GREATEST(0, EXTRACT(EPOCH FROM started_at - GREATEST(checked_in_at, scheduled_start))) / 60)
    FILTER (WHERE m.mode <> 'DROP_OFF' AND started_at IS NOT NULL AND checked_in_at IS NOT NULL) wait,
  count(*) FILTER (WHERE m.mode <> 'DROP_OFF' AND started_at IS NOT NULL)::int started,
  count(*) FILTER (WHERE m.mode <> 'DROP_OFF' AND start_method = 'EXCEPTION')::int "noPin"`;
const qualityOf = (q: Quality) => ({
  withinEstimate: share(q.within, q.told),
  estimateMissMin: measured(q.miss, q.told),
  onTime: share(q.punctual, q.due),
  waitMedianMin: measured(q.wait, q.waited),
  withoutPin: share(q.noPin, q.started),
});

/** For the shop's public page: only rates that rest on enough visits. */
export async function reliabilityOf(db: Db, businessId: string): Promise<ReliabilityView> {
  const [q] = await db.$queryRaw<[Quality & { ended: number; kept: number }]>`
    SELECT ${quality},
      count(*) FILTER (WHERE status IN ('COMPLETED','NO_SHOW') OR (status = 'CANCELLED' AND NOT by_customer))::int ended,
      count(*) FILTER (WHERE status IN ('COMPLETED','NO_SHOW'))::int kept
    FROM (SELECT b.*, q.first_low, q.first_high, EXISTS (SELECT 1 FROM service_events e WHERE e.booking_id = b.id
          AND e.type = 'CANCELLED' AND e.metadata ->> 'by' = 'CUSTOMER') by_customer
      FROM bookings b JOIN queue_entries q ON q.booking_id = b.id JOIN branches br ON br.id = b.branch_id
      WHERE br.business_id = ${businessId}::uuid AND b.source <> 'WALK_IN'
        AND b.created_at > now() - make_interval(days => ${RELIABILITY_DAYS}::int)) m`;
  const { onTime, withinEstimate } = qualityOf(q);
  return {
    days: RELIABILITY_DAYS,
    minSample: MIN_SAMPLE,
    onTime,
    withinEstimate,
    /** Bookings the shop itself did not cancel. */
    completed: share(q.kept, q.ended),
  };
}

/* ---------- files ---------- */
/** Spreadsheets run cells that begin like a formula, so those get an apostrophe in front. Plain numbers do not. */
export const csvCell = (v: string | number | null | undefined) => {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/** With a byte order mark, so that Excel shows Hindi and ₹ correctly. */
export const csv = (head: string[], rows: (string | number | null | undefined)[][]) =>
  `\ufeff${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** One line per booking. No names or phone numbers: a report is about the shop, not about who came. */
export async function reportCsv(db: Db, s: Span, f: Filter, withMoney: boolean) {
  const rows = await db.$queryRaw<
    {
      day: string;
      token: number;
      reference: string;
      status: string;
      mode: string;
      source: string;
      services: string;
      staff: string | null;
      booked: string;
      scheduled: string | null;
      arrived: string | null;
      started: string | null;
      ended: string | null;
      minutes: number | null;
      price: number;
      paid: number;
      back: number;
    }[]
  >`
    WITH ${chosen(s, f)} SELECT to_char(m.queue_date, 'YYYY-MM-DD') "day", q.token_number token, m.reference, m.status::text status,
      m.mode::text "mode", m.source::text source, t.display_name staff,
      (SELECT string_agg(sv.name, ' + ') FROM booking_items i JOIN service_versions v ON v.id = i.service_version_id
        JOIN services sv ON sv.id = v.service_id WHERE i.booking_id = m.id) services,
      ${local(s, 'm.created_at')} booked, ${local(s, 'm.scheduled_start')} scheduled, ${local(s, 'm.checked_in_at')} arrived,
      ${local(s, 'm.started_at')} started, ${local(s, 'm.completed_at')} ended, round(m.minutes)::int minutes,
      CASE m.status WHEN 'CANCELLED' THEN m.cancel_fee_minor WHEN 'NO_SHOW' THEN m.cancel_fee_minor
        ELSE COALESCE(m.final_amount_minor, m.total_amount_minor) - m.waived_minor END price,
      COALESCE(x.paid, 0)::int paid, COALESCE(x.back, 0)::int back
    FROM mine m JOIN queue_entries q ON q.booking_id = m.id LEFT JOIN staff t ON t.id = m.staff_id
    CROSS JOIN LATERAL (SELECT sum(p.amount_minor) paid, sum((SELECT sum(amount_minor) FROM refunds
        WHERE payment_id = p.id AND status = 'SUCCEEDED')) back
      FROM payment_orders o JOIN payments p ON p.order_id = o.id AND p.status <> 'FAILED' WHERE o.booking_id = m.id) x
    ORDER BY m.queue_date, q.token_number LIMIT 20000`;
  const rupees = (n: number) => (n / 100).toFixed(2);
  return csv(
    [
      'Day',
      'Token',
      'Booking',
      'State',
      'Type',
      'Source',
      'Services',
      'Staff',
      'Booked at',
      'Appointment',
      'Arrived',
      'Started',
      'Finished',
      'Minutes',
      ...(withMoney ? ['Price (INR)', 'Paid (INR)', 'Refunded (INR)'] : []),
    ],
    rows.map((r) => [
      r.day,
      r.token,
      r.reference,
      r.status,
      r.mode,
      r.source,
      r.services,
      r.staff,
      r.booked,
      r.scheduled,
      r.arrived,
      r.started,
      r.ended,
      r.minutes,
      ...(withMoney ? [rupees(r.price), rupees(r.paid), rupees(r.back)] : []),
    ]),
  );
}
const local = (s: Span, column: string) =>
  Prisma.sql`to_char(${Prisma.raw(column)} AT TIME ZONE ${s.timezone}, 'YYYY-MM-DD HH24:MI')`;
