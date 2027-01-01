-- The first free appointment of a branch, for search and for the business page. The booking page still works out the
-- real choices with the planner, and the exclusion constraint has the last word.
CREATE FUNCTION branch_earliest(p_branch uuid, p_from timestamptz, p_to timestamptz, p_staff uuid DEFAULT NULL)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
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
$$;

-- A code from an authenticator app, for people who run Kramik.
ALTER TABLE auth_sessions ADD COLUMN second_step_at timestamptz(3);
CREATE TABLE second_steps (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Encrypted. The key itself is never shown again after set-up.
  secret text NOT NULL,
  confirmed_at timestamptz(3),
  -- The time step of the last code, so that no code works twice.
  last_step int NOT NULL DEFAULT 0,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL
);
