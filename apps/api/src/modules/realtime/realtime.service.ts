import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  AppError,
  createRedis,
  digest,
  liveChannel,
  rateLimit,
  type Config,
  type Db,
  type LiveEvent,
  type LiveMessage,
  type Logger,
  type Redis,
} from '@kramik/server';
import { parse } from 'cookie';
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { observeLive, setConnections } from '../../common/metrics';
import { CONFIG, DB, LOGGER, REDIS } from '../../common/tokens';
import type { Party } from '../../common/http';
import { cookieNames } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { BookingsService } from '../bookings/bookings.service';
import { displayBranch } from '../display/display.controller';

const target = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('booking'), id: z.uuid() }),
  z.object({ kind: z.literal('branch'), id: z.uuid() }),
  z.object({ kind: z.literal('shared'), token: z.string().regex(/^[\w-]{40,60}$/) }),
  z.object({ kind: z.literal('display'), token: z.string().regex(/^[\w-]{40,60}$/) }),
  z.object({ kind: z.literal('inbox') }),
]);
type Target = z.infer<typeof target>;
interface Data {
  watching: Map<string, { target: Target; rooms: string[] }>;
}
type LiveSocket = Socket<
  { watch: (t: unknown, reply: (r: { ok: boolean; code?: string }) => void) => void; unwatch: () => void },
  { event: (e: LiveEvent) => void },
  Record<string, never>,
  Data
>;
const MAX_TARGETS = 10;
const RECHECK_MS = 60_000;

/**
 * Tells open pages that something changed. Nothing personal is ever sent, and every change still goes through the
 * REST API. Access is checked on joining and again every minute, so signing out or losing a role ends delivery.
 */
@Injectable()
export class RealtimeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private io?: Server;
  private sub?: Redis;
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly host: HttpAdapterHost,
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(LOGGER) private readonly log: Logger,
    private readonly auth: AuthService,
    private readonly access: AccessService,
    private readonly bookings: BookingsService,
  ) {}

  async onApplicationBootstrap() {
    const io = new Server(this.host.httpAdapter.getHttpServer() as HttpServer, {
      path: '/api/v1/realtime',
      addTrailingSlash: false,
      serveClient: false,
      maxHttpBufferSize: 4096,
      // Browsers do not apply CORS to WebSockets, so the origin is checked here.
      allowRequest: (req, done) => {
        const { origin } = req.headers;
        done(null, !origin || this.config.CORS_ORIGINS.includes(origin));
      },
    });
    this.io = io;
    io.on('connection', (s: LiveSocket) => {
      s.data.watching = new Map();
      setConnections(io.engine.clientsCount);
      s.on('disconnect', () => setConnections(io.engine.clientsCount));
      s.on('watch', (raw, reply) => {
        if (typeof reply !== 'function') return;
        this.watch(s, raw).then(
          () => reply({ ok: true }),
          (e: unknown) => {
            if (!(e instanceof AppError)) this.log.error({ err: String(e) }, 'live join failed');
            reply({ ok: false, code: e instanceof AppError ? e.code : 'INTERNAL' });
          },
        );
      });
      s.on('unwatch', () => this.leave(s));
    });
    this.sub = createRedis(this.config.REDIS_URL, true);
    this.sub.on('error', (e: Error) => this.log.warn({ err: e.message }, 'redis error'));
    this.sub.on('message', (_c, raw) => this.deliver(JSON.parse(raw) as LiveMessage));
    await this.sub.subscribe(liveChannel(this.config.REDIS_URL));
    this.timer = setInterval(() => void this.recheck(), RECHECK_MS);
    this.timer.unref();
  }
  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.io?.close();
    this.sub?.disconnect();
  }

  private deliver({ aggregateType, branchId, ...event }: LiveMessage) {
    const rooms =
      aggregateType === 'inbox'
        ? [`inbox:${event.aggregateId}`]
        : aggregateType === 'booking'
          ? [`booking:${event.aggregateId}`, `branch:${branchId}`]
          : [`branch:${branchId}`, `queue:${branchId}`];
    this.io?.to(rooms).emit('event', event);
    observeLive(event.at);
  }

  /** Read from the connection itself, so a page cannot claim to be someone else. */
  private async party(s: LiveSocket): Promise<Party> {
    const names = cookieNames(this.config.deployed);
    const cookies = parse(s.handshake.headers.cookie ?? '');
    const guest = cookies[names.guest];
    return cookies[names.access] === undefined && guest
      ? this.auth.authenticateGuest(guest)
      : this.auth.authenticate(cookies[names.access]);
  }
  /** Rooms this connection may join for a target; throws exactly as the REST route would. */
  private async rooms(s: LiveSocket, t: Target): Promise<string[]> {
    if (t.kind === 'shared') {
      const { bookingId } = await this.bookings.share(digest(t.token));
      return this.bookingRooms(bookingId, await this.bookings.branchOf(bookingId));
    }
    if (t.kind === 'display') return [`queue:${await displayBranch(this.db, t.token)}`];
    const p = await this.party(s);
    if (t.kind === 'inbox') {
      if ('userId' in p) return [`inbox:user:${p.userId}`];
      const all = await this.db.guestSession.findMany({
        where: { verifiedPhone: p.phone },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true },
      });
      return all.map((g) => `inbox:guest:${g.id}`);
    }
    if (t.kind === 'booking') {
      const b = await this.bookings.owned(p, t.id);
      return this.bookingRooms(b.id, b.branchId);
    }
    if (!('userId' in p)) throw new AppError('FORBIDDEN', 'Please sign in');
    await this.access.requireBranch(p.userId, t.id, 'queue.view', 'queue.view_assigned');
    return [`branch:${t.id}`];
  }
  private bookingRooms = (id: string, branchId: string) => [`booking:${id}`, `queue:${branchId}`];

  private async watch(s: LiveSocket, raw: unknown) {
    await rateLimit(this.redis, `live:${s.id}`, 60, 60);
    const parsed = target.safeParse(raw);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Unknown target');
    const t = parsed.data;
    const key = 'token' in t ? `${t.kind}:${digest(t.token)}` : 'id' in t ? `${t.kind}:${t.id}` : t.kind;
    if (s.data.watching.size >= MAX_TARGETS && !s.data.watching.has(key))
      throw new AppError('RATE_LIMITED', 'Too many live views');
    const rooms = await this.rooms(s, t);
    s.data.watching.set(key, { target: t, rooms });
    await s.join(rooms);
  }
  private leave(s: LiveSocket) {
    for (const { rooms } of s.data.watching.values()) for (const r of rooms) void s.leave(r);
    s.data.watching.clear();
  }
  /** Drops connections whose session, link or role has ended. The page renews its session and connects again. */
  async recheck() {
    const sockets = [...(this.io?.sockets.sockets.values() ?? [])] as unknown as LiveSocket[];
    for (const s of sockets)
      for (const { target: t } of [...s.data.watching.values()])
        await this.rooms(s, t).catch((e: unknown) => {
          if (e instanceof AppError) s.disconnect(true);
        });
  }
}
