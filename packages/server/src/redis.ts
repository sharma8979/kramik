import { Redis } from 'ioredis';
import { AppError } from './errors';

export type { Redis } from 'ioredis';

/** `blocking` clients (BullMQ workers) must not cap retries; request-path clients must fail fast. */
export const createRedis = (url: string, blocking = false): Redis =>
  new Redis(url, {
    maxRetriesPerRequest: blocking ? null : 2,
    enableOfflineQueue: blocking,
    connectTimeout: 5_000,
    lazyConnect: !blocking,
  });

const LUA = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}`;

/** Fixed-window limiter. Fails closed: with Redis down, abuse-sensitive routes answer 503. */
export async function rateLimit(
  redis: Redis,
  key: string,
  max: number,
  windowSeconds: number,
): Promise<void> {
  let count: number, ttl: number;
  try {
    [count, ttl] = (await redis.eval(LUA, 1, `rl:${key}`, windowSeconds * 1000)) as [number, number];
  } catch {
    throw new AppError('UNAVAILABLE', 'Please try again shortly');
  }
  if (count > max)
    throw new AppError('RATE_LIMITED', 'Too many attempts. Please wait and try again.', {
      retryAfterSeconds: Math.max(1, Math.ceil(ttl / 1000)),
    });
}
