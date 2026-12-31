import { ERROR_STATUS, type ErrorCode } from '@kramik/shared';

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly extra: { fieldErrors?: Record<string, string[]>; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.status = ERROR_STATUS[code];
  }
}
export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`);
