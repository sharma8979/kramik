import {
  branchesToSweep,
  createPush,
  createSms,
  deliverDue,
  makeOffers,
  notifyOf,
  publishLive,
  remindBranch,
  sweepBranch,
  withTx,
  type Config,
  type Db,
  type Logger,
  type Redis,
} from '@kramik/server';
import type { Consumer, Periodic } from './worker';

const FREES_CAPACITY = [
  'booking.cancelled',
  'booking.rescheduled',
  'booking.no_show',
  'offer.closed',
  'service.completed',
];
const TELLS_CUSTOMER = [
  'booking.confirmed',
  'booking.claimed',
  'booking.called',
  'booking.rescheduled',
  'booking.cancelled',
  'booking.no_show',
  'offer.created',
  'service.started',
  'service.completed',
  'job.updated',
];

/** Reacts to committed events: tells open pages to refresh, and offers freed times to people waiting for one. */
export const queueConsumers = (config: Config, redis: Redis): Consumer[] => [
  {
    name: 'live',
    handles: (type) => /^(queue|booking|offer|service|job|notification)\./.test(type),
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
  { name: 'notices', handles: (type) => TELLS_CUSTOMER.includes(type), effect: (tx, e) => notifyOf(tx, e) },
  {
    // An estimate that has just moved may make a reminder due at once.
    name: 'reminders',
    handles: (type) => type === 'queue.updated',
    effect: async (tx, e) => {
      if (e.branchId) await remindBranch(tx, e.branchId, config);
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

/** The two repeating jobs: what time alone changes, and messages that are due. */
export const periodicWork = (config: Config, redis: Redis): Periodic[] => {
  const senders = { push: createPush(config, redis), sms: createSms(config, redis) };
  return [
    { name: 'sweep', everySeconds: config.QUEUE_SWEEP_SECONDS, run: (db, log) => sweep(db, config, log) },
    {
      name: 'messages',
      everySeconds: 1,
      run: async (db, log) => {
        while (await deliverDue(db, senders, config, log));
      },
    },
  ];
};
