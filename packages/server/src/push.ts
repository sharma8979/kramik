import type { Redis } from 'ioredis';
import webpush from 'web-push';
import type { Config } from './config';
import { randomToken } from './crypto';

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
/** "ACCEPTED" only means the push service took it. No push service confirms that a phone showed it. */
export type SendResult =
  { state: 'ACCEPTED'; reference: string } | { state: 'RETRY'; code: string } | { state: 'GONE' };
export interface PushAdapter {
  simulated: boolean;
  /** What the browser needs to subscribe. */
  publicKey: string | null;
  allows(endpoint: string): boolean;
  send(to: PushTarget, message: { title: string; body: string; url: string }): Promise<SendResult>;
}
const HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[\w-]+\.notify\.windows\.com$/,
];
/** Browsers name the address to call, so only the known push services are ever contacted. */
export function isPushService(endpoint: string) {
  const u = URL.canParse(endpoint) ? new URL(endpoint) : null;
  return !!u && u.protocol === 'https:' && !u.port && !u.username && HOSTS.some((h) => h.test(u.hostname));
}

const DEV_KEY = 'dev:messages';
export interface DevMessage {
  channel: 'PUSH' | 'SMS';
  to: string;
  title: string;
  body: string;
  at: string;
}
/** The simulated outbox: messages that would have been sent, newest first. */
export async function devPark(redis: Redis, m: Omit<DevMessage, 'at'>) {
  await redis.lpush(DEV_KEY, JSON.stringify({ ...m, at: new Date().toISOString() } satisfies DevMessage));
  await redis.ltrim(DEV_KEY, 0, 99);
  return `simulated-${randomToken().slice(0, 12)}`;
}
export const devMessages = async (redis: Redis) =>
  (await redis.lrange(DEV_KEY, 0, 49)).map((x) => JSON.parse(x) as DevMessage);
/** Reserved for examples by RFC 2606, so it can never reach a real service. */
export const DEV_PUSH_HOST = 'push.invalid';

export function createPush(config: Config, redis: Redis): PushAdapter {
  if (config.PUSH_ADAPTER === 'dev') {
    if (config.deployed) throw new Error('The push simulator cannot run in a deployed environment');
    return {
      simulated: true,
      publicKey: null,
      allows: (e) => URL.canParse(e) && new URL(e).origin === `https://${DEV_PUSH_HOST}`,
      async send(to, m) {
        const { pathname } = new URL(to.endpoint);
        if (pathname.startsWith('/gone')) return { state: 'GONE' };
        if (pathname.startsWith('/fail')) return { state: 'RETRY', code: 'SIMULATED_FAILURE' };
        return {
          state: 'ACCEPTED',
          reference: await devPark(redis, {
            channel: 'PUSH',
            to: 'this browser',
            title: m.title,
            body: m.body,
          }),
        };
      },
    };
  }
  const vapidDetails = {
    subject: config.APP_URL,
    publicKey: config.VAPID_PUBLIC_KEY!,
    privateKey: config.VAPID_PRIVATE_KEY!,
  };
  return {
    simulated: false,
    publicKey: vapidDetails.publicKey,
    allows: isPushService,
    async send(to, m) {
      try {
        // A turn call that arrives an hour late is worse than none.
        const r = await webpush.sendNotification(to, JSON.stringify(m), {
          vapidDetails,
          TTL: 600,
          urgency: 'high',
          timeout: 10_000,
        });
        return { state: 'ACCEPTED', reference: r.headers.location?.slice(-60) ?? `status-${r.statusCode}` };
      } catch (e) {
        const status = e instanceof webpush.WebPushError ? e.statusCode : 0;
        return status === 404 || status === 410
          ? { state: 'GONE' }
          : { state: 'RETRY', code: status ? `HTTP_${status}` : 'NETWORK' };
      }
    },
  };
}
