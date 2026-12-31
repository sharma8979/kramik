-- Milestone 3: check-in, verified start, completion, messages, lobby display and drop-off jobs.

-- How a service really began and ended.
CREATE TYPE "StartMethod" AS ENUM ('PIN', 'NOT_REQUIRED', 'EXCEPTION');
CREATE TYPE "StartException" AS ENUM ('NO_PHONE', 'DEVICE_PROBLEM', 'DOWNTIME', 'CLINICAL');
CREATE TYPE "ServiceOutcome" AS ENUM ('DONE', 'STOPPED_EARLY');
ALTER TYPE "ServiceEventType" ADD VALUE 'JOB_UPDATED';

ALTER TABLE bookings
  ADD COLUMN start_method "StartMethod",
  ADD COLUMN start_exception "StartException",
  ADD COLUMN outcome "ServiceOutcome",
  ADD COLUMN final_amount_minor integer,
  ADD CONSTRAINT booking_start_method CHECK (start_method IS NULL OR started_at IS NOT NULL),
  ADD CONSTRAINT booking_start_exception CHECK ((start_exception IS NOT NULL) = (start_method IS NOT DISTINCT FROM 'EXCEPTION')),
  ADD CONSTRAINT booking_outcome CHECK (outcome IS NULL OR completed_at IS NOT NULL),
  ADD CONSTRAINT booking_final_amount CHECK (final_amount_minor IS NULL OR final_amount_minor >= 0);

-- Set only by authorised clinical staff, never by the software.
ALTER TABLE queue_entries ADD COLUMN priority boolean NOT NULL DEFAULT false;

ALTER TABLE service_pins
  ADD CONSTRAINT pin_attempts CHECK (attempts >= 0 AND attempts <= max_attempts),
  ADD CONSTRAINT pin_not_used_and_revoked CHECK (used_at IS NULL OR revoked_at IS NULL);

-- What recent visits really took, per service. One row, replaced after each clean completion.
CREATE TABLE service_durations (
  service_id uuid PRIMARY KEY REFERENCES services (id) ON DELETE CASCADE,
  samples integer NOT NULL CHECK (samples > 0),
  typical_min integer NOT NULL,
  low_min integer NOT NULL,
  high_min integer NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT sd_order CHECK (low_min > 0 AND low_min <= typical_min AND typical_min <= high_min)
);
CREATE INDEX bookings_completed_idx ON bookings (branch_id, completed_at) WHERE status = 'COMPLETED';

-- Messages: what each person agreed to.
-- {0} means "whatever the shop suggests"; an empty list means none.
ALTER TABLE users ADD COLUMN reminder_minutes integer[] NOT NULL DEFAULT '{0}';
ALTER TABLE guest_sessions
  ADD COLUMN language text NOT NULL DEFAULT 'en',
  ADD COLUMN reminder_minutes integer[] NOT NULL DEFAULT '{0}',
  ADD COLUMN sms_consent "ConsentStatus" NOT NULL DEFAULT 'UNSET';
ALTER TABLE notifications
  ADD COLUMN lease_until timestamptz(3),
  ADD COLUMN attempts integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT notification_owner CHECK (num_nonnulls(recipient_user_id, guest_session_id) = 1);
CREATE INDEX notifications_guest_idx ON notifications (guest_session_id, created_at);
CREATE INDEX notifications_due_idx ON notifications (scheduled_at)
  WHERE channel <> 'IN_APP' AND status IN ('SCHEDULED', 'QUEUED', 'FAILED');
CREATE INDEX notifications_booking_idx ON notifications (booking_id, event_type);
ALTER TABLE push_subscriptions
  ADD CONSTRAINT push_owner CHECK (num_nonnulls(user_id, guest_session_id) = 1);

-- Drop-off work: a daily limit instead of a time with one person.
ALTER TABLE branches ADD COLUMN drop_off_per_day integer NOT NULL DEFAULT 10 CHECK (drop_off_per_day BETWEEN 0 AND 200);
ALTER TABLE bookings ADD CONSTRAINT booking_drop_off_dated CHECK (mode <> 'DROP_OFF' OR scheduled_start IS NOT NULL);
ALTER TABLE quotes ADD CONSTRAINT quote_amount CHECK (amount_minor >= 0);
CREATE UNIQUE INDEX quote_one_pending ON quotes (booking_id) WHERE approval = 'PENDING';
