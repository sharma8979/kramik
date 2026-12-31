import type { Prisma } from '@prisma/client';
import { digest } from './crypto';
import { withTx, type Db, type Tx } from './db';
import { AppError } from './errors';

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );

/**
 * Runs `fn` and stores its result in ONE transaction. Concurrent duplicates block on the unique key, then replay
 * the committed result; if the first attempt rolls back, the key vanishes with it and a retry runs cleanly.
 */
export async function idempotent<T extends Prisma.InputJsonValue>(
  db: Db,
  scope: { actor: string; operation: string; key: string; request: unknown },
  fn: (tx: Tx) => Promise<T>,
): Promise<{ result: T; replayed: boolean }> {
  const requestDigest = digest(canonical(scope.request));
  return withTx(db, async (tx) => {
    const id = { actorScope: scope.actor, operation: scope.operation, key: scope.key };
    const inserted = await tx.idempotencyKey.createMany({
      data: [{ ...id, requestDigest, expiresAt: new Date(Date.now() + 24 * 3600_000) }],
      skipDuplicates: true,
    });
    if (!inserted.count) {
      const prior = await tx.idempotencyKey.findUnique({ where: { actorScope_operation_key: id } });
      if (!prior || prior.response === null)
        throw new AppError('REQUEST_IN_PROGRESS', 'Please retry in a moment');
      if (prior.requestDigest !== requestDigest)
        throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request');
      return { result: prior.response as T, replayed: true };
    }
    const result = await fn(tx);
    await tx.idempotencyKey.update({ where: { actorScope_operation_key: id }, data: { response: result } });
    return { result, replayed: false };
  });
}
