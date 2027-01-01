import { z } from 'zod';
import { language, uuid } from './contracts';
import { branchAvailability, policyRules, pricing, resourceType, recordStatus } from './marketplace';
import {
  BOOKABLE_MODES,
  BOOKING_SOURCES,
  BOOKING_STATUSES,
  CLOSED_REASONS,
  CONFIDENCES,
  DEFER_MINUTES,
  JOB_STAGES,
  ONLINE_PAYMENT,
  OUTCOMES,
  RELATIONSHIPS,
  START_EXCEPTIONS,
} from './values';

const when = z.iso.datetime();
const instant = z.iso.datetime({ offset: true });
const paise = z.number().int().min(0);
const note = (min: number) => z.string().trim().min(min, 'Add a short reason').max(200);
export const bookableMode = z.enum(BOOKABLE_MODES);
export const bookingStatus = z.enum(BOOKING_STATUSES);
export const bookingSource = z.enum(BOOKING_SOURCES);
export const etaConfidence = z.enum(CONFIDENCES);
export const closedReason = z.enum(CLOSED_REASONS);
export const startException = z.enum(START_EXCEPTIONS);
export type StartExceptionKey = z.infer<typeof startException>;
export const outcome = z.enum(OUTCOMES);
export const jobStage = z.enum(JOB_STAGES);
export type JobStageKey = z.infer<typeof jobStage>;
export type BookingStatusKey = z.infer<typeof bookingStatus>;
export type ClosedReason = z.infer<typeof closedReason>;

const serviceIds = z
  .array(uuid)
  .min(1, 'Choose a service')
  .max(6, 'Choose at most 6 services')
  .refine((v) => new Set(v).size === v.length, 'Choose each service once');
const staffId = uuid.nullish().transform((v) => v ?? null);

/* ---------- quote and availability ---------- */
export const quoteView = z.object({
  items: z.array(
    z.object({
      serviceId: uuid,
      serviceVersionId: uuid,
      name: z.string(),
      nameHi: z.string().nullable(),
      pricing,
      durationMin: z.number().int(),
    }),
  ),
  durationMin: z.number().int(),
  durationLowMin: z.number().int(),
  durationHighMin: z.number().int(),
  requiredTypes: z.array(resourceType),
  /** For a price range this is the lowest total. `maxTotalMinor` is null when a price is only known at the shop. */
  totalMinor: paise,
  maxTotalMinor: paise.nullable(),
  estimate: z.boolean(),
  currency: z.literal('INR'),
  staffId: uuid.nullable(),
  staffName: z.string().nullable(),
});
export type QuoteView = z.infer<typeof quoteView>;
export const etaView = z.object({
  start: when,
  low: when,
  high: when,
  ahead: z.number().int(),
  confidence: z.enum(['LIVE', 'LIMITED']),
  /** When staff last worked on the queue. */
  asOf: when,
});
export type EtaView = z.infer<typeof etaView>;
export const availabilityQuery = z.object({
  serviceIds: z
    .string()
    .transform((v) => v.split(','))
    .pipe(serviceIds),
  staffId: uuid.optional(),
  date: z.iso.date().optional(),
});
export const slotView = z.object({ startAt: when, endAt: when });
export const availabilityView = z.object({
  branchId: uuid,
  today: z.iso.date(),
  date: z.iso.date(),
  lastDate: z.iso.date(),
  timezone: z.string(),
  quote: quoteView,
  policy: policyRules.pick({ graceMinutes: true, cancellation: true, holdSeconds: true }),
  live: z.object({ closed: closedReason.nullable(), eta: etaView.nullable() }),
  fixed: z.object({ closed: closedReason.nullable(), slots: z.array(slotView) }),
  /** Days on which the shop can still take something in. Null when it does not work this way. */
  dropOff: z
    .object({
      closed: closedReason.nullable(),
      days: z.array(z.object({ date: z.iso.date(), from: when, to: when, left: z.number().int() })),
    })
    .nullable(),
});
export type AvailabilityView = z.infer<typeof availabilityView>;

/* ---------- hold and booking ---------- */
export const guestSessionInput = z
  .object({
    challengeId: uuid,
    code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
    language: language.default('en'),
  })
  .strict();
export const guestView = z.object({ phoneMasked: z.string(), expiresAt: when });
export type GuestView = z.infer<typeof guestView>;
export const holdInput = z
  .object({
    branchId: uuid,
    serviceIds,
    staffId,
    mode: bookableMode,
    startAt: instant.nullish().transform((v) => v ?? null),
    /** Only for drop-off: the day it will be brought in. */
    date: z.iso
      .date()
      .nullish()
      .transform((v) => v ?? null),
    source: z.enum(['ONLINE', 'QR']).default('ONLINE'),
    rebookOfId: uuid.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine((v) => (v.mode === 'FIXED') === (v.startAt !== null), {
    path: ['startAt'],
    message: 'Choose a time for an appointment only',
  })
  .refine((v) => (v.mode === 'DROP_OFF') === (v.date !== null), {
    path: ['date'],
    message: 'Choose a day to drop off',
  });
export type HoldInput = z.output<typeof holdInput>;
const shopView = z.object({
  businessId: uuid,
  businessName: z.string(),
  isDemo: z.boolean(),
  branchId: uuid,
  branchName: z.string(),
  addressLine: z.string(),
  locality: z.string(),
  city: z.string(),
  lat: z.number(),
  lng: z.number(),
  phone: z.string().nullable(),
  timezone: z.string(),
});
export type ShopView = z.infer<typeof shopView>;
export const holdView = z.object({
  id: uuid,
  mode: bookableMode,
  startAt: when.nullable(),
  endAt: when.nullable(),
  expiresAt: when,
  /** Server clock, so the countdown does not depend on the phone's clock. */
  now: when,
  quote: quoteView,
  policy: policyRules.pick({ graceMinutes: true, cancellation: true }),
  /** What can or must be paid online now. */
  payment: z.object({ online: z.enum(ONLINE_PAYMENT), nowMinor: paise }),
  shop: shopView,
  eta: etaView.nullable(),
});
export type HoldView = z.infer<typeof holdView>;
export const attendeeInput = z
  .object({
    name: z.string().trim().min(1, 'This is required').max(60),
    relationship: z.enum(RELATIONSHIPS),
    consent: z.literal(true, { error: 'Confirm that they agreed' }),
  })
  .strict();
export const attendeeView = z.object({ id: uuid, name: z.string(), relationship: z.string().nullable() });
export type AttendeeView = z.infer<typeof attendeeView>;
export const bookingInput = z
  .object({
    holdId: uuid,
    attendeeId: uuid.nullish().transform((v) => v ?? null),
    attendee: attendeeInput.nullish().transform((v) => v ?? null),
  })
  .strict()
  .refine((v) => !(v.attendee && v.attendeeId), {
    path: ['attendee'],
    message: 'Choose a saved person or add a new one',
  });

export const bookingEventView = z.object({
  type: z.string(),
  at: when,
  by: z.enum(['CUSTOMER', 'STAFF', 'SYSTEM']),
  from: when.nullable(),
  to: when.nullable(),
});
export const trackView = z.object({
  token: z.number().int(),
  status: bookingStatus,
  mode: bookableMode,
  scheduledStart: when.nullable(),
  /** Null when there is nothing reliable to show. */
  eta: etaView.nullable(),
  /** Tokens being served or called now, as on the screen in the shop. Empty once this turn no longer waits. */
  serving: z.array(z.number().int()),
  confidence: etaConfidence,
  asOf: when.nullable(),
  availability: branchAvailability,
  /** The customer asked not to be called before this time. */
  readyAt: when.nullable(),
  calledAt: when.nullable(),
  graceDeadline: when.nullable(),
  arrived: z.boolean(),
  startedAt: when.nullable(),
  completedAt: when.nullable(),
  version: z.number().int(),
  now: when,
});
export type TrackView = z.infer<typeof trackView>;
export const offerView = z.object({ id: uuid, startAt: when, endAt: when, expiresAt: when });
export const bookingListItem = z.object({
  id: uuid,
  branchId: uuid,
  canCheckIn: z.boolean(),
  reference: z.string(),
  token: z.number().int(),
  status: bookingStatus,
  mode: bookableMode,
  businessName: z.string(),
  isDemo: z.boolean(),
  locality: z.string(),
  timezone: z.string(),
  services: z.array(z.object({ name: z.string(), nameHi: z.string().nullable() })),
  attendeeName: z.string().nullable(),
  scheduledStart: when.nullable(),
  createdAt: when,
});
export type BookingListItem = z.infer<typeof bookingListItem>;
export const bookingListQuery = z.object({
  scope: z.enum(['active', 'past']).default('active'),
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
/** Drop-off work as its customer sees it. */
export const jobView = z.object({
  /** Null until it has been handed over. */
  stage: jobStage.nullable(),
  estimatedPickup: when.nullable(),
  /** The amount agreed so far; null while a price is still open. */
  agreedMinor: paise.nullable(),
  quote: z
    .object({ id: uuid, version: z.number().int(), amountMinor: paise, description: z.string() })
    .nullable(),
  timeline: z.array(
    z.object({ stage: jobStage, at: when, note: z.string().nullable(), estimatedPickup: when.nullable() }),
  ),
});
export type JobView = z.infer<typeof jobView>;
export const bookingView = z.object({
  id: uuid,
  reference: z.string(),
  source: bookingSource,
  shop: shopView,
  quote: quoteView,
  attendee: z.object({ name: z.string(), relationship: z.string().nullable() }).nullable(),
  scheduledEnd: when.nullable(),
  track: trackView,
  payment: z.object({ method: z.enum(['PAY_AT_SHOP', 'ONLINE']), state: z.string() }),
  policy: policyRules.pick({ graceMinutes: true, cancellation: true }),
  /** What this person may do now. The server checks again on every action. */
  actions: z.object({
    cancel: z.boolean(),
    cancelFeeMinor: paise,
    reschedule: z.boolean(),
    /** After the free cancellation time, only a later time on the same day. */
    rescheduleSameDayOnly: z.boolean(),
    defer: z.boolean(),
    waitlist: z.boolean(),
    checkIn: z.boolean(),
    /** The PIN can be shown now: it is their turn, they are here, and the shop asks for one. */
    pin: z.boolean(),
  }),
  service: z.object({
    pinRequired: z.boolean(),
    /** How it began without a PIN, so the customer always knows. */
    startException: startException.nullable(),
    outcome: outcome.nullable(),
    finalAmountMinor: paise.nullable(),
  }),
  job: jobView.nullable(),
  cancelReason: z.string().nullable(),
  cancelFeeMinor: paise,
  waiting: z.object({ id: uuid }).nullable(),
  offer: offerView.nullable(),
  shared: z.boolean(),
  events: z.array(bookingEventView),
  createdAt: when,
});
export type BookingView = z.infer<typeof bookingView>;
export const cancelInput = z
  .object({ acceptedFeeMinor: paise, reason: z.string().trim().max(200).optional() })
  .strict();
export const rescheduleInput = z.object({ startAt: instant, staffId: uuid.nullable().optional() }).strict();
export const rescheduleQuery = z.object({ date: z.iso.date().optional(), staffId: uuid.optional() });
export const rescheduleView = z.object({
  today: z.iso.date(),
  date: z.iso.date(),
  lastDate: z.iso.date(),
  timezone: z.string(),
  sameDayOnly: z.boolean(),
  slots: z.array(slotView),
});
export type RescheduleView = z.infer<typeof rescheduleView>;
export const deferMinutes = z.union(DEFER_MINUTES.map((m) => z.literal(m)));
export const deferInput = z.object({ minutes: deferMinutes }).strict();
export const deferOption = z.object({ minutes: deferMinutes, eta: etaView });
export type DeferOption = z.infer<typeof deferOption>;
export const shareView = z.object({ path: z.string(), expiresAt: when });
export type ShareView = z.infer<typeof shareView>;
/** Someone else's view through a link: where it is and when, never who or what for. */
export const sharedView = z.object({
  businessName: z.string(),
  isDemo: z.boolean(),
  locality: z.string(),
  timezone: z.string(),
  track: trackView,
  claimable: z.boolean(),
});
export type SharedView = z.infer<typeof sharedView>;
export const waitlistInput = z.object({ bookingId: uuid }).strict();

/* ---------- provider operations ---------- */
export const boardQuery = z.object({ date: z.iso.date().optional() });
export const boardEntry = z.object({
  bookingId: uuid,
  reference: z.string(),
  token: z.number().int(),
  status: bookingStatus,
  mode: bookableMode,
  source: bookingSource,
  /** First name and initial, or the last digits of the phone. */
  customer: z.string(),
  services: z.array(z.string()),
  durationMin: z.number().int(),
  scheduledStart: when.nullable(),
  start: when.nullable(),
  low: when.nullable(),
  high: when.nullable(),
  end: when.nullable(),
  /** Why no time can be worked out. */
  blocked: closedReason.nullable(),
  resources: z.array(z.string()),
  preferredStaffId: uuid.nullable(),
  /** It is this customer's turn and someone is free. */
  callable: z.boolean(),
  readyAt: when.nullable(),
  arrivedAt: when.nullable(),
  calledAt: when.nullable(),
  callSeenAt: when.nullable(),
  graceDeadline: when.nullable(),
  startedAt: when.nullable(),
  /** This person may enter the PIN or finish this service. */
  canServe: z.boolean(),
  pinRequired: z.boolean(),
  /** Nobody's phone is linked, so there is no PIN to ask for. */
  noPhone: z.boolean(),
  priority: z.boolean(),
  totalMinor: paise,
  /** The final price has to be entered, because only a range or no price was agreed. */
  priceOpen: z.boolean(),
  maxTotalMinor: paise.nullable(),
});
export type BoardEntry = z.infer<typeof boardEntry>;
export const boardView = z.object({
  branch: z.object({
    id: uuid,
    name: z.string(),
    businessName: z.string(),
    isDemo: z.boolean(),
    timezone: z.string(),
    availability: branchAvailability,
    admissionsPaused: z.boolean(),
    modes: z.array(z.string()),
    bookable: closedReason.nullable(),
  }),
  canOperate: z.boolean(),
  /** May start a service without a PIN, with a reason. */
  canExcept: z.boolean(),
  /** May move someone ahead for care reasons. */
  canPrioritise: z.boolean(),
  date: z.iso.date(),
  today: z.iso.date(),
  now: when,
  version: z.number().int(),
  entries: z.array(boardEntry),
  finished: z.object({ completed: z.number().int(), cancelled: z.number().int(), noShow: z.number().int() }),
  resources: z.array(
    z.object({
      id: uuid,
      staffId: uuid.nullable(),
      name: z.string(),
      type: resourceType,
      status: recordStatus,
      working: z.boolean(),
      currentToken: z.number().int().nullable(),
      busyUntil: when.nullable(),
    }),
  ),
  services: z.array(
    z.object({ id: uuid, name: z.string(), nameHi: z.string().nullable(), durationMin: z.number().int() }),
  ),
});
export type BoardView = z.infer<typeof boardView>;
export const walkInInput = z
  .object({
    branchId: uuid,
    serviceIds,
    staffId,
    label: z
      .string()
      .trim()
      .max(40)
      .nullish()
      .transform((v) => v || null),
    /** Empty: join today's queue now. Otherwise an appointment taken by staff, for example on the phone. */
    startAt: instant.nullish().transform((v) => v ?? null),
    /** Something is being left at the counter to be worked on. */
    dropOff: z.boolean().default(false),
  })
  .strict()
  .refine((v) => !(v.dropOff && (v.startAt || v.staffId)), {
    path: ['dropOff'],
    message: 'A drop-off has no time or person',
  });
export const walkInView = z.object({
  bookingId: uuid,
  token: z.number().int(),
  /** Page to open on the customer's phone. Shown once; only its digest is stored. */
  claimPath: z.string(),
});
export type WalkInView = z.infer<typeof walkInView>;
export const staffCancelInput = z.object({ reason: note(3) }).strict();
export const staffRescheduleInput = z
  .object({
    startAt: instant,
    staffId: uuid.nullable().optional(),
    customerAgreed: z.literal(true, { error: 'Confirm that the customer agreed' }),
    reason: note(3),
  })
  .strict();
export const assignInput = z
  .object({ staffId, customerAgreed: z.boolean().default(false), reason: note(3) })
  .strict();
export const noShowInput = z
  .object({
    /** Needed when the customer's page has not confirmed that they saw the call. */
    told: z
      .enum(['PHONED', 'ANNOUNCED'])
      .nullish()
      .transform((v) => v ?? null),
  })
  .strict();
export const admissionsInput = z.object({ paused: z.boolean() }).strict();
export const calendarQuery = z.object({
  from: z.iso.date().optional(),
  days: z.coerce.number().int().min(1).max(7).default(1),
});
export const calendarView = z.object({
  now: when,
  branchId: uuid,
  timezone: z.string(),
  /** The shop's working day. It lasts until `dayEndsMin` minutes after midnight. */
  today: z.iso.date(),
  dayEndsMin: z.number().int(),
  from: z.iso.date(),
  days: z.number().int(),
  resources: z.array(z.object({ id: uuid, name: z.string(), type: resourceType, status: recordStatus })),
  working: z.array(z.object({ resourceId: uuid, startAt: when, endAt: when })),
  items: z.array(
    z.object({
      resourceId: uuid,
      kind: z.enum(['BOOKING', 'HOLD', 'TIME_OFF']),
      startAt: when,
      endAt: when,
      bookingId: uuid.nullable(),
      token: z.number().int().nullable(),
      customer: z.string().nullable(),
      status: bookingStatus.nullable(),
    }),
  ),
});
export type CalendarView = z.infer<typeof calendarView>;
