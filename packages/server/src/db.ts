import { Prisma, PrismaClient } from '@prisma/client';

import { AppError } from './errors';

export { Prisma } from '@prisma/client';
export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;
/**
 * PostgreSQL would compile some of our short queries to machine code first, because it cannot guess how few rows
 * `branch_windows` returns. That takes many times longer than running them.
 */
export const createDb = (url: string): Db =>
  new PrismaClient({
    datasourceUrl: /[?&]options=/.test(url)
      ? url
      : `${url}${url.includes('?') ? '&' : '?'}options=-c%20jit%3Doff`,
    log: [],
  });

/** Postgres SQLSTATE behind a Prisma error, if any. */
export function sqlState(e: unknown): string | undefined {
  if (!(e instanceof Error)) return undefined;
  const meta = (e as { meta?: { code?: string } }).meta?.code;
  if (meta && /^[0-9A-Z]{5}$/.test(meta)) return meta;
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2034') return '40001';
    if (e.code === 'P2002') return '23505';
  }
  return /(?:code: "|Code: `)([0-9A-Z]{5})/.exec(e.message)?.[1];
}
export const isOverlap = (e: unknown) => sqlState(e) === '23P01';
export const isUnique = (e: unknown) => sqlState(e) === '23505';

/** The transaction could not start or finish in time. PostgreSQL has rolled it back. */
const tooSlow = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2028' || e.code === 'P2024');

/** Runs `fn` in a transaction, retrying only serialization failures and deadlocks. */
export async function withTx<T>(
  db: Db,
  fn: (tx: Tx) => Promise<T>,
  opts: { attempts?: number; isolation?: Prisma.TransactionIsolationLevel; timeoutMs?: number } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  for (let i = 1; ; i++) {
    try {
      return await db.$transaction(fn, {
        isolationLevel: opts.isolation,
        timeout: opts.timeoutMs ?? 10_000,
        maxWait: 5_000,
      });
    } catch (e) {
      if (tooSlow(e))
        throw new AppError(
          'UNAVAILABLE',
          'This took too long and was stopped. Nothing was changed. Please try again.',
        );
      if (i >= attempts || !['40001', '40P01'].includes(sqlState(e) ?? '')) throw e;
      await new Promise((r) => setTimeout(r, 2 ** i * 5 + Math.random() * 20));
    }
  }
}
