import { z } from 'zod';
import { indianMobile, uuid } from './contracts';
import { reliabilityView } from './reports';
import {
  ACCESSIBILITY,
  AVAILABILITIES,
  BOOKING_MODES,
  CATEGORY_STATUSES,
  DAYS,
  EVIDENCE_KINDS,
  RESOURCE_TYPES,
  SORTS,
  VERIFICATION_STATUSES,
  ONLINE_PAYMENT,
} from './values';

/* ---------- shared pieces ---------- */
export type Day = (typeof DAYS)[number];
/** The latest closing: 6 am the next day. Hours past midnight count on, so 26:00 is 2 am. */
export const LATEST_CLOSE = '30:00';
const opens = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 09:30');
const closes = z
  .string()
  .regex(/^[0-3]\d:[0-5]\d$/, 'Use a 24-hour time such as 09:30')
  .refine((v) => v <= LATEST_CLOSE, 'Close by 6 am the next day at the latest');
const windows = z
  .array(z.tuple([opens, closes]))
  .max(4)
  .superRefine((list, ctx) => {
    list.forEach(([from, to], i) => {
      if (from >= to) ctx.addIssue({ code: 'custom', message: 'Closing time must be after opening time' });
      if (i > 0 && from < list[i - 1]![1])
        ctx.addIssue({ code: 'custom', message: 'Times must be in order and not overlap' });
    });
  });
const week = z
  .object({
    mon: windows,
    tue: windows,
    wed: windows,
    thu: windows,
    fri: windows,
    sat: windows,
    sun: windows,
  })
  .partial()
  .strict();
export type WeeklyHours = z.infer<typeof week>;
/** A night must be over before any day begins, or the hours after midnight would belong to two days. */
export const weeklyHours = week.superRefine((v, ctx) => {
  const all = Object.values(v).flat();
  const latest = all.reduce((max, w) => (w[1] > max ? w[1] : max), '24:00');
  const night = `${String(Number(latest.slice(0, 2)) - 24).padStart(2, '0')}${latest.slice(2)}`;
  if (all.some((w) => w[0] < night))
    ctx.addIssue({ code: 'custom', message: 'One day opens before the night before has ended' });
});

export const bookingMode = z.enum(BOOKING_MODES);
export const resourceType = z.enum(RESOURCE_TYPES);
export const recordStatus = z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']);
export const branchAvailability = z.enum(AVAILABILITIES);
export const accessibilityFeature = z.enum(ACCESSIBILITY);
export const verificationStatus = z.enum(VERIFICATION_STATUSES);
const text = (max: number) => z.string().trim().min(1, 'This is required').max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
/** Mainland India plus islands. Catches swapped or missing coordinates. */
const latitude = z.coerce.number().min(6, 'Choose a place in India').max(38, 'Choose a place in India');
const longitude = z.coerce.number().min(68, 'Choose a place in India').max(98, 'Choose a place in India');
const rupeesInPaise = z.number().int().min(0).max(100_000_000);

/* ---------- directory ---------- */
export const directorySort = z.enum(SORTS);
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
export const directoryQuery = z
  .object({
    q: z.string().trim().max(80).optional(),
    category: z.string().max(60).optional(),
    lat: latitude.optional(),
    lng: longitude.optional(),
    radiusKm: z.coerce.number().min(0.5).max(50).default(10),
    openNow: flag.default(false),
    /** A running queue says someone could start within ten minutes. */
    availableNow: flag.default(false),
    maxPriceMinor: z.coerce.number().int().min(0).optional(),
    minRating: z.coerce.number().min(1).max(5).optional(),
    mode: bookingMode.optional(),
    accessibility: accessibilityFeature.optional(),
    /** Only shops with a free appointment on this day. */
    date: z.iso.date().optional(),
    part: z.enum(['MORNING', 'AFTERNOON', 'EVENING']).optional(),
    sort: directorySort.default('best'),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    path: ['lat'],
    message: 'Send lat and lng together',
  })
  .refine((v) => (v.sort !== 'nearest' && v.sort !== 'fastest') || v.lat !== undefined, {
    path: ['sort'],
    message: 'Choose a location to sort this way',
  })
  .refine((v) => !v.part || !!v.date, { path: ['part'], message: 'Choose a day first' });
export type DirectoryQuery = z.output<typeof directoryQuery>;

const ratingSummary = z.object({ average: z.number().nullable(), count: z.number().int() });
/** The soonest a new customer could be served, taken from a queue that staff are running. */
export const waitView = z.object({
  start: z.iso.datetime(),
  low: z.iso.datetime(),
  high: z.iso.datetime(),
  /** Minutes from now by the server's clock, so a wrong clock on the phone cannot change them. */
  fromMin: z.number().int(),
  toMin: z.number().int(),
  /** Length of the service this estimate is for. */
  durationMin: z.number().int(),
  confidence: z.enum(['LIVE', 'LIMITED']),
  asOf: z.iso.datetime(),
});
export type WaitView = z.infer<typeof waitView>;
export const listingView = z.object({
  id: uuid,
  name: z.string(),
  /** Fictional demo data. The UI must label it. */
  isDemo: z.boolean(),
  category: z.object({
    slug: z.string(),
    name: z.string(),
    nameHi: z.string().nullable(),
    icon: z.string().nullable(),
  }),
  /** False while the category waits for its own checks. */
  categoryOpen: z.boolean(),
  branchId: uuid,
  locality: z.string(),
  city: z.string(),
  lat: z.number(),
  lng: z.number(),
  distanceM: z.number().int().nullable(),
  openNow: z.boolean(),
  todayHours: z.array(z.tuple([z.string(), z.string()])),
  availability: branchAvailability,
  priceFromMinor: z.number().int().nullable(),
  teamCount: z.number().int(),
  modes: z.array(bookingMode),
  rating: ratingSummary,
  photoId: uuid.nullable(),
  /** Null unless a running queue supports an estimate. Never a guess. */
  wait: waitView.nullable(),
  /** The first free appointment in the next days, or on the chosen day. Null when there is none, or none are offered. */
  earliest: z.iso.datetime().nullable(),
  timezone: z.string(),
});
export type ListingView = z.infer<typeof listingView>;
export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
export const localityView = z.object({
  locality: z.string(),
  city: z.string(),
  pinCode: z.string(),
  lat: z.number(),
  lng: z.number(),
});
export type LocalityView = z.infer<typeof localityView>;

export const pricing = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('FIXED'), priceMinor: rupeesInPaise }),
  z
    .object({ mode: z.literal('RANGE'), minPriceMinor: rupeesInPaise, maxPriceMinor: rupeesInPaise })
    .refine((v) => v.maxPriceMinor > v.minPriceMinor, {
      path: ['maxPriceMinor'],
      message: 'The highest price must be more than the lowest',
    }),
  z.object({ mode: z.literal('QUOTE') }),
]);
export type Pricing = z.infer<typeof pricing>;
export const serviceView = z.object({
  id: uuid,
  versionId: uuid,
  version: z.number().int(),
  name: z.string(),
  nameHi: z.string().nullable(),
  description: z.string().nullable(),
  status: recordStatus,
  pricing,
  durationMin: z.number().int(),
  durationLowMin: z.number().int(),
  durationHighMin: z.number().int(),
  requiredResourceTypes: z.array(resourceType),
});
export type ServiceView = z.infer<typeof serviceView>;

export const policyRules = z.object({
  bookingModes: z.array(bookingMode).min(1, 'Choose at least one way to book'),
  graceMinutes: z.number().int().min(5).max(10),
  holdSeconds: z.number().int().min(60).max(600),
  bufferMinutes: z.number().int().min(0).max(60),
  reminderMinutes: z.array(z.union([z.literal(5), z.literal(15), z.literal(30)])).min(1),
  pin: z.object({
    required: z.boolean(),
    digits: z.literal(6),
    ttlMinutes: z.number().int().min(5).max(60),
    maxAttempts: z.number().int().min(3).max(10),
    cooldownMinutes: z.number().int().min(1).max(60),
  }),
  cancellation: z.object({
    freeUntilMinutesBefore: z.number().int().min(0).max(2880),
    lateFeePercent: z.number().int().min(0).max(100),
  }),
  automaticNoShow: z.boolean(),
  /** Missing in rules saved before online payment existed: read it with `payRulesOf`. */
  payment: z
    .object({ online: z.enum(ONLINE_PAYMENT), advancePercent: z.number().int().min(10).max(100) })
    .optional(),
});
export type PolicyRules = z.infer<typeof policyRules>;
/** What a branch may change. Everything else comes from its category. */
export const branchPolicyInput = policyRules
  .pick({
    bookingModes: true,
    graceMinutes: true,
    bufferMinutes: true,
    reminderMinutes: true,
    cancellation: true,
    payment: true,
  })
  .strict();
export type BranchPolicyInput = z.infer<typeof branchPolicyInput>;

export const businessDetail = z.object({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  isDemo: z.boolean(),
  category: listingView.shape.category,
  categoryOpen: z.boolean(),
  rating: ratingSummary,
  reliability: reliabilityView,
  photos: z.array(z.object({ id: uuid, alt: z.string() })),
  branches: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      addressLine: z.string(),
      locality: z.string(),
      city: z.string(),
      pinCode: z.string(),
      lat: z.number(),
      lng: z.number(),
      contactPhone: z.string().nullable(),
      accessibility: z.array(accessibilityFeature),
      openNow: z.boolean(),
      availability: branchAvailability,
      openingRules: weeklyHours,
      closures: z.array(z.object({ startAt: z.iso.datetime(), endAt: z.iso.datetime() })),
      services: z.array(serviceView),
      team: z.array(
        z.object({
          id: uuid,
          name: z.string(),
          specialty: z.string().nullable(),
          /** What this person can do, so customers are offered only suitable people. */
          serviceIds: z.array(uuid),
        }),
      ),
      policy: policyRules.pick({ bookingModes: true, graceMinutes: true, cancellation: true }),
      /** What this branch offers right now, with the platform's switch taken into account. */
      payOnline: z.enum(ONLINE_PAYMENT),
      wait: waitView.nullable(),
      earliest: z.iso.datetime().nullable(),
      timezone: z.string(),
    }),
  ),
});
export type BusinessDetail = z.infer<typeof businessDetail>;

/* ---------- provider setup ---------- */
export const branchDetailsInput = z
  .object({
    name: text(80),
    addressLine: text(200),
    locality: text(80),
    city: text(80),
    pinCode: z
      .string()
      .trim()
      .regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code'),
    lat: latitude,
    lng: longitude,
    contactPhone: indianMobile.nullish().transform((v) => v ?? null),
  })
  .strict();
export const createBusinessInput = z
  .object({
    name: text(100),
    categorySlug: z.string().max(60),
    description: optionalText(600),
    branch: branchDetailsInput,
  })
  .strict();
export const updateBusinessInput = z
  .object({ name: text(100), description: optionalText(600) })
  .partial()
  .strict();
export const createBranchInput = branchDetailsInput.extend({ businessId: uuid }).strict();
export const updateBranchInput = branchDetailsInput
  .extend({
    openingRules: weeklyHours,
    accessibility: z.array(accessibilityFeature).max(10),
    availability: branchAvailability,
    admissionsPaused: z.boolean(),
  })
  .partial()
  .strict();
export type UpdateBranchInput = z.output<typeof updateBranchInput>;

const durations = {
  durationMin: z.number().int().min(5).max(600),
  durationLowMin: z.number().int().min(5).max(600),
  durationHighMin: z.number().int().min(5).max(600),
};
const orderedDurations = (v: { durationMin: number; durationLowMin: number; durationHighMin: number }) =>
  v.durationLowMin <= v.durationMin && v.durationMin <= v.durationHighMin;
const durationIssue = {
  path: ['durationMin'],
  message: 'The usual time must be between the shortest and longest',
};
/** Changing any of these creates a new version. Bookings keep the version they accepted. */
export const serviceTerms = z
  .object({ pricing, ...durations, requiredResourceTypes: z.array(resourceType).min(1).max(4) })
  .strict()
  .refine(orderedDurations, durationIssue);
export const createServiceInput = z
  .object({
    branchId: uuid,
    name: text(80),
    nameHi: optionalText(80),
    description: optionalText(400),
    terms: serviceTerms,
  })
  .strict();
export const updateServiceInput = z
  .object({
    name: text(80),
    nameHi: optionalText(80),
    description: optionalText(400),
    status: recordStatus,
    terms: serviceTerms,
  })
  .partial()
  .strict();
export const createStaffInput = z
  .object({
    branchId: uuid,
    displayName: text(60),
    specialty: optionalText(80),
    serviceIds: z.array(uuid).max(100),
  })
  .strict();
export const updateStaffInput = createStaffInput
  .omit({ branchId: true })
  .extend({ status: recordStatus })
  .partial()
  .strict();
export const createResourceInput = z
  .object({
    branchId: uuid,
    type: resourceType.exclude(['STAFF']),
    name: text(60),
    serviceIds: z.array(uuid).max(100),
  })
  .strict();
export const updateResourceInput = z
  .object({ name: text(60), serviceIds: z.array(uuid).max(100), status: recordStatus })
  .partial()
  .strict();
export const applyScheduleInput = z
  .object({ resourceId: uuid, from: z.iso.date(), weeks: z.number().int().min(1).max(8), hours: weeklyHours })
  .strict();
export const exceptionInput = z
  .object({
    branchId: uuid,
    resourceId: uuid.nullish().transform((v) => v ?? null),
    type: z.enum(['BREAK', 'LEAVE', 'HOLIDAY', 'BLOCKED', 'CLOSURE']),
    startAt: z.iso.datetime({ offset: true }),
    endAt: z.iso.datetime({ offset: true }),
    reason: optionalText(200),
  })
  .strict()
  .refine((v) => Date.parse(v.endAt) > Date.parse(v.startAt), {
    path: ['endAt'],
    message: 'The end must be after the start',
  })
  .refine((v) => Date.parse(v.endAt) - Date.parse(v.startAt) <= 90 * 86_400_000, {
    path: ['endAt'],
    message: 'Use at most 90 days',
  });
export const inviteInput = z
  .object({
    businessId: uuid,
    branchId: uuid.nullish().transform((v) => v ?? null),
    phone: indianMobile,
    role: z.enum(['branch_manager', 'receptionist', 'professional', 'clinical_staff']),
    staffId: uuid.nullish().transform((v) => v ?? null),
  })
  .strict();

export const evidenceKind = z.enum(EVIDENCE_KINDS);
export type EvidenceKind = z.infer<typeof evidenceKind>;
export const evidenceView = z.object({
  id: uuid,
  kind: evidenceKind,
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  createdAt: z.iso.datetime(),
});
export const checkKey = z.enum([
  'DESCRIPTION',
  'HOURS',
  'SERVICE',
  'TEAM',
  'SCHEDULE',
  'IDENTITY',
  'BUSINESS_PROOF',
  'PROFESSIONAL_REGISTRATION',
]);
export const checklist = z.array(z.object({ key: checkKey, done: z.boolean() }));
export type Checklist = z.infer<typeof checklist>;
export const providerBusinessView = z.object({
  id: uuid,
  name: z.string(),
  description: z.string().nullable(),
  category: listingView.shape.category,
  status: verificationStatus,
  /** The reviewer's latest message, when they asked for changes. */
  reviewReason: z.string().nullable(),
  underReview: z.boolean(),
  canSubmit: z.boolean(),
  checklist,
  evidence: z.array(evidenceView),
  photos: z.array(z.object({ id: uuid, alt: z.string() })),
  branches: z.array(z.object({ id: uuid, name: z.string(), locality: z.string(), active: z.boolean() })),
});
export type ProviderBusinessView = z.infer<typeof providerBusinessView>;

export const branchSetupView = z.object({
  id: uuid,
  businessId: uuid,
  businessName: z.string(),
  businessStatus: verificationStatus,
  clinical: z.boolean(),
  active: z.boolean(),
  permissions: z.array(z.string()),
  details: z.object({
    name: z.string(),
    addressLine: z.string(),
    locality: z.string(),
    city: z.string(),
    pinCode: z.string(),
    lat: z.number(),
    lng: z.number(),
    contactPhone: z.string().nullable(),
  }),
  openingRules: weeklyHours,
  accessibility: z.array(accessibilityFeature),
  availability: branchAvailability,
  admissionsPaused: z.boolean(),
  services: z.array(serviceView),
  resources: z.array(
    z.object({
      id: uuid,
      staffId: uuid.nullable(),
      type: resourceType,
      name: z.string(),
      specialty: z.string().nullable(),
      status: recordStatus,
      serviceIds: z.array(uuid),
      /** Last day with a shift, so an ending schedule is visible. */
      scheduledUntil: z.iso.datetime().nullable(),
      nextShifts: z.array(z.object({ startAt: z.iso.datetime(), endAt: z.iso.datetime() })),
    }),
  ),
  exceptions: z.array(
    z.object({
      id: uuid,
      resourceId: uuid.nullable(),
      type: z.string(),
      startAt: z.iso.datetime(),
      endAt: z.iso.datetime(),
      reason: z.string().nullable(),
    }),
  ),
  policy: z.object({ version: z.number().int(), own: z.boolean(), rules: policyRules }),
  /** The category's rules, which limit what the branch may choose. */
  policyLimits: policyRules,
  members: z.array(
    z.object({
      id: uuid,
      name: z.string().nullable(),
      phoneMasked: z.string(),
      role: z.string(),
      status: z.enum(['INVITED', 'ACTIVE']),
      branchId: uuid.nullable(),
      staffId: uuid.nullable(),
      you: z.boolean(),
    }),
  ),
});
export type BranchSetupView = z.infer<typeof branchSetupView>;
export const invitationView = z.object({
  id: uuid,
  businessName: z.string(),
  branchName: z.string().nullable(),
  role: z.string(),
});
export type InvitationView = z.infer<typeof invitationView>;

/* ---------- admin ---------- */
export const verificationListItem = z.object({
  id: uuid,
  businessId: uuid,
  businessName: z.string(),
  categoryName: z.string(),
  locality: z.string().nullable(),
  status: verificationStatus,
  submittedAt: z.iso.datetime().nullable(),
});
export type VerificationListItem = z.infer<typeof verificationListItem>;
export const verificationDetail = z.object({
  id: uuid,
  status: verificationStatus,
  submittedAt: z.iso.datetime().nullable(),
  reason: z.string().nullable(),
  clinical: z.boolean(),
  ownerName: z.string().nullable(),
  ownerPhone: z.string().nullable(),
  business: providerBusinessView,
  branches: z.array(
    branchSetupView.shape.details.extend({ id: uuid, active: z.boolean(), serviceCount: z.number().int() }),
  ),
  possibleDuplicates: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      locality: z.string(),
      distanceM: z.number().int(),
      status: verificationStatus,
    }),
  ),
});
export type VerificationDetail = z.infer<typeof verificationDetail>;
const reason = z.string().trim().min(10, 'Give a reason of at least 10 characters').max(500);
export const decisionInput = z.discriminatedUnion('decision', [
  z
    .object({
      decision: z.literal('APPROVE'),
      /** The reviewer states what they checked. All are needed, and clinics also need the credential. */
      identityChecked: z.literal(true, { error: 'Confirm that you checked identity' }),
      addressChecked: z.literal(true, { error: 'Confirm that you checked the address' }),
      credentialChecked: z.boolean().default(false),
    })
    .strict(),
  z.object({ decision: z.literal('REJECT'), reason }).strict(),
  z.object({ decision: z.literal('REQUEST_INFO'), reason }).strict(),
]);
export const businessStatusInput = z
  .object({
    action: z.enum(['SUSPEND', 'REACTIVATE']),
    reason,
    /** Also cancel what customers have booked there. Anything they paid goes back to them. */
    cancelOpen: z.boolean().default(false),
  })
  .strict();
export const businessStatusResult = z.object({
  id: uuid,
  status: verificationStatus,
  cancelled: z.number().int(),
  /** Bookings that are still open there. */
  open: z.number().int(),
});
export type BusinessStatusResult = z.infer<typeof businessStatusResult>;
export const adminBusinessView = z.object({
  id: uuid,
  name: z.string(),
  categoryName: z.string(),
  locality: z.string().nullable(),
  status: verificationStatus,
  isDemo: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type AdminBusinessView = z.infer<typeof adminBusinessView>;
export const categoryStatus = z.enum(CATEGORY_STATUSES);
export const adminCategoryView = z.object({
  id: uuid,
  parentId: uuid.nullable(),
  slug: z.string(),
  name: z.string(),
  nameHi: z.string().nullable(),
  status: categoryStatus,
  clinical: z.boolean(),
  businessCount: z.number().int(),
  policyVersion: z.number().int().nullable(),
  policy: policyRules.nullable(),
});
export type AdminCategoryView = z.infer<typeof adminCategoryView>;
export const createCategoryInput = z
  .object({
    parentId: uuid,
    slug: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens')
      .max(60),
    name: text(60),
    nameHi: optionalText(60),
  })
  .strict();
export const updateCategoryInput = z
  .object({ name: text(60), nameHi: optionalText(60), status: categoryStatus, reason })
  .partial()
  .strict()
  .refine((v) => v.status === undefined || v.reason, {
    path: ['reason'],
    message: 'Give a reason for this change',
  });
export const categoryPolicyInput = z.object({ rules: policyRules, reason }).strict();
