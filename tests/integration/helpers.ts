import { createApp } from '@kramik/api';
import { type createRedis, devSmsKey, loadConfig, type Db } from '@kramik/server';
import { randomInt, randomUUID } from 'node:crypto';
type Redis = ReturnType<typeof createRedis>;
type App = Awaited<ReturnType<typeof createApp>>;
import request from 'supertest';

export const config = loadConfig();
export const testPhone = () => `+91${7000000000 + randomInt(900000000)}`;
export async function startApi() {
  const app: App = await createApp(config);
  await app.init();
  return { app, client: () => new Client(app) };
}
/** Browser-like client: own cookie jar, own IP (so per-IP limits do not couple tests). */
export class Client {
  readonly agent;
  readonly ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`;
  constructor(app: App) {
    this.agent = request.agent(app.getHttpServer());
  }
  /** Set by tests that open a session directly. */
  cookie = '';
  private send(m: 'get' | 'post' | 'patch' | 'delete', path: string) {
    const r = this.agent[m](`/api/v1${path}`).set('x-kramik-client', 'test').set('x-forwarded-for', this.ip);
    return this.cookie ? r.set('cookie', this.cookie) : r;
  }
  get = (p: string) => this.send('get', p);
  post = (p: string, body: object = {}) => this.send('post', p).send(body);
  /** POST with an Idempotency-Key; a new one unless given. */
  keyed = (p: string, body: object = {}, key: string = randomUUID()) =>
    this.send('post', p).set('idempotency-key', key).send(body);
  patch = (p: string, body: object) => this.send('patch', p).send(body);
  del = (p: string) => this.send('delete', p);
  upload = (p: string, fields: Record<string, string>, file: Buffer, name = 'file.pdf') =>
    this.send('post', p).field(fields).attach('file', file, name);
  async challenge(phone: string, redis: Redis, purpose = 'LOGIN') {
    const res = await this.post('/auth/otp/request', { phone, purpose });
    if (res.status !== 200) throw new Error(`otp request ${res.status} ${res.text}`);
    return {
      id: (res.body as { data: { challengeId: string } }).data.challengeId,
      code: (await redis.get(devSmsKey(phone)))!,
      raw: res.text,
    };
  }
  async signIn(phone: string, redis: Redis) {
    const c = await this.challenge(phone, redis);
    const res = await this.post('/auth/otp/verify', { challengeId: c.id, code: c.code });
    if (res.status !== 200) throw new Error(`verify ${res.status} ${res.text}`);
    return res;
  }
}
export const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
export const userId = async (db: Db, phone: string) =>
  (await db.user.findUniqueOrThrow({ where: { phone } })).id;
