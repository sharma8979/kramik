-- Integrity rules Prisma cannot express. Reviewed by hand; see docs/DATABASE.md.

-- Spatial search
CREATE INDEX branches_location_gist ON branches USING gist (location);

-- Capacity: an exclusive resource can never carry two overlapping active reservations.
-- Expired holds must be flipped to EXPIRED (sweeper or in the reserving transaction) before their range is reusable,
-- because index predicates cannot reference now().
ALTER TABLE resource_reservations
  ADD CONSTRAINT rr_time_order CHECK (end_at > start_at),
  ADD CONSTRAINT rr_has_owner CHECK (booking_id IS NOT NULL OR hold_id IS NOT NULL),
  ADD CONSTRAINT rr_held_expires CHECK (status <> 'HELD' OR (expires_at IS NOT NULL AND hold_id IS NOT NULL)),
  ADD CONSTRAINT rr_confirmed_booking CHECK (status NOT IN ('CONFIRMED','EXECUTING','COMPLETED') OR booking_id IS NOT NULL),
  ADD CONSTRAINT rr_no_overlap EXCLUDE USING gist (
    resource_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status IN ('HELD','CONFIRMED','EXECUTING'));

ALTER TABLE shifts
  ADD CONSTRAINT shift_time_order CHECK (end_at > start_at),
  ADD CONSTRAINT shift_no_overlap EXCLUDE USING gist (resource_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&);
ALTER TABLE availability_exceptions ADD CONSTRAINT ae_time_order CHECK (end_at > start_at);

-- Bookings and holds
ALTER TABLE bookings
  ADD CONSTRAINT booking_single_owner CHECK (num_nonnulls(customer_id, guest_session_id) <= 1),
  ADD CONSTRAINT booking_owner_unless_walkin CHECK (source = 'WALK_IN' OR num_nonnulls(customer_id, guest_session_id) = 1),
  ADD CONSTRAINT booking_amount CHECK (total_amount_minor >= 0),
  ADD CONSTRAINT booking_time_order CHECK (scheduled_end IS NULL OR scheduled_end > scheduled_start),
  ADD CONSTRAINT booking_fixed_has_time CHECK (mode <> 'FIXED' OR (scheduled_start IS NOT NULL AND scheduled_end IS NOT NULL)),
  ADD CONSTRAINT booking_called CHECK (status <> 'CALLED' OR (called_at IS NOT NULL AND grace_deadline IS NOT NULL)),
  ADD CONSTRAINT booking_started CHECK (status NOT IN ('IN_SERVICE','COMPLETED') OR started_at IS NOT NULL),
  ADD CONSTRAINT booking_completed CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  ADD CONSTRAINT booking_end_after_start CHECK (completed_at IS NULL OR completed_at >= started_at),
  ADD CONSTRAINT booking_no_show_absent CHECK (status <> 'NO_SHOW' OR (called_at IS NOT NULL AND checked_in_at IS NULL AND started_at IS NULL));
ALTER TABLE booking_holds
  ADD CONSTRAINT hold_single_owner CHECK (num_nonnulls(customer_id, guest_session_id) = 1),
  ADD CONSTRAINT hold_amount CHECK (total_amount_minor >= 0);
ALTER TABLE booking_items ADD CONSTRAINT item_values CHECK (quantity > 0 AND accepted_price_minor >= 0 AND expected_duration_min > 0);
ALTER TABLE queue_entries ADD CONSTRAINT token_positive CHECK (token_number > 0);

-- Catalogue
ALTER TABLE service_versions ADD CONSTRAINT sv_values CHECK (
  price_minor >= 0 AND duration_min > 0 AND duration_low_min > 0
  AND duration_low_min <= duration_min AND duration_min <= duration_high_min
  AND (pricing_mode <> 'RANGE' OR (min_price_minor IS NOT NULL AND max_price_minor >= min_price_minor)));
CREATE UNIQUE INDEX sv_one_active ON service_versions (service_id) WHERE active;
CREATE UNIQUE INDEX policy_branch_version ON policy_versions (branch_id, version) WHERE branch_id IS NOT NULL;
CREATE UNIQUE INDEX policy_category_version ON policy_versions (category_id, version) WHERE branch_id IS NULL;

-- Identity
ALTER TABLE users ADD CONSTRAINT user_phone_e164 CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE memberships ADD CONSTRAINT membership_branch_needs_business CHECK (branch_id IS NULL OR business_id IS NOT NULL);
CREATE UNIQUE INDEX membership_unique_live ON memberships (user_id, role_id, business_id, branch_id) NULLS NOT DISTINCT WHERE status <> 'REVOKED';
ALTER TABLE otp_challenges ADD CONSTRAINT otp_attempts CHECK (attempts >= 0 AND attempts <= max_attempts);

-- Verification: at most one live PIN per booking
CREATE UNIQUE INDEX pin_one_active ON service_pins (booking_id) WHERE used_at IS NULL AND revoked_at IS NULL;

-- Money and trust
ALTER TABLE payment_orders ADD CONSTRAINT order_target CHECK (amount_minor > 0 AND num_nonnulls(booking_id, hold_id) >= 1);
ALTER TABLE payments ADD CONSTRAINT payment_amount CHECK (amount_minor > 0);
ALTER TABLE refunds ADD CONSTRAINT refund_amount CHECK (amount_minor > 0);
ALTER TABLE reviews ADD CONSTRAINT review_rating CHECK (rating BETWEEN 1 AND 5);

CREATE FUNCTION enforce_refund_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE collected int; refunded bigint;
BEGIN
  IF NEW.status = 'FAILED' THEN RETURN NEW; END IF;
  SELECT amount_minor INTO collected FROM payments
    WHERE id = NEW.payment_id AND status IN ('CAPTURED','RECORDED_AT_SHOP') FOR UPDATE;
  IF collected IS NULL THEN RAISE EXCEPTION 'refund requires a collected payment' USING ERRCODE = 'check_violation'; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO refunded FROM refunds
    WHERE payment_id = NEW.payment_id AND status <> 'FAILED' AND id <> NEW.id;
  IF refunded + NEW.amount_minor > collected THEN
    RAISE EXCEPTION 'refund exceeds collected amount' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refund_cap BEFORE INSERT OR UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION enforce_refund_cap();

-- Append-only history
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation'; END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER service_events_append_only BEFORE UPDATE OR DELETE ON service_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER payment_events_append_only BEFORE UPDATE OR DELETE ON payment_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER refund_events_append_only BEFORE UPDATE OR DELETE ON refund_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Outbox polling
CREATE INDEX outbox_pending ON outbox_events (available_at, created_at) WHERE processed_at IS NULL AND dead_at IS NULL;
