export const ERROR_STATUS = {
  VALIDATION_FAILED: 422,
  MALFORMED_REQUEST: 400,
  UNAUTHENTICATED: 401,
  SESSION_EXPIRED: 401,
  /** Signed in too long ago for something this important. */
  SIGN_IN_AGAIN: 403,
  /** People who run Kramik also enter a code from an authenticator app. */
  SECOND_STEP_REQUIRED: 403,
  PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  CSRF_REJECTED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SLOT_UNAVAILABLE: 409,
  INVALID_TRANSITION: 409,
  IDEMPOTENCY_KEY_REUSED: 409,
  REQUEST_IN_PROGRESS: 409,
  REFRESH_RACE: 409,
  EXPIRED: 410,
  OTP_INVALID: 401,
  /** The recovery code does not open any account. */
  RECOVERY_INVALID: 422,
  /** The new number already has an account that somebody uses. */
  NUMBER_IN_USE: 409,
  PIN_INVALID: 422,
  PIN_LOCKED: 429,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  UNAVAILABLE: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;
export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  fieldErrors?: Record<string, string[]>;
  retryAfterSeconds?: number;
  traceId: string;
}
export type ApiEnvelope<T> = { success: true; data: T } | { success: false; error: ApiErrorBody };
