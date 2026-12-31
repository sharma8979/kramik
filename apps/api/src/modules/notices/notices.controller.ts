import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  digest,
  notFound,
  rateLimit,
  sealTarget,
  SHOP_REMINDERS,
  withTx,
  type Config,
  type Db,
  type Prisma,
  type PushAdapter,
  type Redis,
  type SmsAdapter,
  type Tx,
} from '@kramik/server';
import {
  noticePage,
  noticeQuery,
  noticeSettings,
  noticeSettingsInput,
  pushSubscriptionInput,
  type NoticePage,
  type NoticeSettings,
  type NoticeType,
  type NoticeView,
  type PushSubscriptionInput,
} from '@kramik/shared';
import { z } from 'zod';
import { CONFIG, DB, PUSH, REDIS, SMS } from '../../common/tokens';
import { Contract, CurrentParty, GuestOk, IdParam, Zod, type Party } from '../../common/http';
import { scopeOf } from '../bookings/party';

/** Everything addressed to this person: their account, or the phone number a guest has proved. */
const mine = (p: Party): Prisma.NotificationWhereInput =>
  'userId' in p
    ? { OR: [{ recipientUserId: p.userId }, { guestSession: { linkedUserId: p.userId } }] }
    : { guestSession: { verifiedPhone: p.phone } };
const SMS_OR_PUSH = ['PUSH', 'SMS'] as const;

@ApiTags('messages')
@GuestOk()
@Controller()
export class NoticesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(PUSH) private readonly push: PushAdapter,
    @Inject(SMS) private readonly sms: SmsAdapter,
  ) {}

  @Get('notifications')
  @Contract({ response: noticePage })
  async list(
    @CurrentParty() p: Party,
    @Query(new Zod(noticeQuery)) q: z.output<typeof noticeQuery>,
  ): Promise<NoticePage> {
    const where = { AND: [mine(p)], channel: 'IN_APP' as const };
    const [rows, unread] = await Promise.all([
      this.db.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
      this.db.notification.count({ where: { ...where, readAt: null } }),
    ]);
    const items = rows.slice(0, q.limit);
    // Now it really has reached them.
    await this.db.notification.updateMany({
      where: { id: { in: items.filter((n) => n.status === 'ATTEMPTED').map((n) => n.id) } },
      data: { status: 'DELIVERED' },
    });
    const base = (key: string) => key.replace(/:IN_APP$/, '');
    const others = await this.db.notification.findMany({
      where: {
        idempotencyKey: {
          in: items.flatMap((n) => SMS_OR_PUSH.map((c) => `${base(n.idempotencyKey)}:${c}`)),
        },
      },
      select: { channel: true, status: true, idempotencyKey: true },
    });
    return {
      items: items.map((n): NoticeView => ({
        id: n.id,
        type: n.eventType as NoticeType,
        data: n.data as NoticeView['data'],
        bookingId: n.bookingId,
        createdAt: n.createdAt.toISOString(),
        readAt: n.readAt?.toISOString() ?? null,
        sent: others
          .filter((o) => o.idempotencyKey === `${base(n.idempotencyKey)}:${o.channel}`)
          .map((o) => ({ channel: o.channel as 'PUSH' | 'SMS', status: o.status })),
      })),
      nextCursor: rows.length > q.limit ? items.at(-1)!.id : null,
      unread,
    };
  }
  @Get('notifications/unread')
  @Contract({ response: z.object({ unread: z.number().int() }) })
  async unread(@CurrentParty() p: Party) {
    return {
      unread: await this.db.notification.count({
        where: { AND: [mine(p)], channel: 'IN_APP', readAt: null },
      }),
    };
  }
  @Patch('notifications/:id/read')
  @Contract({})
  async read(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    const found = await this.db.notification.findFirst({
      where: { AND: [{ id }, mine(p)], channel: 'IN_APP' },
    });
    if (!found) throw notFound('Message');
    if (!found.readAt)
      await this.db.notification.update({ where: { id }, data: { readAt: new Date(), status: 'DELIVERED' } });
  }
  @Post('notifications/read-all')
  @HttpCode(200)
  @Contract({})
  async readAll(@CurrentParty() p: Party) {
    await this.db.notification.updateMany({
      where: { AND: [mine(p)], channel: 'IN_APP', readAt: null },
      data: { readAt: new Date(), status: 'DELIVERED' },
    });
  }

  @Get('notification-preferences')
  @Contract({ response: noticeSettings })
  async settings(@CurrentParty() p: Party): Promise<NoticeSettings> {
    const user = 'userId' in p;
    const devices = await this.db.pushSubscription.count({ where: { ...this.devices(p), revokedAt: null } });
    const base = {
      devices,
      marketingAvailable: user,
      simulated: { push: this.push.simulated, sms: this.sms.simulated },
      pushKey: this.push.publicKey,
    };
    const minutes = (m: number[]) => (m.includes(SHOP_REMINDERS) ? null : m);
    if (!user) {
      const g = await this.db.guestSession.findUniqueOrThrow({ where: { id: p.guestId } });
      return {
        ...base,
        reminderMinutes: minutes(g.reminderMinutes),
        push: true,
        sms: g.smsConsent === 'GRANTED',
        marketing: false,
      };
    }
    const u = await this.db.user.findUniqueOrThrow({
      where: { id: p.userId },
      include: { notificationPreferences: true },
    });
    const of = (c: string) => u.notificationPreferences.find((x) => x.channel === c);
    return {
      ...base,
      reminderMinutes: minutes(u.reminderMinutes),
      push: of('PUSH')?.transactional !== 'DENIED',
      sms: of('SMS')?.transactional === 'GRANTED',
      marketing: of('IN_APP')?.marketing === 'GRANTED',
    };
  }
  /** Each choice is separate. Booking messages by SMS and offers both start as "no". */
  @Patch('notification-preferences')
  @Contract({ body: noticeSettingsInput, response: noticeSettings })
  async update(
    @CurrentParty() p: Party,
    @Body(new Zod(noticeSettingsInput)) body: z.output<typeof noticeSettingsInput>,
  ): Promise<NoticeSettings> {
    const consent = (v: boolean) => (v ? ('GRANTED' as const) : ('DENIED' as const));
    const reminderMinutes =
      body.reminderMinutes === undefined ? undefined : (body.reminderMinutes ?? [SHOP_REMINDERS]);
    await withTx(this.db, async (tx) => {
      if (!('userId' in p)) {
        if (body.marketing) throw new AppError('CONFLICT', 'Sign in to receive offers');
        await tx.guestSession.updateMany({
          where: { verifiedPhone: p.phone },
          data: {
            reminderMinutes,
            language: body.language,
            smsConsent: body.sms === undefined ? undefined : consent(body.sms),
          },
        });
        return;
      }
      if (reminderMinutes) await tx.user.update({ where: { id: p.userId }, data: { reminderMinutes } });
      const set = (
        channel: 'PUSH' | 'SMS' | 'IN_APP',
        data: { transactional?: 'GRANTED' | 'DENIED'; marketing?: 'GRANTED' | 'DENIED' },
      ) =>
        tx.notificationPreference.upsert({
          where: { userId_channel: { userId: p.userId, channel } },
          create: { userId: p.userId, channel, ...data },
          update: data,
        });
      if (body.push !== undefined) await set('PUSH', { transactional: consent(body.push) });
      if (body.sms !== undefined) await set('SMS', { transactional: consent(body.sms) });
      if (body.marketing !== undefined) await set('IN_APP', { marketing: consent(body.marketing) });
    });
    return this.settings(p);
  }

  /** Remembers this browser. Its address is encrypted, and must belong to a known push service. */
  @Post('push-subscriptions')
  @Contract({ body: pushSubscriptionInput, response: z.object({ id: z.uuid() }), status: 201 })
  async subscribe(
    @CurrentParty() p: Party,
    @Body(new Zod(pushSubscriptionInput)) body: PushSubscriptionInput,
  ) {
    await rateLimit(this.redis, `push:${scopeOf(p)}`, 20, 3600);
    if (!this.push.allows(body.endpoint))
      throw new AppError('VALIDATION_FAILED', 'This browser’s push service is not supported');
    const endpointDigest = digest(body.endpoint);
    const owner =
      'userId' in p
        ? { userId: p.userId, guestSessionId: null }
        : { userId: null, guestSessionId: p.guestId };
    const data = {
      ...owner,
      subscriptionCiphertext: sealTarget(this.config.SESSION_SECRET, body),
      revokedAt: null,
    };
    const { id } = await withTx(this.db, async (tx: Tx) => {
      const row = await tx.pushSubscription.upsert({
        where: { endpointDigest },
        create: { endpointDigest, ...data },
        update: data,
      });
      // The newest ones; an old phone does not keep receiving messages for ever.
      const extra = await tx.pushSubscription.findMany({
        where: { ...this.devices(p), revokedAt: null },
        orderBy: { updatedAt: 'desc' },
        skip: 5,
      });
      await tx.pushSubscription.updateMany({
        where: { id: { in: extra.map((x) => x.id) } },
        data: { revokedAt: new Date() },
      });
      return row;
    });
    return { id };
  }
  @Delete('push-subscriptions/:id')
  @Contract({})
  async unsubscribe(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    const { count } = await this.db.pushSubscription.updateMany({
      where: { id, ...this.devices(p) },
      data: { revokedAt: new Date() },
    });
    if (!count) throw notFound('Device');
  }
  private devices(p: Party): Prisma.PushSubscriptionWhereInput {
    return 'userId' in p ? { userId: p.userId } : { guestSession: { verifiedPhone: p.phone } };
  }
}
