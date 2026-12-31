import {
  consumeOnce,
  createDb,
  createLogger,
  createRedis,
  dispatchOutbox,
  type Config,
  type Db,
  type Logger,
  type Redis,
  type Tx,
} from '@kramik/server';
import { Queue, Worker } from 'bullmq';

/** Snapshots explain recent estimates; bookings and events are the lasting record. */
const SNAPSHOT_DAYS = 2;

export interface EventJob {
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  branchId: string | null;
  version: number;
  createdAt: string;
  payload: unknown;
}
/** Database effect of an event; runs once per event id. */
export type Consumer = {
  name: string;
  handles: (type: string) => boolean;
  effect: (tx: Tx, job: EventJob) => Promise<void>;
};

/** Repeating work. One piece never runs twice at once in this process. */
export interface Periodic {
  name: string;
  everySeconds: number;
  run: (db: Db, log: Logger) => Promise<void>;
}
export interface WorkerOptions {
  queueName?: string;
  periodic?: (redis: Redis) => Periodic[];
  /** Limits this worker to some aggregate types. Tests use it to stay out of each other's way. */
  only?: string[];
}
/** `makeConsumers` receives the worker's Redis connection. */
export async function startWorker(
  config: Config,
  makeConsumers: Consumer[] | ((redis: Redis) => Consumer[]) = [],
  { queueName = 'domain-events', periodic, only }: WorkerOptions = {},
) {
  const db = createDb(config.DATABASE_URL);
  const log = createLogger('worker', config.LOG_LEVEL);
  const producer = createRedis(config.REDIS_URL, true);
  const consumers = typeof makeConsumers === 'function' ? makeConsumers(producer) : makeConsumers;
  const blocking = createRedis(config.REDIS_URL, true);
  for (const r of [producer, blocking])
    r.on('error', (e: Error) => log.warn({ err: e.message }, 'redis error'));
  const queue = new Queue<EventJob>(queueName, { connection: producer });
  const worker = new Worker<EventJob>(
    queueName,
    async (job) => {
      for (const c of consumers)
        if (c.handles(job.data.eventType))
          await consumeOnce(db, c.name, job.data.eventId, (tx) => c.effect(tx, job.data));
    },
    { connection: blocking, concurrency: 5 },
  );
  worker.on('failed', (job, e) =>
    log.error(
      { eventId: job?.data.eventId, attempts: job?.attemptsMade, err: e.message },
      'event consumer failed',
    ),
  );

  let stopping = false;
  let lastSweep = 0;
  const loop = (async () => {
    while (!stopping) {
      let delivered = 0;
      try {
        ({ delivered } = await dispatchOutbox(
          db,
          async (e) => {
            await queue.add(
              e.eventType,
              {
                eventId: e.id,
                eventType: e.eventType,
                aggregateType: e.aggregateType,
                aggregateId: e.aggregateId,
                branchId: e.branchId,
                version: e.version,
                createdAt: e.createdAt.toISOString(),
                payload: e.payload,
              },
              // jobId dedupes a re-dispatch after a crash; exhausted jobs stay in the failed set as the dead-letter queue.
              {
                jobId: e.id,
                attempts: 8,
                backoff: { type: 'exponential', delay: 500 },
                removeOnComplete: { age: 86_400, count: 5_000 },
                removeOnFail: false,
              },
            );
          },
          { maxAttempts: config.OUTBOX_MAX_ATTEMPTS, only },
        ));
        if (Date.now() - lastSweep > 60_000) {
          lastSweep = Date.now();
          await db.idempotencyKey.deleteMany({ where: { expiresAt: { lt: new Date() } } });
          await db.queueSnapshot.deleteMany({
            where: { calculatedAt: { lt: new Date(Date.now() - SNAPSHOT_DAYS * 86_400_000) } },
          });
        }
      } catch (e) {
        log.error({ err: e instanceof Error ? e.message : 'unknown' }, 'outbox dispatch failed');
      }
      if (!delivered) await new Promise((r) => setTimeout(r, config.OUTBOX_POLL_MS));
    }
  })();
  const chores = (periodic?.(producer) ?? []).map(async ({ name, everySeconds, run }) => {
    while (!stopping) {
      await run(db, log).catch((e: unknown) =>
        log.error({ job: name, err: e instanceof Error ? e.message : 'unknown' }, 'periodic work failed'),
      );
      for (let i = 0; i < everySeconds * 4 && !stopping; i++) await new Promise((r) => setTimeout(r, 250));
    }
  });
  log.info({ consumers: consumers.map((c) => c.name) }, 'worker started');
  return {
    queue,
    async stop() {
      stopping = true;
      await Promise.all([loop, ...chores]);
      await worker.close();
      await queue.close();
      producer.disconnect();
      blocking.disconnect();
      await db.$disconnect();
    },
  };
}
export * from './consumers';
