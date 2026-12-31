-- The soonest a new customer could be served, or NULL whenever that would be a guess: queue not being run, shop
-- closed, paused, full, not listed, or no live queue offered. Times come from the latest committed snapshot.
CREATE FUNCTION branch_wait(p_branch uuid, p_stale_seconds int) RETURNS jsonb LANGUAGE sql STABLE AS $$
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
$$;
