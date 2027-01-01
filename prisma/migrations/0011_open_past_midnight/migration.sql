-- A shop may close after midnight. Its evening and the hours after midnight are one working day: one queue, one run of
-- tokens, one line in a report. Opening hours then count on past 24:00, so 26:00 is 2 am. The working day ends two hours
-- after the latest closing, to leave room for work that takes longer, or at the earliest opening if that comes first.
-- For every shop that closes by midnight nothing changes: its day ends at midnight, as before.

CREATE FUNCTION set_day_end() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE opens integer; closes integer;
BEGIN
  SELECT min(split_part(w ->> 0, ':', 1)::int * 60 + split_part(w ->> 0, ':', 2)::int),
    max(split_part(w ->> 1, ':', 1)::int * 60 + split_part(w ->> 1, ':', 2)::int)
  INTO opens, closes
  FROM jsonb_each(NEW.opening_rules) d, jsonb_array_elements(d.value) w;
  IF closes > 1440 THEN
    IF opens < closes - 1440 THEN
      RAISE EXCEPTION 'The shop would open before the night before has ended' USING ERRCODE = 'check_violation';
    END IF;
    NEW.day_ends_min := LEAST(closes - 1440 + 120, opens);
  ELSE
    NEW.day_ends_min := 0;
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE branches ADD COLUMN day_ends_min integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT branches_day_end CHECK (day_ends_min BETWEEN 0 AND 480);
CREATE TRIGGER branches_day_end BEFORE INSERT OR UPDATE OF opening_rules, day_ends_min ON branches
  FOR EACH ROW EXECUTE FUNCTION set_day_end();

-- The working day a moment belongs to, and the moment a working day starts.
CREATE FUNCTION business_day(p_at timestamptz, p_zone text, p_ends integer) RETURNS date
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ((p_at AT TIME ZONE p_zone) - make_interval(mins => p_ends))::date $$;
CREATE FUNCTION day_start(p_day date, p_zone text, p_ends integer) RETURNS timestamptz
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (p_day + make_interval(mins => p_ends)) AT TIME ZONE p_zone $$;

CREATE OR REPLACE FUNCTION branch_open_at(p_branch uuid, p_at timestamp with time zone)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  SELECT br.availability <> 'TEMPORARILY_CLOSED'
    AND EXISTS (
      SELECT 1
      FROM (SELECT business_day(p_at, br.timezone, br.day_ends_min) AS day) t,
        jsonb_array_elements(COALESCE(br.opening_rules -> to_char(t.day::timestamp, 'dy'), '[]'::jsonb)) w
      WHERE p_at AT TIME ZONE br.timezone >= t.day + (w ->> 0)::interval
        AND p_at AT TIME ZONE br.timezone < t.day + (w ->> 1)::interval)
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
  SELECT (d + (w ->> 0)::interval) AT TIME ZONE br.timezone, (d + (w ->> 1)::interval) AT TIME ZONE br.timezone
  FROM branches br
  CROSS JOIN generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(br.opening_rules -> to_char(d, 'dy'), '[]'::jsonb)) w
  WHERE br.id = p_branch;
END $$;

CREATE OR REPLACE FUNCTION branch_earliest(p_branch uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_staff uuid DEFAULT NULL::uuid)
RETURNS timestamp with time zone LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN (
  WITH own AS (
    SELECT br.id, br.timezone, br.day_ends_min, make_interval(mins => (pol.rules ->> 'bufferMinutes')::int) buffer,
      -- A full or closed day says nothing about tomorrow.
      CASE WHEN br.availability IN ('FULLY_BOOKED', 'TEMPORARILY_CLOSED')
        THEN day_start(business_day(now(), br.timezone, br.day_ends_min) + 1, br.timezone, br.day_ends_min)
        ELSE now() END opens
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
      LATERAL branch_windows(span.id, business_day(lower(want), timezone, day_ends_min),
        business_day(upper(want), timezone, day_ends_min)) w),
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
