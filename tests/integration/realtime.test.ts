import { createDb, type Db, type LiveEvent } from '@kramik/server';
import type { BookingView, DisplayLinkView, WalkInView } from '@kramik/shared';
import { RealtimeService } from '@kramik/api';
import { queueConsumers, startWorker } from '@kramik/worker';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { config, startApi, type Client } from './helpers';
import { actAs, book, data, fixedBody, holdBody, makeShop, slotIn } from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
let url: string;
let worker: Awaited<ReturnType<typeof startWorker>>;
const sockets: Socket[] = [];
const ours = new Set<string>();
const openShop = async () => {
  const shop = await makeShop(db);
  ours.add(shop.branchId);
  return shop;
};
beforeAll(async () => {
  api = await startApi();
  db = createDb(config.DATABASE_URL);
  await api.app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${(api.app.getHttpServer().address() as AddressInfo).port}`;
  // No periodic sweep here: it would change shops that other test files are using at the same moment.
  // For the same reason it reacts only to the shops of this file, and keeps receipts of its own.
  const consumers = (redis: Parameters<typeof queueConsumers>[1]) =>
    queueConsumers(config, redis).map((c): typeof c => ({
      ...c,
      name: `test-live.${c.name}`,
      effect: async (tx, e) => {
        if (e.aggregateType === 'inbox' || ours.has(e.branchId ?? '')) await c.effect(tx, e);
      },
    }));
  worker = await startWorker(config, consumers, {
    queueName: `test-live-${randomUUID()}`,
    only: ['booking', 'branch', 'inbox'],
  });
  // Other test files run no worker, so their events are still waiting. They go first, as after any outage.
  const aggregateType = { in: ['booking', 'branch', 'inbox'] };
  const old = { createdAt: { lt: new Date() }, aggregateType, processedAt: null, deadAt: null };
  while ((await db.outboxEvent.count({ where: old })) || (await worker.queue.getWaitingCount()))
    await new Promise((r) => setTimeout(r, 250));
}, 120_000);
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await worker.queue.obliterate({ force: true });
  await worker.stop();
  await api.app.close();
  await db.$disconnect();
});
const customer = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
async function connect(cookie: string, origin = 'http://localhost:3100') {
  const s = io(url, {
    path: '/api/v1/realtime',
    addTrailingSlash: false,
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { cookie, origin },
  });
  sockets.push(s);
  const seen: LiveEvent[] = [];
  s.on('event', (e: LiveEvent) => seen.push(e));
  await new Promise<void>((ok, no) => {
    s.once('connect', () => ok());
    s.once('connect_error', no);
  });
  const watch = (t: object) => s.emitWithAck('watch', t) as Promise<{ ok: boolean; code?: string }>;
  const until = async (type: string, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
      const e = seen.find((x) => x.type === type);
      if (e) return e;
    }
    throw new Error(`no ${type}; saw ${seen.map((x) => x.type).join()}`);
  };
  return { s, seen, watch, until };
}

it('tells the customer, their family link and the shop within seconds, with nothing personal', async () => {
  const shop = await openShop();
  const [a, b, staff] = [await customer(), await customer(), await customer(shop.ownerId)];
  const mine = await book(a, holdBody(shop));
  const other = await book(b, holdBody(shop));
  const { path } = data<{ path: string }>(await a.post(`/bookings/${mine.id}/share`), 201);
  const [me, family, counter, stranger] = await Promise.all([
    connect(a.cookie),
    connect(''),
    connect(staff.cookie),
    connect(b.cookie),
  ]);
  expect(await me.watch({ kind: 'booking', id: mine.id })).toEqual({ ok: true });
  expect(await family.watch({ kind: 'shared', token: path.slice(3) })).toEqual({ ok: true });
  expect(await counter.watch({ kind: 'branch', id: shop.branchId })).toEqual({ ok: true });
  expect(await stranger.watch({ kind: 'booking', id: other.id })).toEqual({ ok: true });

  const started = Date.now();
  data(await staff.post(`/provider/bookings/${mine.id}/call`));
  const called = await me.until('booking.called');
  expect(Date.now() - started).toBeLessThan(5000);
  expect(Object.keys(called).sort()).toEqual(['aggregateId', 'at', 'eventId', 'type', 'version']);
  await Promise.all([family.until('booking.called'), counter.until('booking.called')]);
  await stranger.until('queue.updated');
  // Someone else in the queue learns only that estimates moved, never whose booking changed.
  expect(stranger.seen.some((e) => e.aggregateId === mine.id)).toBe(false);
  expect(new Set(me.seen.map((e) => e.eventId)).size).toBe(me.seen.length);
});

it('refuses other people’s bookings, other shops, guests of nothing and foreign sites', async () => {
  const shop = await openShop();
  const other = await openShop();
  const [a, b, staff] = [await customer(), await customer(), await customer(other.ownerId)];
  const mine = await book(a, holdBody(shop));
  const code = async (cookie: string, t: object) => (await (await connect(cookie)).watch(t)).code;
  expect(await code(b.cookie, { kind: 'booking', id: mine.id })).toBe('NOT_FOUND');
  expect(await code('', { kind: 'booking', id: mine.id })).toBe('UNAUTHENTICATED');
  expect(await code('kramik_at=forged', { kind: 'booking', id: mine.id })).toBe('SESSION_EXPIRED');
  expect(await code(staff.cookie, { kind: 'branch', id: shop.branchId })).toBe('NOT_FOUND');
  expect(await code(a.cookie, { kind: 'branch', id: shop.branchId })).toBe('NOT_FOUND');
  expect(await code('', { kind: 'shared', token: 'x'.repeat(43) })).toBe('NOT_FOUND');
  expect(await code(a.cookie, { kind: 'everything' })).toBe('VALIDATION_FAILED');
  await expect(connect(a.cookie, 'https://evil.example')).rejects.toThrow();
});

it('stops delivery when a session ends', async () => {
  const shop = await openShop();
  const a = await customer();
  const mine = await book(a, holdBody(shop));
  const live = await connect(a.cookie);
  expect((await live.watch({ kind: 'booking', id: mine.id })).ok).toBe(true);
  await db.authSession.updateMany({
    where: { userId: (await db.booking.findUniqueOrThrow({ where: { id: mine.id } })).customerId! },
    data: { revokedAt: new Date() },
  });

  await api.app.get(RealtimeService).recheck();
  await new Promise((r) => setTimeout(r, 200));
  expect(live.s.connected).toBe(false);
});

it('offers a freed time through the worker, without anyone asking', async () => {
  const shop = await openShop();
  const [a, b] = [await customer(), await customer()];
  const early = await book(a, fixedBody(shop, slotIn(16)));
  const late = await book(b, fixedBody(shop, slotIn(120)));
  await db.availabilityException.create({
    data: {
      branchId: shop.branchId,
      type: 'CLOSURE',
      startAt: new Date(early.scheduledEnd!),
      endAt: new Date(late.track.scheduledStart!),
    },
  });
  expect(data<BookingView>(await b.post('/waitlist', { bookingId: late.id }), 201).offer).toBeNull();
  const live = await connect(b.cookie);
  await live.watch({ kind: 'booking', id: late.id });
  data(await a.post(`/bookings/${early.id}/cancel`, { acceptedFeeMinor: 0 }));
  await live.until('offer.created');
  const { offer } = data<BookingView>(await b.get(`/bookings/${late.id}`));
  expect(offer?.startAt).toBe(early.track.scheduledStart);
});

it('links a walk-in’s phone to live updates before they claim the booking', async () => {
  const shop = await openShop();
  const staff = await customer(shop.ownerId);
  const body = { branchId: shop.branchId, serviceIds: [shop.services.cut] };
  const w = data<WalkInView>(await staff.keyed('/provider/walk-ins', body), 201);
  const phone = await connect('');
  expect((await phone.watch({ kind: 'shared', token: w.claimPath.slice(3) })).ok).toBe(true);
  data(await staff.post(`/provider/bookings/${w.bookingId}/call`));
  await phone.until('booking.called');
});

it('keeps the waiting-room screen and the inbox live, and tells neither who is who', async () => {
  const shop = await openShop();
  const [a, b, staff] = [await customer(), await customer(), await customer(shop.ownerId)];
  const mine = await book(a, holdBody(shop));
  const display = `/provider/branches/${shop.branchId}/display`;
  const link = async (enabled: boolean) =>
    data<DisplayLinkView>(await staff.post(display, { enabled }))
      .path?.split('/')
      .pop();
  const token = (await link(true))!;
  const [screen, inbox, other] = [await connect(''), await connect(a.cookie), await connect(b.cookie)];
  expect(await screen.watch({ kind: 'display', token })).toEqual({ ok: true });
  expect(await inbox.watch({ kind: 'inbox' })).toEqual({ ok: true });
  expect(await other.watch({ kind: 'inbox' })).toEqual({ ok: true });
  expect((await (await connect('')).watch({ kind: 'inbox' })).code).toBe('UNAUTHENTICATED');

  data(await staff.post(`/provider/bookings/${mine.id}/call`));
  await screen.until('queue.updated');
  const news = await inbox.until('notification.new');
  expect(Object.keys(news).sort()).toEqual(['aggregateId', 'at', 'eventId', 'type', 'version']);
  expect(JSON.stringify(screen.seen)).not.toContain(mine.id);
  expect(other.seen).toEqual([]);

  // An old link stops working for updates too.
  await link(false);
  expect((await (await connect('')).watch({ kind: 'display', token })).code).toBe('NOT_FOUND');
});
