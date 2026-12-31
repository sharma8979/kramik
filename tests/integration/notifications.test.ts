import {
  consumeOnce,
  createDb,
  createLogger,
  createPush,
  createRedis,
  deliverDue,
  MAX_SEND_ATTEMPTS,
  notifyOf,
  remindBranch,
  withTx,
  type Db,
  type Senders,
} from '@kramik/server';
import type { ActivityView, NoticePage, NoticeSettings } from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import { config, startApi, testPhone, type Client } from './helpers';
import {
  act,
  actAs,
  book,
  bringIn,
  code,
  data,
  fixedBody,
  holdBody,
  makeShop,
  slotIn,
  type Shop,
} from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
const redis = createRedis(config.REDIS_URL);
const log = createLogger('test', 'error');
beforeAll(async () => {
  await redis.connect();
  api = await startApi();
  db = createDb(config.DATABASE_URL);
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});
const signedIn = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
const open = async (o: Parameters<typeof makeShop>[1] = {}) => {
  const shop = await makeShop(db, o);
  return { shop, staff: await signedIn(shop.ownerId) };
};
const guest = async (phone = testPhone()) => {
  const c = api.client();
  await redis.del(`rl:otp:resend:${phone}`);
  const { challengeId } = data<{ challengeId: string }>(
    await c.post('/auth/otp/request', { phone, purpose: 'GUEST' }),
  );
  const otp = (await redis.get(`dev:sms:${phone}`))!;
  data(await c.post('/guest-sessions', { challengeId, code: otp, language: 'hi' }), 201);
  return { c, phone };
};
/** Does what the worker does with this shop's events, without a running worker. */
const settle = async (shop: Shop) => {
  const events = await db.outboxEvent.findMany({
    where: { branchId: shop.branchId, aggregateType: 'booking' },
    orderBy: { createdAt: 'asc' },
  });
  for (const { id: eventId, eventType, aggregateId, payload } of events)
    await consumeOnce(db, 'notices', eventId, (tx) =>
      notifyOf(tx, { eventId, eventType, aggregateId, payload }),
    );
};
const remind = (shop: Shop) => withTx(db, (tx) => remindBranch(tx, shop.branchId, config));
/** The push simulator decides by the address; what was sent is kept here instead of in the shared inbox. */
const recorder = () => {
  const sent: { by: 'PUSH' | 'SMS'; to: string; title: string; body: string }[] = [];
  const push = createPush(config, redis);
  const senders: Senders = {
    push: {
      ...push,
      async send(to, m) {
        const r = await push.send(to, m);
        if (r.state === 'ACCEPTED') sent.push({ by: 'PUSH', to: to.endpoint, title: m.title, body: m.body });
        return r;
      },
    },
    sms: {
      simulated: true,
      sendOtp: () => Promise.reject(new Error('not used')),
      sendText: (to, m) => {
        sent.push({ by: 'SMS', to, ...m });
        return Promise.resolve({ state: 'ACCEPTED', reference: 'test' });
      },
    },
  };
  return { sent, deliver: (shop: Shop) => deliverDue(db, senders, config, log, shop.branchId) };
};
const subscribe = async (c: Client, path = '') =>
  data<{ id: string }>(
    await c.post('/push-subscriptions', {
      endpoint: `https://push.invalid${path}/${randomUUID()}`,
      keys: { p256dh: 'x', auth: 'y' },
    }),
    201,
  ).id;
const inbox = async (c: Client) => data<NoticePage>(await c.get('/notifications'));
const settings = (c: Client, body: object) => c.patch('/notification-preferences', body);
/** Pretends the shop now expects this customer in `minutes`. */
const expectIn = (id: string, minutes: number) =>
  db.$executeRaw`UPDATE queue_entries SET estimated_start = now() + make_interval(mins => ${minutes}::int, secs => 5) WHERE booking_id = ${id}::uuid`;
const typesOf = async (id: string) =>
  (
    await db.notification.findMany({
      where: { bookingId: id, channel: 'IN_APP' },
      orderBy: { createdAt: 'asc' },
    })
  ).map((n) => n.eventType);

describe('inbox', () => {
  it('tells each person once about their own booking, however often the event arrives', async () => {
    const { shop, staff } = await open();
    const [a, b] = [await signedIn(), await signedIn()];
    const mine = await book(a, holdBody(shop));
    await book(b, holdBody(shop));
    data(await act(staff, mine.id, 'call'));
    await settle(shop);
    await db.consumedEvent.deleteMany({
      where: {
        consumer: 'notices',
        eventId: {
          in: (await db.outboxEvent.findMany({ where: { branchId: shop.branchId } })).map((e) => e.id),
        },
      },
    });
    await settle(shop);
    const page = await inbox(a);
    expect(page.items.map((n) => n.type)).toEqual(['YOUR_TURN', 'BOOKING_CONFIRMED']);
    expect(page.unread).toBe(2);
    expect(page.items[0]).toMatchObject({ bookingId: mine.id, readAt: null, sent: [] });
    expect((await inbox(b)).items.map((n) => n.type)).toEqual(['BOOKING_CONFIRMED']);
    const [first, second] = page.items;
    expect((await b.patch(`/notifications/${first!.id}/read`, {})).status).toBe(404);
    data(await a.patch(`/notifications/${first!.id}/read`, {}));
    expect(data(await a.get('/notifications/unread'))).toEqual({ unread: 1 });
    data(await a.post('/notifications/read-all'));
    expect((await inbox(a)).unread).toBe(0);
    // Pages in order, and never someone else's.
    const one = data<NoticePage>(await a.get('/notifications?limit=1'));
    const two = data<NoticePage>(await a.get(`/notifications?limit=1&cursor=${one.nextCursor}`));
    expect([one.items[0]!.id, two.items[0]!.id, two.nextCursor]).toEqual([first!.id, second!.id, null]);
    expect((await api.client().get('/notifications')).status).toBe(401);
  });

  it('follows a confirmed phone number to its next session, in the language chosen', async () => {
    const { shop, staff } = await open();
    const g = await guest();
    const b = await book(g.c, holdBody(shop));
    data(await act(staff, b.id, 'cancel', { reason: 'Power cut' }));
    await settle(shop);
    const again = await guest(g.phone);
    expect((await inbox(again.c)).items.map((n) => n.type)).toEqual(['CANCELLED', 'BOOKING_CONFIRMED']);
    const row = await db.notification.findFirstOrThrow({
      where: { bookingId: b.id, eventType: 'CANCELLED' },
    });
    expect(row.title).toBe('आपकी बुकिंग रद्द हो गई');
    // Why the shop cancelled is for the booking page, not for a lock screen.
    expect(row.body).not.toContain('Power');
    expect((await inbox((await guest()).c)).items).toEqual([]);
  });
});

describe('sending', () => {
  it('uses a device first, SMS only with consent, and nothing the person refused', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut'], ['cut'], ['cut'], ['cut']] });
    const none = await signedIn();
    const device = await signedIn();
    const sms = await signedIn();
    const both = await signedIn();
    const refused = await signedIn();
    expect(data<NoticeSettings>(await none.get('/notification-preferences'))).toMatchObject({
      sms: false,
      marketing: false,
      reminderMinutes: null,
      devices: 0,
      simulated: { push: true, sms: true },
    });
    await subscribe(device);
    data(await settings(sms, { sms: true }));
    await subscribe(both);
    data(await settings(both, { sms: true }));
    await subscribe(refused);
    data(await settings(refused, { push: false }));
    const people = [none, device, sms, both, refused];
    const { sent, deliver } = recorder();
    for (const c of people) {
      const b = await book(c, holdBody(shop));
      data(await act(staff, b.id, 'call'));
    }
    await settle(shop);
    await deliver(shop);
    // Confirming a booking oneself needs no message on the lock screen; being called does.
    expect(sent.map((m) => m.by).sort()).toEqual(['PUSH', 'PUSH', 'SMS']);
    expect(sent.every((m) => m.title === 'It is your turn')).toBe(true);
    expect((await inbox(device)).items[0]!.sent).toEqual([{ channel: 'PUSH', status: 'ATTEMPTED' }]);
    expect(await deliver(shop)).toBe(0);
    expect(sent).toHaveLength(3);
  });

  it('forgets a device that is gone, and reaches the person by SMS instead when it is urgent', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    data(await settings(c, { sms: true }));
    const id = await subscribe(c, '/gone');
    const b = await book(c, holdBody(shop));
    data(await act(staff, b.id, 'call'));
    await settle(shop);
    const { sent, deliver } = recorder();
    await deliver(shop);
    await deliver(shop);
    expect(sent.map((m) => m.by)).toEqual(['SMS']);
    expect((await db.pushSubscription.findUniqueOrThrow({ where: { id } })).revokedAt).not.toBeNull();
  });

  it('tries again with growing pauses, then gives up and tells the shop', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    await subscribe(c, '/fail');
    const b = await book(c, holdBody(shop));
    data(await act(staff, b.id, 'call'));
    await settle(shop);
    const { sent, deliver } = recorder();
    const where = { bookingId: b.id, channel: 'PUSH' as const };
    const waits: number[] = [];
    for (let i = 0; i < MAX_SEND_ATTEMPTS; i++) {
      expect(await deliver(shop)).toBe(1);
      expect(await deliver(shop)).toBe(0); // not due yet
      const n = await db.notification.findFirstOrThrow({ where });
      waits.push(n.scheduledAt.getTime() - Date.now());
      await db.notification.updateMany({ where, data: { scheduledAt: new Date() } });
    }
    expect(waits[1]!).toBeGreaterThan(waits[0]!);
    expect(waits[3]!).toBeGreaterThan(waits[2]!);
    const n = await db.notification.findFirstOrThrow({ where, include: { notificationAttempts: true } });
    expect(n).toMatchObject({ status: 'DEAD', attempts: MAX_SEND_ATTEMPTS });
    expect(n.notificationAttempts).toHaveLength(MAX_SEND_ATTEMPTS);
    expect(sent).toEqual([]);
    const { unreached } = data<ActivityView>(await staff.get(`/provider/branches/${shop.branchId}/activity`));
    expect(unreached).toEqual([{ bookingId: b.id, token: b.track.token, type: 'YOUR_TURN' }]);
    // The inbox has it all the same, and does not claim that it arrived.
    expect((await inbox(c)).items[0]).toMatchObject({
      type: 'YOUR_TURN',
      sent: [{ channel: 'PUSH', status: 'DEAD' }],
    });
  });

  it('drops a message that events have overtaken', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    await subscribe(c);
    const b = await book(c, holdBody(shop));
    data(await act(staff, b.id, 'call'));
    await settle(shop);
    data(await c.keyed(`/bookings/${b.id}/cancel`, { acceptedFeeMinor: 0 }));
    const { sent, deliver } = recorder();
    await deliver(shop);
    expect(sent).toEqual([]);
    expect(
      await db.notification.findFirstOrThrow({ where: { bookingId: b.id, channel: 'PUSH' } }),
    ).toMatchObject({
      status: 'OBSOLETE',
    });
  });

  it('sends once when two workers look at the same moment, and again after one stopped half-way', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    await subscribe(c);
    const b = await book(c, holdBody(shop));
    data(await act(staff, b.id, 'call'));
    await settle(shop);
    const { sent, deliver } = recorder();
    await Promise.all([deliver(shop), deliver(shop), deliver(shop)]);
    expect(sent).toHaveLength(1);
    await db.notification.updateMany({
      where: { bookingId: b.id, channel: 'PUSH' },
      data: { status: 'QUEUED', leaseUntil: new Date(Date.now() - 1000) },
    });
    await deliver(shop);
    expect(sent).toHaveLength(2);
  });
});

describe('devices and choices', () => {
  it('only accepts known push services, and stores the address unreadable', async () => {
    const c = await signedIn();
    for (const endpoint of ['https://evil.example/x', 'http://push.invalid/x', 'https://127.0.0.1/x'])
      expect(
        (await c.post('/push-subscriptions', { endpoint, keys: { p256dh: 'x', auth: 'y' } })).status,
      ).toBe(422);
    const id = await subscribe(c);
    const row = await db.pushSubscription.findUniqueOrThrow({ where: { id } });
    expect(JSON.stringify(row)).not.toContain('push.invalid');
    const other = await signedIn();
    expect((await other.del(`/push-subscriptions/${id}`)).status).toBe(404);
    data(await c.del(`/push-subscriptions/${id}`));
    expect(data<NoticeSettings>(await c.get('/notification-preferences')).devices).toBe(0);
  });

  it('moves a shared browser to whoever used it last', async () => {
    const [a, b] = [await signedIn(), await signedIn()];
    const body = { endpoint: `https://push.invalid/${randomUUID()}`, keys: { p256dh: 'x', auth: 'y' } };
    data(await a.post('/push-subscriptions', body), 201);
    data(await b.post('/push-subscriptions', body), 201);
    const count = async (c: Client) => data<NoticeSettings>(await c.get('/notification-preferences')).devices;
    expect([await count(a), await count(b)]).toEqual([0, 1]);
  });

  it('stops messages to a guest device when that guest signs out', async () => {
    const g = await guest();
    const id = await subscribe(g.c);
    data(await g.c.del('/guest-sessions/current'));
    expect((await db.pushSubscription.findUniqueOrThrow({ where: { id } })).revokedAt).not.toBeNull();
  });

  it('keeps offers separate from booking messages, and off for guests', async () => {
    const g = await guest();
    expect(code(await settings(g.c, { marketing: true }))).toBe('CONFLICT');
    const c = await signedIn();
    expect(data(await settings(c, { marketing: true }))).toMatchObject({ marketing: true, sms: false });
    expect((await settings(c, { reminderMinutes: [7] })).status).toBe(422);
    expect(data(await settings(c, { reminderMinutes: [5, 30, 5] }))).toMatchObject({
      reminderMinutes: [30, 5],
    });
  });
});

describe('reminders', () => {
  const booked = async (choice?: number[] | null) => {
    const { shop, staff } = await open();
    const c = await signedIn();
    if (choice !== undefined) data(await settings(c, { reminderMinutes: choice }));
    const b = await book(c, fixedBody(shop, slotIn(120)));
    await settle(shop);
    return { shop, staff, c, id: b.id };
  };

  it('reminds once, when the shop suggests, by the time expected now', async () => {
    const { shop, id } = await booked();
    await expectIn(id, 60);
    await remind(shop);
    expect(await typesOf(id)).toEqual(['BOOKING_CONFIRMED']);
    await expectIn(id, 14);
    await remind(shop);
    await remind(shop);
    await expectIn(id, 12);
    await remind(shop);
    expect(await typesOf(id)).toEqual(['BOOKING_CONFIRMED', 'REMINDER']);
  });

  it('follows the person’s own choice, including none at all', async () => {
    const early = await booked([30, 5]);
    await expectIn(early.id, 28);
    await remind(early.shop);
    await expectIn(early.id, 14);
    await remind(early.shop);
    await expectIn(early.id, 4);
    await remind(early.shop);
    expect(await typesOf(early.id)).toEqual(['BOOKING_CONFIRMED', 'REMINDER', 'REMINDER']);
    const none = await booked([]);
    await expectIn(none.id, 3);
    await remind(none.shop);
    expect(await typesOf(none.id)).toEqual(['BOOKING_CONFIRMED']);
  });

  it('says so when it gets much later, and then reminds again for the new time', async () => {
    const { shop, id } = await booked();
    await expectIn(id, 14);
    await remind(shop);
    await expectIn(id, 20); // six minutes are not worth a message
    await remind(shop);
    expect(await typesOf(id)).toEqual(['BOOKING_CONFIRMED', 'REMINDER']);
    await expectIn(id, 40);
    await remind(shop);
    await remind(shop);
    expect(await typesOf(id)).toEqual(['BOOKING_CONFIRMED', 'REMINDER', 'DELAYED']);
    await expectIn(id, 14);
    await remind(shop);
    expect(await typesOf(id)).toEqual(['BOOKING_CONFIRMED', 'REMINDER', 'DELAYED', 'REMINDER']);
  });

  it('warns before the wait after a call ends, but not someone who has arrived', async () => {
    const { shop, staff } = await open({ staff: [['cut'], ['cut']] });
    const [a, b] = [await signedIn(), await signedIn()];
    const late = await book(a, holdBody(shop));
    const here = await book(b, holdBody(shop));
    await settle(shop);
    data(await act(staff, late.id, 'call'));
    await bringIn(staff, here.id);
    await db.$executeRaw`UPDATE bookings SET grace_deadline = now() + interval '90 seconds' WHERE branch_id = ${shop.branchId}::uuid`;
    await remind(shop);
    await remind(shop);
    expect(await typesOf(late.id)).toEqual(['BOOKING_CONFIRMED', 'GRACE_ENDING']);
    expect(await typesOf(here.id)).toEqual(['BOOKING_CONFIRMED']);
  });
});
