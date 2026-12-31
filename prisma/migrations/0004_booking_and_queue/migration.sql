-- Evidence that a call reached the customer, and the fee they accepted when cancelling late.
ALTER TABLE bookings
  ADD COLUMN call_seen_at timestamptz(3),
  ADD COLUMN cancel_fee_minor integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT booking_cancel_fee CHECK (cancel_fee_minor BETWEEN 0 AND total_amount_minor),
  ADD CONSTRAINT booking_call_seen CHECK (call_seen_at IS NULL OR called_at IS NOT NULL);
-- "I need 20 more minutes": not called before this time.
ALTER TABLE queue_entries ADD COLUMN not_before timestamptz(3);
-- A link that lets a walk-in customer take over their own booking, once.
ALTER TABLE calendar_shares ADD COLUMN claimable boolean NOT NULL DEFAULT false;

-- One person or chair can only serve one customer at a time, whatever the booked times say.
CREATE UNIQUE INDEX rr_one_executing ON resource_reservations (resource_id) WHERE status = 'EXECUTING';
-- An earlier-slot offer and a waitlist place exist once.
CREATE UNIQUE INDEX waitlist_one_open ON waitlist_entries (booking_id) WHERE status IN ('WAITING','OFFERED');
CREATE UNIQUE INDEX offer_one_open ON slot_offers (waitlist_entry_id) WHERE status = 'OFFERED';
CREATE INDEX guest_sessions_phone ON guest_sessions (verified_phone);

-- Rules the branch's category allows now: its own latest version, else its parent's.
CREATE FUNCTION category_policy_id(p_category uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT p.id FROM categories c JOIN policy_versions p
    ON p.branch_id IS NULL AND (p.category_id = c.id OR p.category_id = c.parent_id)
  WHERE c.id = p_category AND p.effective_at <= now()
  ORDER BY (p.category_id = c.id) DESC, p.version DESC LIMIT 1
$$;

-- Ways to book a branch right now: what the branch chose AND its category still allows. HYBRID means both.
CREATE FUNCTION expand_modes(p_modes jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(m ORDER BY m), '{}') FROM (
    SELECT jsonb_array_elements_text(p_modes) m
    UNION SELECT unnest(ARRAY['FIXED','LIVE_QUEUE']) WHERE p_modes ? 'HYBRID') t
$$;
CREATE FUNCTION branch_modes(p_branch uuid) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT ARRAY(
    SELECT unnest(expand_modes(own.rules -> 'bookingModes'))
    INTERSECT SELECT unnest(expand_modes(cat.rules -> 'bookingModes')) ORDER BY 1)
  FROM branches br
  JOIN businesses b ON b.id = br.business_id
  JOIN policy_versions own ON own.id = effective_policy_id(br.id)
  JOIN policy_versions cat ON cat.id = category_policy_id(b.category_id)
  WHERE br.id = p_branch
$$;

-- Opening hours of a branch between two local dates, as instants.
CREATE FUNCTION branch_windows(p_branch uuid, p_from date, p_to date)
RETURNS TABLE (start_at timestamptz, end_at timestamptz) LANGUAGE sql STABLE AS $$
  SELECT (d::date + (w ->> 0)::time) AT TIME ZONE br.timezone, (d::date + (w ->> 1)::time) AT TIME ZONE br.timezone
  FROM branches br
  CROSS JOIN generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(br.opening_rules -> to_char(d, 'dy'), '[]'::jsonb)) w
  WHERE br.id = p_branch
$$;
