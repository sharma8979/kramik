-- Milestone 4: payments, refunds, reviews, complaints, reports and privacy.

ALTER TYPE "PaymentState" ADD VALUE 'PART_PAID';
CREATE TYPE "PaymentMeans" AS ENUM ('GATEWAY', 'CASH', 'UPI', 'CARD');
CREATE TYPE "RefundRoute" AS ENUM ('GATEWAY', 'AT_SHOP');
CREATE TYPE "FinanceCaseKind" AS ENUM ('LATE_PAYMENT', 'DUPLICATE_PAYMENT', 'AMOUNT_MISMATCH', 'UNKNOWN_ORDER', 'REFUND_FAILED');
CREATE TYPE "FinanceCaseStatus" AS ENUM ('OPEN', 'RESOLVED');
CREATE TYPE "CaseActor" AS ENUM ('CUSTOMER', 'BUSINESS', 'PLATFORM', 'SYSTEM');
CREATE TYPE "PrivacyRequestType" AS ENUM ('EXPORT', 'ERASE');

-- What to do once the money has arrived. The amount always comes from the server, never from the browser.
ALTER TABLE payment_orders
  ADD COLUMN confirm jsonb,
  ADD COLUMN expires_at timestamptz(3),
  ADD COLUMN checked_at timestamptz(3),
  ADD COLUMN failure text;
CREATE UNIQUE INDEX order_one_open_per_hold ON payment_orders (hold_id) WHERE status = 'CREATED' AND booking_id IS NULL;
CREATE UNIQUE INDEX order_one_open_per_booking ON payment_orders (booking_id) WHERE status = 'CREATED';
CREATE INDEX payment_orders_open_idx ON payment_orders (created_at) WHERE status = 'CREATED';

ALTER TABLE payments
  ADD COLUMN means "PaymentMeans" NOT NULL DEFAULT 'GATEWAY',
  ADD COLUMN settled_at timestamptz(3),
  ADD CONSTRAINT payment_recorded_by CHECK ((status = 'RECORDED_AT_SHOP') = (means <> 'GATEWAY')),
  ADD CONSTRAINT payment_recorder CHECK (status <> 'RECORDED_AT_SHOP' OR recorded_by_id IS NOT NULL);
CREATE INDEX payments_order_idx ON payments (order_id);

ALTER TABLE refunds
  ADD COLUMN route "RefundRoute" NOT NULL DEFAULT 'GATEWAY',
  ADD COLUMN attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN next_try_at timestamptz(3),
  ADD COLUMN failure text;
CREATE INDEX refunds_payment_idx ON refunds (payment_id);
CREATE INDEX refunds_open_idx ON refunds (next_try_at) WHERE status IN ('REQUESTED', 'PROCESSING');

-- What arrived cannot be rewritten later. Only settlement may be filled in.
CREATE FUNCTION forbid_payment_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (NEW.order_id, NEW.amount_minor, NEW.currency, NEW.provider, NEW.means, NEW.status)
      IS DISTINCT FROM (OLD.order_id, OLD.amount_minor, OLD.currency, OLD.provider, OLD.means, OLD.status) THEN
    RAISE EXCEPTION 'payments cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_fixed BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION forbid_payment_rewrite();

-- Money that needs a person to look at it.
CREATE TABLE finance_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind "FinanceCaseKind" NOT NULL,
  status "FinanceCaseStatus" NOT NULL DEFAULT 'OPEN',
  subject text NOT NULL,
  order_id uuid REFERENCES payment_orders (id) ON DELETE RESTRICT,
  payment_id uuid REFERENCES payments (id) ON DELETE RESTRICT,
  refund_id uuid REFERENCES refunds (id) ON DELETE RESTRICT,
  detail jsonb NOT NULL DEFAULT '{}',
  resolution text,
  resolved_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  resolved_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT finance_case_resolved CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL))
);
CREATE UNIQUE INDEX finance_case_once ON finance_cases (kind, subject);
CREATE INDEX finance_cases_open_idx ON finance_cases (created_at) WHERE status = 'OPEN';

-- Switches for things that must stay off until someone approves them.
CREATE TABLE feature_flags (
  key text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  updated_by_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
INSERT INTO feature_flags (key) VALUES ('online_payments');

-- Reviews.
ALTER TABLE reviews
  ADD COLUMN response_at timestamptz(3),
  ADD COLUMN hidden_reason text,
  -- Waiting for a person to read it, and when one last decided.
  ADD COLUMN reported_at timestamptz(3),
  ADD COLUMN decided_at timestamptz(3),
  ADD CONSTRAINT review_hidden_reason CHECK ((moderation = 'HIDDEN') = (hidden_reason IS NOT NULL));
CREATE INDEX reviews_reported_idx ON reviews (reported_at) WHERE reported_at IS NOT NULL;
CREATE TABLE review_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews (id) ON DELETE RESTRICT,
  reporter_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  reason text NOT NULL,
  note text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT review_report_once UNIQUE (review_id, reporter_id)
);

-- Complaints.
ALTER TABLE complaints
  ADD COLUMN resolved_at timestamptz(3),
  -- A guest is known only through their booking.
  ADD CONSTRAINT complaint_owner CHECK (num_nonnulls(customer_id, booking_id) >= 1);
CREATE INDEX complaints_status_idx ON complaints (status, updated_at);
CREATE INDEX complaints_business_idx ON complaints (business_id, updated_at);
CREATE INDEX complaints_customer_idx ON complaints (customer_id, created_at);
ALTER TABLE case_events ADD COLUMN by "CaseActor" NOT NULL DEFAULT 'CUSTOMER';
CREATE INDEX case_events_complaint_idx ON case_events (complaint_id, created_at);
CREATE TRIGGER case_events_append_only BEFORE UPDATE OR DELETE ON case_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- What the customer was told on joining, so that estimates can be compared with what really happened.
ALTER TABLE queue_entries
  ADD COLUMN first_low timestamptz(3),
  ADD COLUMN first_high timestamptz(3);

CREATE TABLE privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  type "PrivacyRequestType" NOT NULL,
  done_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX privacy_requests_user_idx ON privacy_requests (user_id, done_at);

-- The last sign of life of background parts: the worker, backups.
CREATE TABLE system_signals (
  key text PRIMARY KEY,
  at timestamptz(3) NOT NULL DEFAULT now(),
  data jsonb NOT NULL DEFAULT '{}'
);

-- What the business or Kramik took off the price after the visit. The price itself never changes afterwards.
ALTER TABLE bookings
  ADD COLUMN waived_minor integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT booking_waived CHECK (waived_minor BETWEEN 0 AND COALESCE(final_amount_minor, total_amount_minor));
