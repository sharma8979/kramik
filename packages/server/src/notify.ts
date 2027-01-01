import { DELAY_MINUTES, dueReminder } from '@kramik/domain';
import { noticeText, reachOf, type NoticeData, type NoticeType } from '@kramik/shared';
import type { NotificationChannel, Prisma } from '@prisma/client';
import { digest, seal, unseal } from './crypto';
import { withTx, type Db, type Tx } from './db';
import type { Logger } from './logger';
import { emit } from './outbox';
import type { PushAdapter, PushTarget, SendResult } from './push';
import { boardConfidence } from './queue';
import type { SmsAdapter } from './sms';
import type { Owner } from './steps';

const MINUTE = 60_000;
/** A person's stored reminder choice that means "whatever the shop suggests". */
export const SHOP_REMINDERS = 0;
const DEVICES = { where: { revokedAt: null } };
const PERSON = { notificationPreferences: true, pushSubscriptions: DEVICES } satisfies Prisma.UserInclude;
const GUEST = { linkedUser: { include: PERSON } } satisfies Prisma.GuestSessionInclude;
const SHOP = { business: { include: { category: true } } } satisfies Prisma.BranchInclude;
const BOOKING = {
  queueEntry: true,
  branch: { include: SHOP },
  customer: { include: PERSON },
  guestSession: { include: GUEST },
} satisfies Prisma.BookingInclude;
type Loaded = Prisma.BookingGetPayload<{ include: typeof BOOKING }>;
type Person = NonNullable<Awaited<ReturnType<typeof recipient>>>;

/** Who is told, and what they agreed to. Null for a walk-in nobody has linked to a phone. */
async function recipient(db: Db | Tx, b: Pick<Loaded, 'customer' | 'guestSession'>) {
  const user = b.customer ?? b.guestSession?.linkedUser;
  if (user) {
    const allowed = (c: NotificationChannel) =>
      user.notificationPreferences.find((p) => p.channel === c)?.transactional ?? 'UNSET';
    return {
      owner: { recipientUserId: user.id },
      inbox: `user:${user.id}`,
      language: user.language === 'hi' ? ('hi' as const) : ('en' as const),
      phone: user.phone,
      devices: user.pushSubscriptions,
      push: allowed('PUSH') !== 'DENIED',
      sms: allowed('SMS') === 'GRANTED',
      reminders: user.reminderMinutes,
    };
  }
  const g = b.guestSession;
  return g
    ? {
        owner: { guestSessionId: g.id },
        inbox: `guest:${g.id}`,
        language: g.language === 'hi' ? ('hi' as const) : ('en' as const),
        phone: g.verifiedPhone,
        // Verifying the same number again makes a new session, so devices belong to the number.
        devices: await db.pushSubscription.findMany({
          where: { revokedAt: null, guestSession: { verifiedPhone: g.verifiedPhone } },
        }),
        push: true,
        sms: g.smsConsent === 'GRANTED',
        reminders: g.reminderMinutes,
      }
    : null;
}
const channelsFor = (r: Person, type: NoticeType, quiet: boolean): NotificationChannel[] => {
  const reach = quiet ? 'app' : reachOf(type);
  if (reach === 'app') return [];
  if (r.push && r.devices.length) return ['PUSH'];
  return reach === 'urgent' && r.sms && r.phone ? ['SMS'] : [];
};

interface Notice {
  type: NoticeType;
  key: string;
  data?: NoticeData;
  generation?: number;
  /** The person did this themselves, so it only goes to the inbox. */
  quiet?: boolean;
}
const aboutShop = (b: Loaded['branch']): NoticeData => ({
  shop: b.business.name,
  discreet: b.business.category.requiresClinicalVerification ? 1 : null,
  timezone: b.timezone,
});
/**
 * Puts a message in the person's inbox and queues it for the ways they agreed to. `key` names the occasion: the same
 * occasion never produces a second message, however often its event arrives.
 */
export async function notify(tx: Tx, o: Notice & { bookingId: string }): Promise<boolean> {
  const b = await tx.booking.findUnique({ where: { id: o.bookingId }, include: BOOKING });
  const r = b && (await recipient(tx, b));
  if (!b || !r) return false;
  const about = { ...aboutShop(b.branch), reference: b.reference, token: b.queueEntry!.tokenNumber };
  return post(tx, r, { ...o, branchId: b.branchId, data: { ...about, ...o.data } });
}
/** For things that are not about one booking: a payment that came too late, or an answer to a request. */
export async function notifyOwner(
  tx: Tx,
  o: Notice & { owner: Owner; branchId: string | null },
): Promise<boolean> {
  const id = 'customerId' in o.owner ? o.owner.customerId : o.owner.guestSessionId;
  const r = await recipient(
    tx,
    'customerId' in o.owner
      ? { customer: await tx.user.findUnique({ where: { id }, include: PERSON }), guestSession: null }
      : { customer: null, guestSession: await tx.guestSession.findUnique({ where: { id }, include: GUEST }) },
  );
  if (!r) return false;
  const branch = o.branchId && (await tx.branch.findUnique({ where: { id: o.branchId }, include: SHOP }));
  return post(tx, r, { ...o, bookingId: null, data: { ...(branch ? aboutShop(branch) : {}), ...o.data } });
}
async function post(
  tx: Tx,
  r: Person,
  o: Notice & { bookingId: string | null; branchId: string | null; data: NoticeData },
): Promise<boolean> {
  const { data } = o;
  const base = {
    ...r.owner,
    bookingId: o.bookingId,
    eventType: o.type,
    data: data as Prisma.InputJsonObject,
    scheduledAt: new Date(),
    generation: o.generation ?? 0,
  };
  const fresh = await tx.notification.createMany({
    data: [
      {
        ...base,
        channel: 'IN_APP' as const,
        ...noticeText(o.type, r.language, data),
        // In the inbox, but only "delivered" once the person's page has fetched it.
        status: 'ATTEMPTED' as const,
        idempotencyKey: `${o.key}:IN_APP`,
      },
    ],
    skipDuplicates: true,
  });
  if (!fresh.count) return false;
  const outside = noticeText(o.type, r.language, data, true);
  await tx.notification.createMany({
    data: channelsFor(r, o.type, !!o.quiet).map((channel) => ({
      ...base,
      channel,
      ...outside,
      idempotencyKey: `${o.key}:${channel}`,
    })),
    skipDuplicates: true,
  });
  await emit(tx, {
    aggregateType: 'inbox',
    aggregateId: r.inbox,
    eventType: 'notification.new',
    branchId: o.branchId ?? undefined,
    payload: {},
  });
  return true;
}

/* ---------- what an event means for the customer ---------- */
interface Happened {
  eventId: string;
  eventType: string;
  aggregateId: string;
  payload: unknown;
}
export async function notifyOf(tx: Tx, e: Happened) {
  const p = (e.payload ?? {}) as {
    by?: string;
    exception?: string;
    stage?: string;
    amountMinor?: number;
    atShop?: boolean;
  };
  const b = await tx.booking.findUnique({
    where: { id: e.aggregateId },
    include: { queueEntry: true, branch: true },
  });
  if (!b) return;
  const say = (type: NoticeType, data: NoticeData = {}, key = e.eventId) =>
    notify(tx, { bookingId: b.id, type, key, data, quiet: p.by === 'CUSTOMER' });
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  switch (e.eventType) {
    case 'booking.confirmed':
    case 'booking.claimed': {
      const start = b.mode === 'LIVE_QUEUE' ? b.queueEntry!.estimatedStart : b.scheduledStart;
      return void (await say(
        'BOOKING_CONFIRMED',
        {
          time: iso(start),
          // Reminders this close to the start would only repeat what the booking page has just shown.
          minutes: start ? Math.max(0, Math.round((start.getTime() - Date.now()) / MINUTE)) : null,
        },
        `${b.id}:confirmed`,
      ));
    }
    case 'booking.called':
      if (b.status === 'CALLED') await say('YOUR_TURN', { time: iso(b.graceDeadline) });
      return;
    case 'booking.rescheduled':
      return void (await say('RESCHEDULED', { time: iso(b.scheduledStart), withDate: 1 }));
    case 'booking.cancelled':
      return void (await say('CANCELLED'));
    case 'booking.no_show':
      return void (await say('NO_SHOW'));
    case 'offer.created': {
      const offer = await tx.slotOffer.findFirst({
        where: { waitlistEntry: { bookingId: b.id }, status: 'OFFERED' },
      });
      if (offer)
        await say('EARLIER_OFFER', { time: iso(offer.proposedStart), until: iso(offer.expiresAt) }, offer.id);
      return;
    }
    case 'service.started':
      return void (await say(p.exception ? 'STARTED_WITHOUT_PIN' : 'STARTED', { time: iso(b.startedAt) }));
    case 'service.completed':
      return void (await say('COMPLETED', { time: iso(b.completedAt) }));
    case 'payment.captured':
      return void (await say('PAYMENT_RECEIVED', { amountMinor: p.amountMinor! }));
    case 'payment.refunding':
      // Money that was paid at the counter is handed back there, so nothing is on its way.
      if (!p.atShop) await say('REFUND_STARTED', { amountMinor: p.amountMinor! });
      return;
    case 'payment.refunded':
      return void (await say('REFUND_DONE', { amountMinor: p.amountMinor! }));
    case 'job.updated': {
      const job = await tx.jobStatusEvent.findFirst({
        where: { bookingId: b.id, estimatedPickup: { not: null } },
        orderBy: { createdAt: 'desc' },
      });
      const ready = { time: iso(job?.estimatedPickup ?? null), withDate: 1 };
      if (p.stage === 'INTAKE') await say('JOB_RECEIVED', ready);
      if (p.stage === 'DELAYED') await say('JOB_DELAYED', ready);
      if (p.stage === 'READY') await say('JOB_READY');
      if (p.stage === 'COLLECTED') await say('JOB_COLLECTED', { time: iso(b.completedAt) });
      if (p.stage === 'QUOTED') {
        const q = await tx.quote.findFirst({ where: { bookingId: b.id, approval: 'PENDING' } });
        if (q) await say('JOB_QUOTE', { amountMinor: q.amountMinor }, q.id);
      }
    }
  }
}

/* ---------- reminders ---------- */
/** People can only be told about delays that matter soon; estimates further away still move a lot. */
const TELL_WITHIN = 45;
const LAST_CALL_MS = 2 * MINUTE;

/**
 * Looks at where everyone at a shop stands now, and tells those whose moment has come: a reminder, a real delay, or
 * the last two minutes after a call. Nothing is scheduled ahead, so an estimate that moves leaves no old reminder behind.
 */
export async function remindBranch(tx: Tx, branchId: string, c: { QUEUE_STALE_AFTER_SECONDS: number }) {
  const rows = await tx.$queryRaw<
    {
      id: string;
      status: string;
      arrived: boolean;
      calledAt: Date | null;
      grace: Date | null;
      scheduled: Date | null;
      estimated: Date | null;
      now: Date;
      heartbeat: Date | null;
      availability: 'OPEN';
      suggested: number[];
      mine: number[];
      moves: number;
      told: { type: NoticeType; data: NoticeData; generation: number }[];
    }[]
  >`
    SELECT b.id, b.status::text status, b.checked_in_at IS NOT NULL arrived, b.called_at "calledAt", b.grace_deadline grace,
      b.scheduled_start scheduled, q.estimated_start estimated, clock_timestamp() now, br.last_queue_heartbeat heartbeat,
      br.availability::text availability, p.rules -> 'reminderMinutes' suggested,
      COALESCE(u.reminder_minutes, l.reminder_minutes, g.reminder_minutes) mine,
      (SELECT count(*)::int FROM service_events e WHERE e.booking_id = b.id AND e.type IN ('DEFERRED','RESCHEDULED')) moves,
      n.told
    FROM bookings b JOIN queue_entries q ON q.booking_id = b.id JOIN branches br ON br.id = b.branch_id
    JOIN policy_versions p ON p.id = b.policy_version_id
    LEFT JOIN users u ON u.id = b.customer_id LEFT JOIN guest_sessions g ON g.id = b.guest_session_id
    LEFT JOIN users l ON l.id = g.linked_user_id
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('type', m.event_type, 'data', m.data, 'generation', m.generation) ORDER BY m.created_at) told
      FROM notifications m WHERE m.booking_id = b.id AND m.channel = 'IN_APP'
        AND m.event_type IN ('BOOKING_CONFIRMED','REMINDER','DELAYED')) n
    WHERE b.branch_id = ${branchId}::uuid AND b.mode <> 'DROP_OFF' AND b.status IN ('SCHEDULED','WAITING','CALLED')
      AND q.queue_date = business_day(clock_timestamp(), br.timezone, br.day_ends_min) AND n.told IS NOT NULL`;
  for (const r of rows) {
    const now = r.now.getTime();
    if (r.status === 'CALLED') {
      const left = r.grace!.getTime() - now;
      if (!r.arrived && left > 0 && left <= LAST_CALL_MS)
        await notify(tx, {
          bookingId: r.id,
          type: 'GRACE_ENDING',
          key: `${r.id}:grace:${r.calledAt!.getTime()}`,
          data: { time: r.grace!.toISOString() },
        });
      continue;
    }
    const known = boardConfidence(r, c.QUEUE_STALE_AFTER_SECONDS) !== 'STALE';
    const expected = (known ? r.estimated : null) ?? r.scheduled;
    if (!expected) continue;
    const start = Math.max(expected.getTime(), now);
    const delays = r.told.filter((n) => n.type === 'DELAYED').length;
    const generation = r.moves + delays;
    const recent = r.told.filter((n) => n.generation === generation && n.type !== 'BOOKING_CONFIRMED');
    const last = recent.at(-1)?.data.time;
    const toldAt = typeof last === 'string' ? Date.parse(last) : (r.scheduled?.getTime() ?? null);
    const say = (type: NoticeType, key: string, data: NoticeData, g: number) =>
      notify(tx, { bookingId: r.id, type, key: `${r.id}:${key}`, data, generation: g });
    if (toldAt && start - toldAt >= DELAY_MINUTES * MINUTE && toldAt - now <= TELL_WITHIN * MINUTE) {
      const time = new Date(start).toISOString();
      await say('DELAYED', `delay:${generation}`, { time }, generation + 1);
      continue;
    }
    if (r.arrived) continue;
    const wanted = r.mine.includes(SHOP_REMINDERS) ? r.suggested : r.mine;
    const confirmed = r.told.find((n) => n.type === 'BOOKING_CONFIRMED')?.data.minutes;
    const minutesLeft = (start - now) / MINUTE;
    const due = dueReminder({
      minutesLeft,
      wanted,
      sent: [
        ...recent.flatMap((n) => (typeof n.data.threshold === 'number' ? [n.data.threshold] : [])),
        ...(generation === 0 && typeof confirmed === 'number' ? wanted.filter((m) => confirmed <= m) : []),
      ],
    });
    if (due)
      await say(
        'REMINDER',
        `reminder:${generation}:${due}`,
        {
          threshold: due,
          minutes: Math.max(1, Math.round(minutesLeft)),
          time: new Date(start).toISOString(),
        },
        generation,
      );
  }
}

/* ---------- sending ---------- */
export const MAX_SEND_ATTEMPTS = 5;
const LEASE_SECONDS = 60;
export interface Senders {
  push: PushAdapter;
  sms: SmsAdapter;
}
export const sealTarget = (secret: string, t: PushTarget) =>
  seal(secret, JSON.stringify(t), digest(t.endpoint));

/** Sends what is due. Each row is leased first, so two workers never send it twice at the same time. */
export async function deliverDue(
  db: Db,
  { push, sms }: Senders,
  c: { SESSION_SECRET: string },
  log: Logger,
  /** Limits a pass to one shop. Tests use it to stay out of each other's way. */
  only: string | null = null,
): Promise<number> {
  const due = await db.$queryRaw<{ id: string }[]>`
    UPDATE notifications SET status = 'QUEUED', attempts = attempts + 1, updated_at = now(),
      lease_until = now() + make_interval(secs => ${LEASE_SECONDS}::int)
    WHERE id IN (
      SELECT n.id FROM notifications n LEFT JOIN bookings b ON b.id = n.booking_id
      WHERE n.channel <> 'IN_APP' AND (
          (n.status IN ('SCHEDULED','FAILED') AND n.scheduled_at <= now())
          OR (n.status = 'QUEUED' AND n.lease_until < now()))
        AND (${only}::uuid IS NULL OR b.branch_id = ${only}::uuid)
      ORDER BY n.scheduled_at LIMIT 20 FOR UPDATE OF n SKIP LOCKED)
    RETURNING id`;
  for (const { id } of due) {
    const n = await db.notification.findUniqueOrThrow({
      where: { id },
      include: {
        booking: { include: BOOKING },
        recipientUser: { include: PERSON },
        guestSession: { include: GUEST },
      },
    });
    const type = n.eventType as NoticeType;
    const b = n.booking;
    const data = n.data as NoticeData;
    const r = await recipient(db, b ?? { customer: n.recipientUser, guestSession: n.guestSession });
    const agreed = r && (n.channel === 'PUSH' ? r.push : r.sms && !!r.phone);
    if (!agreed || (b && !(await stillTrue(db, type, b, data, n.generation)))) {
      await db.notification.update({ where: { id }, data: { status: 'OBSOLETE', leaseUntil: null } });
      continue;
    }
    let result: SendResult;
    try {
      result =
        n.channel === 'PUSH'
          ? await sendPush(db, push, c.SESSION_SECRET, r.devices, {
              title: n.title,
              body: n.body,
              url: b ? `/bookings/${b.id}` : data.caseId ? `/support/${data.caseId}` : '/notifications',
            })
          : await sms.sendText(r.phone!, { title: n.title, body: n.body });
    } catch (e) {
      log.warn({ notificationId: id, err: e instanceof Error ? e.message : 'unknown' }, 'sending failed');
      result = { state: 'RETRY', code: 'ERROR' };
    }
    const over = result.state === 'GONE' || (result.state === 'RETRY' && n.attempts >= MAX_SEND_ATTEMPTS);
    const status = result.state === 'ACCEPTED' ? 'ATTEMPTED' : over ? 'DEAD' : 'FAILED';
    await withTx(db, async (tx) => {
      await tx.notificationAttempt.create({
        data: {
          notificationId: id,
          attemptNumber: n.attempts,
          status,
          providerReference: result.state === 'ACCEPTED' ? result.reference : null,
          errorCode: result.state === 'RETRY' ? result.code : result.state === 'GONE' ? 'NO_DEVICE' : null,
        },
      });
      await tx.notification.update({
        where: { id },
        data: {
          status,
          leaseUntil: null,
          scheduledAt: status === 'FAILED' ? new Date(Date.now() + 2 ** n.attempts * 5_000) : undefined,
        },
      });
      if (status !== 'DEAD') return;
      log.warn({ notificationId: id, channel: n.channel, attempts: n.attempts }, 'message given up');
      // Something urgent that no device took still reaches people who agreed to SMS.
      if (n.channel === 'PUSH' && reachOf(type) === 'urgent' && r.sms && r.phone)
        await tx.notification.createMany({
          data: [
            {
              ...r.owner,
              bookingId: n.bookingId,
              eventType: type,
              channel: 'SMS',
              title: n.title,
              body: n.body,
              data: n.data as Prisma.InputJsonObject,
              scheduledAt: new Date(),
              generation: n.generation,
              idempotencyKey: n.idempotencyKey.replace(/:PUSH$/, ':SMS'),
            },
          ],
          skipDuplicates: true,
        });
    });
  }
  return due.length;
}

/** A message that has been overtaken by events is dropped, not sent late. */
async function stillTrue(db: Db, type: NoticeType, b: Loaded, data: NoticeData, generation: number) {
  const waiting = b.status === 'SCHEDULED' || b.status === 'WAITING';
  switch (type) {
    case 'REMINDER':
    case 'DELAYED': {
      const newer = await db.notification.count({
        where: { bookingId: b.id, channel: 'IN_APP', eventType: 'DELAYED', generation: { gt: generation } },
      });
      return waiting && !newer;
    }
    case 'YOUR_TURN':
      return b.status === 'CALLED';
    case 'GRACE_ENDING':
      return b.status === 'CALLED' && !b.checkedInAt;
    case 'EARLIER_OFFER':
      return typeof data.until === 'string' && Date.parse(data.until) > Date.now();
    default:
      return true;
  }
}

async function sendPush(
  db: Db,
  push: PushAdapter,
  secret: string,
  devices: { id: string; endpointDigest: string; subscriptionCiphertext: string }[],
  message: { title: string; body: string; url: string },
): Promise<SendResult> {
  let best: SendResult = { state: 'GONE' };
  for (const d of devices) {
    const to = JSON.parse(unseal(secret, d.subscriptionCiphertext, d.endpointDigest)) as PushTarget;
    const r = push.allows(to.endpoint) ? await push.send(to, message) : ({ state: 'GONE' } as const);
    if (r.state === 'GONE')
      await db.pushSubscription.update({ where: { id: d.id }, data: { revokedAt: new Date() } });
    if (r.state === 'ACCEPTED' || (r.state === 'RETRY' && best.state === 'GONE')) best = r;
  }
  return best;
}
