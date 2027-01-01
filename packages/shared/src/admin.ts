import { z } from 'zod';
import { bookableMode, bookingSource, bookingStatus } from './booking';
import { indianMobile, uuid } from './contracts';
import { moneyView, paymentRow, refundRow } from './money';
import { FEATURES, PLATFORM_ROLES, PROPOSALS } from './values';

const when = z.iso.datetime();
const count = z.number().int();
const paise = z.number().int();
const reason = z.string().trim().min(5, 'Add a short reason').max(300);
export const reasonInput = z.object({ reason }).strict();

/* ---------- overview ---------- */
export const overviewQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(14) });
export const alertView = z.object({
  key: z.enum([
    'WORKER_SILENT',
    'QUEUE_WORK_LATE',
    'STALE_QUEUES',
    'MESSAGES_FAILED',
    'MONEY_CASES',
    'REFUNDS_FAILED',
    'CASES_WAITING',
    'VERIFICATION_WAITING',
    'REVIEWS_REPORTED',
    'NO_BACKUP',
  ]),
  n: count,
  since: when.nullable(),
});
export type AlertView = z.infer<typeof alertView>;
export const adminOverview = z.object({
  now: when,
  days: count,
  /** Demo shops are counted apart, so example data never looks like business. */
  demoIncluded: z.boolean(),
  totals: z.object({
    customers: count,
    newCustomers: count,
    businesses: count,
    pending: count,
    suspended: count,
    openQueues: count,
    waitingNow: count,
    inServiceNow: count,
  }),
  bookings: z.array(
    z.object({ date: z.iso.date(), completed: count, cancelled: count, noShow: count, open: count }),
  ),
  sources: z.array(z.object({ source: bookingSource, n: count })),
  categories: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      nameHi: z.string().nullable(),
      businesses: count,
      bookings: count,
    }),
  ),
  messages: z.object({ sent: count, delivered: count, failed: count }),
  alerts: z.array(alertView),
});
export type AdminOverview = z.infer<typeof adminOverview>;

/* ---------- bookings ---------- */
export const adminBookingQuery = z.object({
  q: z.string().trim().max(80).optional(),
  status: bookingStatus.optional(),
  businessId: uuid.optional(),
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const adminBookingRow = z.object({
  id: uuid,
  reference: z.string(),
  token: count,
  status: bookingStatus,
  mode: bookableMode,
  source: bookingSource,
  businessId: uuid,
  businessName: z.string(),
  branchName: z.string(),
  isDemo: z.boolean(),
  timezone: z.string(),
  customer: z.string(),
  createdAt: when,
  scheduledStart: when.nullable(),
});
export type AdminBookingRow = z.infer<typeof adminBookingRow>;
export const adminBooking = adminBookingRow.extend({
  startedAt: when.nullable(),
  endedAt: when.nullable(),
  cancelReason: z.string().nullable(),
  events: z.array(z.object({ type: z.string(), by: z.string(), at: when })),
  money: moneyView.nullable(),
  canCancel: z.boolean(),
});
export type AdminBooking = z.infer<typeof adminBooking>;

/* ---------- people ---------- */
export const customerQuery = z.object({
  q: z.string().trim().max(80).default(''),
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const customerRow = z.object({
  id: uuid,
  name: z.string().nullable(),
  phoneMasked: z.string().nullable(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'DELETED']),
  createdAt: when,
  bookings: count,
  noShows: count,
  worksAt: count,
});
export type CustomerRow = z.infer<typeof customerRow>;
export const platformStaffInput = z.object({ phone: indianMobile, role: z.enum(PLATFORM_ROLES) }).strict();
export const platformStaffRow = z.object({
  id: uuid,
  name: z.string().nullable(),
  phoneMasked: z.string().nullable(),
  role: z.enum(PLATFORM_ROLES),
  me: z.boolean(),
  since: when,
  /** Whether an authenticator app is set up. */
  secondStep: z.boolean(),
});
export type PlatformStaffRow = z.infer<typeof platformStaffRow>;
export const transferInput = z.object({ phone: indianMobile, reason }).strict();

/* ---------- money ---------- */
export const financeCaseView = z.object({
  id: uuid,
  kind: z.enum(['LATE_PAYMENT', 'DUPLICATE_PAYMENT', 'AMOUNT_MISMATCH', 'UNKNOWN_ORDER', 'REFUND_FAILED']),
  status: z.enum(['OPEN', 'RESOLVED']),
  createdAt: when,
  bookingId: uuid.nullable(),
  bookingReference: z.string().nullable(),
  businessName: z.string().nullable(),
  amountMinor: paise.nullable(),
  refundId: uuid.nullable(),
  canRetry: z.boolean(),
  resolution: z.string().nullable(),
});
export type FinanceCaseView = z.infer<typeof financeCaseView>;
const rowOf = <T extends z.ZodRawShape>(row: z.ZodObject<T>) =>
  row.extend({ businessName: z.string(), isDemo: z.boolean() });
export const adminFinance = z.object({
  now: when,
  from: z.iso.date(),
  to: z.iso.date(),
  onlineOn: z.boolean(),
  simulated: z.boolean(),
  totals: z.object({
    onlineMinor: paise,
    atShopMinor: paise,
    refundedMinor: paise,
    refundPendingMinor: paise,
    unsettledMinor: paise,
    openOrders: count,
  }),
  cases: z.array(financeCaseView),
  payments: z.array(rowOf(paymentRow)),
  refunds: z.array(rowOf(refundRow)),
  events: z.array(z.object({ id: uuid, at: when, type: z.string(), outcome: z.string().nullable() })),
  limit: count,
});
export type AdminFinance = z.infer<typeof adminFinance>;

/* ---------- switches ---------- */
export const featureKey = z.enum(FEATURES);
export type FeatureKey = z.infer<typeof featureKey>;
export const flagInput = z.object({ enabled: z.boolean(), reason }).strict();
export const flagsView = z.object({
  features: z.array(
    z.object({
      key: featureKey,
      enabled: z.boolean(),
      /** Only the stand-in payment company is connected. */
      simulated: z.boolean(),
      updatedAt: when,
    }),
  ),
  proposals: z.array(z.enum(PROPOSALS)),
});
export type FlagsView = z.infer<typeof flagsView>;

/* ---------- health ---------- */
export const healthView = z.object({
  now: when,
  parts: z.array(
    z.object({
      key: z.enum(['DATABASE', 'REDIS', 'WORKER', 'STORAGE', 'BACKUP']),
      ok: z.boolean().nullable(),
      ms: count.nullable(),
      lastSeen: when.nullable(),
    }),
  ),
  adapters: z.object({ sms: z.string(), push: z.string(), payments: z.string(), storage: z.string() }),
  outbox: z.object({ waiting: count, oldestSeconds: count, dead: count }),
  messages: z.object({ queued: count, failed: count, dead: count }),
  queues: z.object({ open: count, stale: count }),
  requests: z.object({
    perMinute: z.number(),
    errorPercent: z.number(),
    p95Ms: count.nullable(),
    since: when,
  }),
});
export type HealthView = z.infer<typeof healthView>;

/* ---------- unusual activity ---------- */
export const riskSignal = z.object({
  kind: z.enum(['MANY_NO_SHOWS', 'MANY_CANCELLATIONS', 'NO_PIN_STARTS', 'FAST_COMPLETIONS', 'REVIEW_BURST']),
  subject: z.string(),
  businessId: uuid.nullable(),
  customerId: uuid.nullable(),
  n: count,
  of: count.nullable(),
});
export type RiskSignal = z.infer<typeof riskSignal>;

/* ---------- second sign-in step, for people who run Kramik ---------- */
export const secondStepInput = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6 digits') }).strict();
/** The key is shown once, during set-up. */
export const secondStepSetup = z.object({ secret: z.string(), uri: z.string() });
export type SecondStepSetup = z.infer<typeof secondStepSetup>;
export const secondStepView = z.object({
  /** False for everyone who does not run Kramik; nothing is asked from them. */
  staff: z.boolean(),
  required: z.boolean(),
  on: z.boolean(),
  /** Entered in this session, not long ago. */
  passed: z.boolean(),
});
export type SecondStepView = z.infer<typeof secondStepView>;
