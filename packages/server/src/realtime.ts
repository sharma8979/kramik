import type { Redis } from 'ioredis';

/** What browsers receive: that something changed, never what. They then ask the API, which checks access again. */
export interface LiveEvent {
  eventId: string;
  type: string;
  aggregateId: string;
  version: number;
  at: string;
}
/** Only a personal message can be about no shop at all. */
export type LiveMessage = LiveEvent & { aggregateType: string; branchId: string | null };
/** Redis channels ignore the database number, so it is part of the name to keep test and development apart. */
export const liveChannel = (redisUrl: string) =>
  `kramik:live:${new URL(redisUrl).pathname.replace('/', '') || '0'}`;
export const publishLive = (redis: Redis, redisUrl: string, m: LiveMessage) =>
  redis.publish(liveChannel(redisUrl), JSON.stringify(m));
