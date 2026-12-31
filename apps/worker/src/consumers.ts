import {
  branchesToSweep,
  makeOffers,
  publishLive,
  sweepBranch,
  withTx,
  type Config,
  type Db,
  type Logger,
  type Redis,
} from '@kramik/server';
import type { Consumer } from './worker';

const FREES_CAPACITY = ['booking.cancelled', 'booking.rescheduled', 'booking.no_show', 'offer.closed'];

/** Reacts to committed events: tells open pages to refresh, and offers freed times to people waiting for one. */
export const queueConsumers = (config: Config, redis: Redis): Consumer[] => [
  {
    name: 'live',
    handles: (type) => /^(queue|booking|offer)\./.test(type),
    effect: async (_tx, e) => {
      if (!e.branchId) return;
      await publishLive(redis, config.REDIS_URL, {
        eventId: e.eventId,
        type: e.eventType,
        aggregateType: e.aggregateType,
        aggregateId: e.aggregateId,
        branchId: e.branchId,
        version: e.version,
        at: e.createdAt,
      });
    },
  },
  {
    name: 'offers',
    handles: (type) => FREES_CAPACITY.includes(type),
    effect: async (tx, e) => {
      if (e.branchId) await makeOffers(tx, e.branchId);
    },
  },
];

/** One pass over every branch where time alone can change something. A failure in one does not stop the others. */
export async function sweep(db: Db, config: Config, log: Logger) {
  for (const branchId of await branchesToSweep(db, config))
    await withTx(db, (tx) => sweepBranch(tx, branchId, config)).catch((e: unknown) =>
      log.error({ branchId, err: e instanceof Error ? e.message : 'unknown' }, 'branch sweep failed'),
    );
}
