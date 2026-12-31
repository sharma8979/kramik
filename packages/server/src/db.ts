import { Prisma, PrismaClient } from '@prisma/client';

export { Prisma } from '@prisma/client';
export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;
export const createDb = (url: string): Db => new PrismaClient({ datasourceUrl: url, log: [] });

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

/** Runs `fn` in a transaction, retrying only serialization failures and deadlocks. */
export async function withTx<T>(
  db: Db,
  fn: (tx: Tx) => Promise<T>,
  opts: { attempts?: number; isolation?: Prisma.TransactionIsolationLevel } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  for (let i = 1; ; i++) {
    try {
      return await db.$transaction(fn, { isolationLevel: opts.isolation, timeout: 10_000, maxWait: 5_000 });
    } catch (e) {
      if (i >= attempts || !['40001', '40P01'].includes(sqlState(e) ?? '')) throw e;
      await new Promise((r) => setTimeout(r, 2 ** i * 5 + Math.random() * 20));
    }
  }
}
