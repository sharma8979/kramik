/** Plain lists with no dependencies, so the browser can use them without loading the validators. */
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const BOOKING_MODES = ['LIVE_QUEUE', 'FIXED', 'HYBRID', 'DROP_OFF'] as const;
export const RESOURCE_TYPES = ['STAFF', 'CHAIR', 'ROOM', 'EQUIPMENT', 'BAY'] as const;
export const AVAILABILITIES = [
  'OPEN',
  'BUSY',
  'ON_BREAK',
  'RUNNING_LATE',
  'FULLY_BOOKED',
  'TEMPORARILY_CLOSED',
] as const;
export const ACCESSIBILITY = ['STEP_FREE', 'ACCESSIBLE_TOILET', 'GROUND_FLOOR', 'LIFT', 'PARKING'] as const;
export const VERIFICATION_STATUSES = [
  'DRAFT',
  'PENDING',
  'VERIFIED',
  'REJECTED',
  'REVERIFY',
  'SUSPENDED',
] as const;
export const EVIDENCE_KINDS = [
  'IDENTITY',
  'BUSINESS_PROOF',
  'ADDRESS_PROOF',
  'PROFESSIONAL_REGISTRATION',
] as const;
export const CATEGORY_STATUSES = ['ENABLED', 'PILOT_DISABLED', 'DISABLED'] as const;
export const SORTS = ['best', 'nearest', 'wait', 'fastest', 'earliest', 'price', 'rating', 'name'] as const;
/** Parts of a day for finding an appointment, as hours of the shop's own clock. */
export const DAY_PARTS = { MORNING: [0, 12], AFTERNOON: [12, 17], EVENING: [17, 24] } as const;
export type DayPart = keyof typeof DAY_PARTS;
/**
 * Assumed door-to-door speed for comparing shops: 18 km/h over 1.3 times the straight line. It is a rough guide for
 * city trips, shown as "about", and never used to decide when someone is called.
 */
export const TRAVEL = { metresPerMinute: 300, detour: 1.3 } as const;
/** "Available now": someone could start within this many minutes. */
export const SOON_MINUTES = 10;
/** What a booking itself can be. HYBRID is only a shop setting that allows the first two. */
export const BOOKABLE_MODES = ['LIVE_QUEUE', 'FIXED', 'DROP_OFF'] as const;
export const BOOKING_STATUSES = [
  'SCHEDULED',
  'WAITING',
  'CALLED',
  'IN_SERVICE',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
] as const;
export const BOOKING_SOURCES = ['ONLINE', 'GUEST', 'QR', 'WALK_IN'] as const;
export const CONFIDENCES = ['LIVE', 'LIMITED', 'STALE'] as const;
/** Why a way to book is closed right now. */
export const CLOSED_REASONS = [
  'NOT_LISTED',
  'CATEGORY_CLOSED',
  'MODE_NOT_OFFERED',
  'PAUSED',
  'FULL',
  'CLOSED',
  'NOT_OPERATING',
  'NO_QUALIFIED_RESOURCE',
  'NO_FEASIBLE_SLOT',
] as const;
export const DEFER_MINUTES = [10, 20, 30, 45, 60, 90] as const;
export const RELATIONSHIPS = ['PARENT', 'CHILD', 'PARTNER', 'RELATIVE', 'FRIEND', 'OTHER'] as const;
/** Why a service began without the customer's PIN. */
export const START_EXCEPTIONS = ['NO_PHONE', 'DEVICE_PROBLEM', 'DOWNTIME', 'CLINICAL'] as const;
export const OUTCOMES = ['DONE', 'STOPPED_EARLY'] as const;
/** Drop-off work, in the order it normally happens. */
export const JOB_STAGES = [
  'INTAKE',
  'INSPECTION',
  'QUOTED',
  'APPROVED',
  'IN_PROGRESS',
  'DELAYED',
  'READY',
  'COLLECTED',
  'CLOSED',
] as const;
export const REMINDER_MINUTES = [30, 15, 5] as const;
/** "I am here" from a phone counts within this distance of the shop. */
export const ARRIVAL_METRES = 300;
/** What a shop offers for paying online. The platform switch `online_payments` must be on as well. */
export const ONLINE_PAYMENT = ['OFF', 'OPTIONAL', 'REQUIRED'] as const;
export const SHOP_MEANS = ['CASH', 'UPI', 'CARD'] as const;
export const REFUND_REASONS = [
  'CANCELLED',
  'NO_SHOW',
  'LOWER_PRICE',
  'PAID_TWICE',
  'TIME_GONE',
  'WRONG_AMOUNT',
  'ENTERED_BY_MISTAKE',
  'GOODWILL',
  'COMPLAINT',
] as const;
/** Switches an administrator may turn on. */
export const FEATURES = ['online_payments'] as const;
/** Ideas from the business plan that are not built and not approved. Listed so nobody takes them for working. */
export const PROPOSALS = [
  'subscriptions',
  'commission',
  'promotions',
  'loyalty',
  'sponsored_places',
] as const;
export const COMPLAINT_CATEGORIES = [
  'REFUND',
  'PAYMENT',
  'SERVICE',
  'WRONG_COMPLETION',
  'NOT_SERVED',
  'WRONG_LISTING',
  'WRONG_PRICE',
  'REVIEW',
  'PRIVACY',
  'APP',
  'OTHER',
] as const;
export const COMPLAINT_STATUSES = [
  'OPEN',
  'ASSIGNED',
  'AWAITING_CUSTOMER',
  'RESOLVED',
  'APPEALED',
  'CLOSED',
] as const;
/** Reasons to report or hide a review. "Negative" is deliberately not one of them. */
export const REVIEW_FAULTS = [
  'ABUSE',
  'PRIVATE_DETAILS',
  'SPAM',
  'NOT_ABOUT_VISIT',
  'CONFLICT_OF_INTEREST',
] as const;
export const REVIEW_EDIT_DAYS = 30;
/** Below this many visits a rate or an average says too little, so it is not shown. */
export const MIN_SAMPLE = 10;
export const PLATFORM_ROLES = [
  'platform_admin',
  'verification_reviewer',
  'support_agent',
  'finance_agent',
] as const;
