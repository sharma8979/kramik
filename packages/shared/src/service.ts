import { z } from 'zod';
import { bookingStatus, jobStage, outcome, startException } from './booking';
import { language, uuid } from './contracts';
import { branchAvailability } from './marketplace';
import { NOTICE_TYPES } from './notices';
import { REMINDER_MINUTES } from './values';

const when = z.iso.datetime();
const instant = z.iso.datetime({ offset: true });
const paise = z.number().int().min(0).max(100_000_000);
const note = (min: number, message = 'Add a short reason') => z.string().trim().min(min, message).max(200);
const optionalNote = z
  .string()
  .trim()
  .max(200)
  .nullish()
  .transform((v) => v || null);
const pin = z.string().regex(/^\d{6}$/, 'Enter the 6-digit PIN');

/* ---------- arrival and PIN ---------- */
/** Proof of being there: the code on the shop's screen, or where the phone is right now. The place is not stored. */
export const checkInInput = z.union([
  z.object({ code: z.string().regex(/^[\w-]{10,40}$/) }).strict(),
  z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().min(0).max(100_000),
    })
    .strict(),
]);
export type CheckInInput = z.infer<typeof checkInInput>;
export const pinView = z.object({
  /** Null while entry is locked after too many wrong tries. */
  pin: z.string().nullable(),
  expiresAt: when,
  lockedUntil: when.nullable(),
  now: when,
});
export type PinView = z.infer<typeof pinView>;
export const checkInCodeView = z.object({ path: z.string(), expiresAt: when, now: when });
export type CheckInCodeView = z.infer<typeof checkInCodeView>;

/* ---------- start and finish ---------- */
export const startInput = z.object({ pin: pin.nullish().transform((v) => v ?? null) }).strict();
export const startExceptionInput = z.object({ reason: startException, note: note(5) }).strict();
export const completeInput = z
  .object({
    outcome: outcome.default('DONE'),
    /** Needed when the agreed price was a range or "at the shop". */
    finalAmountMinor: paise.nullish().transform((v) => v ?? null),
    /** Needed when the final price is above what was agreed. */
    customerAgreed: z.boolean().default(false),
    note: optionalNote,
  })
  .strict()
  .refine((v) => v.outcome === 'DONE' || (v.note?.length ?? 0) >= 3, {
    path: ['note'],
    message: 'Add a short reason',
  });
export type CompleteInput = z.output<typeof completeInput>;
export const priorityInput = z.object({ reason: note(5) }).strict();

/* ---------- drop-off jobs ---------- */
export const jobActionInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('RECEIVE'), note: optionalNote, estimatedPickup: instant }).strict(),
  z.object({ action: z.literal('INSPECT'), note: optionalNote }).strict(),
  z
    .object({
      action: z.literal('QUOTE'),
      amountMinor: paise,
      description: note(5, 'Say what the price covers'),
    })
    .strict(),
  /** For someone without a phone: staff record that they agreed in person. */
  z.object({ action: z.literal('APPROVE'), note: note(5) }).strict(),
  z.object({ action: z.literal('START'), note: optionalNote, estimatedPickup: instant.nullish() }).strict(),
  z.object({ action: z.literal('DELAY'), note: note(3), estimatedPickup: instant }).strict(),
  z.object({ action: z.literal('RESUME'), note: optionalNote }).strict(),
  z.object({ action: z.literal('READY'), note: optionalNote }).strict(),
  /** Handed back without the work: nothing is charged. */
  z.object({ action: z.literal('RETURN'), note: note(3) }).strict(),
  z
    .object({
      action: z.literal('COLLECT'),
      pin: pin.nullish().transform((v) => v ?? null),
      exception: startException.nullish().transform((v) => v ?? null),
      note: optionalNote,
    })
    .strict(),
  z.object({ action: z.literal('CLOSE') }).strict(),
]);
export type JobActionInput = z.output<typeof jobActionInput>;
export const quoteDecisionInput = z.object({ approve: z.boolean(), amountMinor: paise }).strict();
export const jobListQuery = z.object({ scope: z.enum(['open', 'done']).default('open') });
export const jobCard = z.object({
  bookingId: uuid,
  reference: z.string(),
  token: z.number().int(),
  status: bookingStatus,
  customer: z.string(),
  noPhone: z.boolean(),
  services: z.array(z.string()),
  day: z.iso.date(),
  stage: jobStage.nullable(),
  estimatedPickup: when.nullable(),
  /** Past the promised pick-up time and not ready. */
  overdue: z.boolean(),
  note: z.string().nullable(),
  agreedMinor: paise.nullable(),
  quote: z.object({ amountMinor: paise, description: z.string() }).nullable(),
  actions: z.array(z.string()),
  updatedAt: when,
});
export type JobCard = z.infer<typeof jobCard>;
export const jobBoard = z.object({
  branch: z.object({
    id: uuid,
    name: z.string(),
    businessName: z.string(),
    isDemo: z.boolean(),
    timezone: z.string(),
    enabled: z.boolean(),
    perDay: z.number().int(),
  }),
  now: when,
  today: z.iso.date(),
  canOperate: z.boolean(),
  canExcept: z.boolean(),
  jobs: z.array(jobCard),
});
export type JobBoard = z.infer<typeof jobBoard>;
export const dropOffLimitInput = z.object({ perDay: z.number().int().min(0).max(200) }).strict();

/* ---------- lobby display ---------- */
export const displayLinkView = z.object({
  enabled: z.boolean(),
  /** Shown once, when a link is made; only its digest is stored. */
  path: z.string().nullable(),
});
export type DisplayLinkView = z.infer<typeof displayLinkView>;
/** Tokens and counters only: never a name, a phone number, a service or a PIN. */
export const displayView = z.object({
  businessName: z.string(),
  branchName: z.string(),
  isDemo: z.boolean(),
  timezone: z.string(),
  availability: branchAvailability,
  now: when,
  asOf: when.nullable(),
  stale: z.boolean(),
  version: z.number().int(),
  serving: z.array(
    z.object({ token: z.number().int(), station: z.string(), state: z.enum(['CALLED', 'IN_SERVICE']) }),
  ),
  next: z.array(z.object({ token: z.number().int(), station: z.string().nullable() })),
  upcoming: z.array(z.number().int()),
  checkIn: checkInCodeView,
});
export type DisplayView = z.infer<typeof displayView>;

/* ---------- messages ---------- */
export const noticeType = z.enum(NOTICE_TYPES);
export const noticeView = z.object({
  id: uuid,
  type: noticeType,
  data: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  bookingId: uuid.nullable(),
  createdAt: when,
  readAt: when.nullable(),
  /** Other ways this was sent. Says "sent", never "received", unless the network confirmed it. */
  sent: z.array(z.object({ channel: z.enum(['PUSH', 'SMS']), status: z.string() })),
});
export type NoticeView = z.infer<typeof noticeView>;
export const noticeQuery = z.object({
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const noticePage = z.object({
  items: z.array(noticeView),
  nextCursor: uuid.nullable(),
  unread: z.number().int(),
});
export type NoticePage = z.infer<typeof noticePage>;
const reminderMinutes = z
  .array(z.union(REMINDER_MINUTES.map((m) => z.literal(m))))
  .max(3)
  .transform((v) => [...new Set(v)].sort((a, b) => b - a));
export const noticeSettings = z.object({
  /** Null: whatever each shop suggests. An empty list: no reminders. */
  reminderMinutes: z.array(z.number().int()).nullable(),
  push: z.boolean(),
  sms: z.boolean(),
  marketing: z.boolean(),
  /** Offers and news need an account; a guest session cannot agree to them. */
  marketingAvailable: z.boolean(),
  devices: z.number().int(),
  /** Which parts only pretend to send in this environment. */
  simulated: z.object({ push: z.boolean(), sms: z.boolean() }),
  pushKey: z.string().nullable(),
});
export type NoticeSettings = z.infer<typeof noticeSettings>;
export const noticeSettingsInput = z
  .object({
    reminderMinutes: reminderMinutes.nullable(),
    push: z.boolean(),
    sms: z.boolean(),
    marketing: z.boolean(),
    language,
  })
  .partial()
  .strict();
export const pushSubscriptionInput = z
  .object({
    endpoint: z.url().max(1000),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).strict(),
  })
  .strict();
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInput>;
export const activityItem = z.object({
  id: uuid,
  at: when,
  type: z.string(),
  by: z.enum(['CUSTOMER', 'STAFF', 'SYSTEM']),
  token: z.number().int().nullable(),
  customer: z.string().nullable(),
});
export type ActivityItem = z.infer<typeof activityItem>;
export const activityView = z.object({
  items: z.array(activityItem),
  /** Messages to today's customers that could not be sent at all. Tell these people in person or by phone. */
  unreached: z.array(z.object({ bookingId: uuid, token: z.number().int(), type: noticeType })),
});
export type ActivityView = z.infer<typeof activityView>;
