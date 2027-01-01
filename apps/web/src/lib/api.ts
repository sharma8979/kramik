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
    headers: {
      'x-kramik-client': 'web',
      // The browser must set the multipart boundary itself.
      ...(init.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(init.body instanceof FormData ? 60_000 : 15_000),
  });
/** One refresh per page at a time; a 409 means another tab already renewed the cookies. */
const refresh = () =>
  (refreshing ??= send('/auth/refresh', { method: 'POST' })
    .then((r) => r.ok || r.status === 409)
    .finally(() => {
      refreshing = null;
    }));

async function request(path: string, init: RequestInit): Promise<Response> {
  const res = await send(path, init);
  if (res.status !== 401) return res;
  const json = (await res
    .clone()
    .json()
    .catch(() => null)) as ApiEnvelope<unknown> | null;
  const expired = json && !json.success && json.error.code === 'SESSION_EXPIRED';
  return expired && (await refresh()) ? send(path, init) : res;
}
async function unwrap<T>(res: Response): Promise<T> {
  const json = (await res.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (json?.success) return json.data;
  throw new ApiError(json ? res.status : 0, json?.error ?? {});
}
const asApiError = (e: unknown): never => {
  throw e instanceof ApiError ? e : new ApiError(0, {});
};
/**
 * Status 0 = network failure: callers must treat the outcome of a write as unknown, never as success. Repeating the
 * same write with the same `key` is safe: the server returns the first result instead of doing it twice.
 */
export const api = <T>(path: string, method = 'GET', body?: unknown, key?: string): Promise<T> =>
  request(path, {
    method,
    headers: key ? { 'idempotency-key': key } : undefined,
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  })
    .then((r) => unwrap<T>(r))
    .catch(asApiError);

/** Private files: fetched with the session, then saved by the browser. */
export async function download(path: string, name: string, method = 'GET') {
  const res = await request(path, { method }).catch(asApiError);
  if (!res.ok) await unwrap(res);
  saveFile(await res.blob(), name);
}
export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
