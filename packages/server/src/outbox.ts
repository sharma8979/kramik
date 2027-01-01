import type { OutboxEvent, Prisma } from '@prisma/client';
import { withTx, type Db, type Tx } from './db';

export interface DomainEvent {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  branchId?: string;
  version?: number;
  payload: Prisma.InputJsonObject;
  traceId?: string;
}
/** Must be called with the same transaction that changes state. */
export const emit = (tx: Tx, event: DomainEvent) => tx.outboxEvent.create({ data: event });

/**
 * Hands committed events to `deliver`. Row locks are held during delivery so parallel dispatchers never take
 * the same row, and a crash simply rolls the claim back. Delivery is at-least-once; consumers dedupe.
 */
export async function dispatchOutbox(
  db: Db,
  deliver: (e: OutboxEvent) => Promise<void>,
  /** `only` limits a dispatcher to some aggregate types; without it, every event is taken. */
  opts: { batch?: number; maxAttempts: number; only?: string[] },
): Promise<{ delivered: number; failed: number }> {
  return withTx(db, async (tx) => {
    const ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM outbox_events
      WHERE processed_at IS NULL AND dead_at IS NULL AND available_at <= now()
        AND (${opts.only ?? null}::text[] IS NULL OR aggregate_type = ANY(${opts.only ?? null}::text[]))
      ORDER BY created_at LIMIT ${opts.batch ?? 50} FOR UPDATE SKIP LOCKED`;
    const rows = await tx.outboxEvent.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      orderBy: { createdAt: 'asc' },
    });
    // Together, not one by one: after an outage the newest change waits for all the older ones.
    const results = await Promise.allSettled(rows.map((e) => deliver(e)));
    const sent = rows.filter((_, i) => results[i]!.status === 'fulfilled').map((e) => e.id);
    if (sent.length)
      await tx.outboxEvent.updateMany({
        where: { id: { in: sent } },
        data: { processedAt: new Date(), attempts: { increment: 1 } },
      });
    for (const [i, r] of results.entries()) {
      if (r.status === 'fulfilled') continue;
      const e = rows[i]!;
      const attempts = e.attempts + 1;
      await tx.outboxEvent.update({
        where: { id: e.id },
        data: {
          attempts,
          lastError: (r.reason instanceof Error ? r.reason.message : 'unknown').slice(0, 300),
          availableAt: new Date(Date.now() + Math.min(60_000, 2 ** attempts * 250)),
          deadAt: attempts >= opts.maxAttempts ? new Date() : null,
        },
      });
    }
    return { delivered: sent.length, failed: rows.length - sent.length };
  });
}

/** Runs a consumer's database effect exactly once per event: receipt and effect commit together. */
export async function consumeOnce(
  db: Db,
  consumer: string,
  eventId: string,
  effect: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  return withTx(db, async (tx) => {
    const fresh = await tx.$executeRaw`
      INSERT INTO consumed_events (consumer, event_id) VALUES (${consumer}, ${eventId}::uuid) ON CONFLICT DO NOTHING`;
    if (!fresh) return false;
    await effect(tx);
    return true;
  });
}
