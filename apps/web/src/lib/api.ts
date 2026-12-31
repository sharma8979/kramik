import type { ApiEnvelope, ApiErrorBody } from '@kramik/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: Partial<ApiErrorBody>,
  ) {
    super(body.message ?? '');
  }
}
let refreshing: Promise<boolean> | null = null;
const send = (path: string, init: RequestInit) =>
  fetch(`/api/v1${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-kramik-client': 'web' },
    signal: AbortSignal.timeout(15_000),
  });
/** One refresh per page at a time; a 409 means another tab already renewed the cookies. */
const refresh = () =>
  (refreshing ??= send('/auth/refresh', { method: 'POST' })
    .then((r) => r.ok || r.status === 409)
    .finally(() => {
      refreshing = null;
    }));

/** Status 0 = network failure: callers must treat the outcome of a write as unknown, never as success. */
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const init: RequestInit = { method, body: body === undefined ? undefined : JSON.stringify(body) };
  try {
    let res = await send(path, init);
    let json = (await res.json().catch(() => null)) as ApiEnvelope<T> | null;
    if (
      res.status === 401 &&
      json &&
      !json.success &&
      json.error.code === 'SESSION_EXPIRED' &&
      (await refresh())
    ) {
      res = await send(path, init);
      json = (await res.json().catch(() => null)) as ApiEnvelope<T> | null;
    }
    if (json?.success) return json.data;
    throw new ApiError(json ? res.status : 0, json?.error ?? {});
  } catch (e) {
    throw e instanceof ApiError ? e : new ApiError(0, {});
  }
}
