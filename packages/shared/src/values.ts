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
export const SORTS = ['best', 'nearest', 'price', 'rating', 'name'] as const;
