-- The same questions as before, asked faster. A function in LANGUAGE sql that is called from inside another one is
-- planned again on every call, and here planning took far longer than the work: a wait cost about 2 ms per shop, now
-- about 0.2. PL/pgSQL keeps its plans for the life of the connection. The queries themselves have not changed.

CREATE OR REPLACE FUNCTION category_policy_id(p_category uuid)
RETURNS uuid LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  SELECT p.id FROM categories c JOIN policy_versions p
    ON p.branch_id IS NULL AND (p.category_id = c.id OR p.category_id = c.parent_id)
  WHERE c.id = p_category AND p.effective_at <= now()
  ORDER BY (p.category_id = c.id) DESC, p.version DESC LIMIT 1
); END $$;

CREATE OR REPLACE FUNCTION effective_policy_id(p_branch uuid)
RETURNS uuid LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  SELECT p.id
  FROM branches br
  JOIN businesses b ON b.id = br.business_id
  JOIN categories c ON c.id = b.category_id
  JOIN policy_versions p ON p.branch_id = br.id
    OR (p.branch_id IS NULL AND (p.category_id = c.id OR p.category_id = c.parent_id))
  WHERE br.id = p_branch AND p.effective_at <= now()
  ORDER BY (p.branch_id IS NOT NULL) DESC, (p.category_id = c.id) DESC, p.version DESC
  LIMIT 1
); END $$;

CREATE OR REPLACE FUNCTION expand_modes(p_modes jsonb)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN RETURN (
  SELECT COALESCE(array_agg(m ORDER BY m), '{}') FROM (
    SELECT jsonb_array_elements_text(p_modes) m
    UNION SELECT unnest(ARRAY['FIXED','LIVE_QUEUE']) WHERE p_modes ? 'HYBRID') t
); END $$;

CREATE OR REPLACE FUNCTION branch_modes(p_branch uuid)
RETURNS text[] LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  SELECT ARRAY(
    SELECT unnest(expand_modes(own.rules -> 'bookingModes'))
    INTERSECT SELECT unnest(expand_modes(cat.rules -> 'bookingModes')) ORDER BY 1)
  FROM branches br
  JOIN businesses b ON b.id = br.business_id
  JOIN policy_versions own ON own.id = effective_policy_id(br.id)
  JOIN policy_versions cat ON cat.id = category_policy_id(b.category_id)
  WHERE br.id = p_branch
); END $$;

CREATE OR REPLACE FUNCTION branch_open_at(p_branch uuid, p_at timestamp with time zone)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  SELECT br.availability <> 'TEMPORARILY_CLOSED'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(br.opening_rules -> to_char(p_at AT TIME ZONE br.timezone, 'dy'), '[]'::jsonb)) w
      WHERE to_char(p_at AT TIME ZONE br.timezone, 'HH24:MI') >= w ->> 0
        AND to_char(p_at AT TIME ZONE br.timezone, 'HH24:MI') < w ->> 1)
    AND NOT EXISTS (
      SELECT 1 FROM availability_exceptions x
      WHERE x.branch_id = br.id AND x.resource_id IS NULL AND x.start_at <= p_at AND x.end_at > p_at)
  FROM branches br WHERE br.id = p_branch
); END $$;

CREATE OR REPLACE FUNCTION branch_windows(p_branch uuid, p_from date, p_to date)
RETURNS TABLE(start_at timestamp with time zone, end_at timestamp with time zone) LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT (d::date + (w ->> 0)::time) AT TIME ZONE br.timezone, (d::date + (w ->> 1)::time) AT TIME ZONE br.timezone
  FROM branches br
  CROSS JOIN generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(br.opening_rules -> to_char(d, 'dy'), '[]'::jsonb)) w
  WHERE br.id = p_branch;
END $$;

CREATE OR REPLACE FUNCTION branch_wait(p_branch uuid, p_stale_seconds integer)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  SELECT (s.data -> 'next') || jsonb_build_object('asOf', br.last_queue_heartbeat)
  FROM branches br
  JOIN businesses b ON b.id = br.business_id
  JOIN categories c ON c.id = b.category_id
  JOIN queue_snapshots s ON s.branch_id = br.id AND s.version = br.queue_version
  WHERE br.id = p_branch AND br.active AND b.verification_status = 'VERIFIED' AND c.status = 'ENABLED'
    AND jsonb_typeof(s.data -> 'next') = 'object'
    AND br.last_queue_heartbeat > now() - make_interval(secs => p_stale_seconds)
    AND NOT br.admissions_paused AND br.availability NOT IN ('TEMPORARILY_CLOSED', 'FULLY_BOOKED')
    AND 'LIVE_QUEUE' = ANY (branch_modes(br.id))
    AND branch_open_at(br.id, now())
); END $$;

CREATE OR REPLACE FUNCTION branch_earliest(p_branch uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_staff uuid DEFAULT NULL::uuid)
RETURNS timestamp with time zone LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  WITH own AS (
    SELECT br.id, br.timezone, make_interval(mins => (pol.rules ->> 'bufferMinutes')::int) buffer,
      -- A full or closed day says nothing about tomorrow.
      CASE WHEN br.availability IN ('FULLY_BOOKED', 'TEMPORARILY_CLOSED')
        THEN ((now() AT TIME ZONE br.timezone)::date + 1)::timestamp AT TIME ZONE br.timezone ELSE now() END opens
    FROM branches br
    JOIN businesses b ON b.id = br.business_id
    JOIN categories c ON c.id = b.category_id
    JOIN policy_versions pol ON pol.id = effective_policy_id(br.id)
    WHERE br.id = p_branch AND br.active AND NOT br.admissions_paused AND c.status = 'ENABLED'
      AND b.verification_status = 'VERIFIED' AND 'FIXED' = ANY (branch_modes(br.id))),
  span AS (
    SELECT own.*, tstzrange(GREATEST(p_from, own.opens, now() + interval '15 minutes'), p_to) want FROM own
    WHERE GREATEST(p_from, own.opens, now() + interval '15 minutes') < p_to),
  hours AS (
    SELECT range_agg(tstzrange(w.start_at, w.end_at)) r FROM span,
      LATERAL branch_windows(span.id, (lower(want) AT TIME ZONE timezone)::date, (upper(want) AT TIME ZONE timezone)::date) w),
  closed AS (
    SELECT range_agg(tstzrange(x.start_at, x.end_at)) r FROM span JOIN availability_exceptions x
      ON x.branch_id = span.id AND x.resource_id IS NULL AND tstzrange(x.start_at, x.end_at) && want),
  -- Everyone who can do something here alone, with the shortest thing they do.
  people AS (
    SELECT r.id, make_interval(mins => min(v.duration_min)) takes
    FROM span JOIN resources r ON r.branch_id = span.id AND r.type = 'STAFF' AND r.status = 'ACTIVE'
      AND (p_staff IS NULL OR r.staff_id = p_staff)
    JOIN resource_services rs ON rs.resource_id = r.id
    JOIN services s ON s.id = rs.service_id AND s.status = 'ACTIVE'
    JOIN service_versions v ON v.service_id = s.id AND v.active AND v.required_resource_types <@ '{STAFF}'::"ResourceType"[]
    GROUP BY r.id),
  free AS (
    SELECT p.takes, unnest(
      (SELECT range_agg(tstzrange(sh.start_at, sh.end_at)) FROM shifts sh
        WHERE sh.resource_id = p.id AND tstzrange(sh.start_at, sh.end_at) && want)
      * hours.r * tstzmultirange(want)
      - COALESCE(closed.r, '{}')
      - COALESCE((SELECT range_agg(tstzrange(x.start_at, x.end_at)) FROM availability_exceptions x
          WHERE x.resource_id = p.id AND tstzrange(x.start_at, x.end_at) && want), '{}')
      -- Promised times, with the pause the shop wants between two customers.
      - COALESCE((SELECT range_agg(tstzrange(x.start_at - buffer, x.end_at + buffer)) FROM resource_reservations x
          WHERE x.resource_id = p.id AND tstzrange(x.start_at, x.end_at) && want AND x.status IN ('HELD', 'CONFIRMED', 'EXECUTING')
            AND (x.status <> 'HELD' OR x.expires_at > now())), '{}')
      -- People in the live queue, where the last plan put them.
      - COALESCE((SELECT range_agg(tstzrange(e.estimated_start - buffer, GREATEST(e.estimated_end, now()) + buffer))
          FROM queue_entries e JOIN bookings b ON b.id = e.booking_id
          WHERE e.assigned_resource_id = p.id AND b.status IN ('WAITING', 'CALLED', 'IN_SERVICE')
            AND e.estimated_start IS NOT NULL AND e.estimated_end > e.estimated_start), '{}')) gap
    FROM people p CROSS JOIN span CROSS JOIN hours CROSS JOIN closed),
  -- Appointments begin every quarter of an hour.
  starts AS (SELECT takes, gap, to_timestamp(ceil(extract(epoch FROM lower(gap)) / 900) * 900) at FROM free)
  SELECT min(at) FROM starts WHERE at + takes <= upper(gap)
); END $$;
