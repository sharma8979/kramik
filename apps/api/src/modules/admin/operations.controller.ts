import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  alertsOf,
  AppError,
  audit,
  cancel,
  healthOf,
  isUnique,
  moneyOf,
  notFound,
  pulseOf,
  risksOf,
  withTx,
  type Config,
  type Db,
  type Gateway,
  type Prisma,
  type Redis,
  type StorageAdapter,
  type Tx,
} from '@kramik/server';
import {
  adminBooking,
  adminBookingQuery,
  adminBookingRow,
  adminOverview,
  customerQuery,
  customerRow,
  FEATURES,
  featureKey,
  flagInput,
  flagsView,
  healthView,
  overviewQuery,
  page,
  platformStaffInput,
  platformStaffRow,
  PROPOSALS,
  reasonInput,
  riskSignal,
  transferInput,
  type AdminBooking,
  type AdminBookingRow,
  type AdminOverview,
  type CustomerRow,
  type FlagsView,
  type HealthView,
  type Page,
  type PlatformStaffRow,
} from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { requestStats } from '../../common/stats';
import { CONFIG, DB, GATEWAY, REDIS, STORAGE } from '../../common/tokens';

type Q<T extends z.ZodType> = z.output<T>;
const iso = (d: Date | null) => d?.toISOString() ?? null;
const mask = (phone: string | null | undefined) => (phone ? `••••••${phone.slice(-4)}` : null);
const paged = (q: { cursor?: string; limit: number }) => ({
  orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
  take: q.limit + 1,
  ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
});
const cut = <T extends { id: string }>(rows: T[], limit: number) => ({
  rows: rows.slice(0, limit),
  nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
});
const BOOKING = {
  queueEntry: true,
  branch: { include: { business: true } },
  customer: { select: { name: true, phone: true } },
  guestSession: { select: { verifiedPhone: true } },
  attendee: { select: { name: true } },
} satisfies Prisma.BookingInclude;
type B = Prisma.BookingGetPayload<{ include: typeof BOOKING }>;
const OPEN = ['SCHEDULED', 'WAITING', 'CALLED'] as const;

/** Cancels every booking of a business that has not begun, for example when it is suspended for good reason. */
export async function cancelOpen(
  tx: Tx,
  businessId: string,
  o: { userId: string; reason: string; traceId: string },
  c: Config,
) {
  const open = await tx.booking.findMany({
    where: { branch: { businessId }, status: { in: [...OPEN] } },
    // One lock order for everybody, so two administrators cannot block each other.
    orderBy: [{ branchId: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  for (const { id } of open)
    await cancel(
      tx,
      { bookingId: id, actor: { kind: 'SYSTEM', userId: o.userId, traceId: o.traceId }, reason: o.reason },
      c,
    );
  return open.length;
}

@ApiTags('admin')
@Controller('admin')
export class OperationsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(GATEWAY) private readonly gateway: Gateway,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly access: AccessService,
  ) {}

  /** Numbers only: no names, so everyone who runs a part of Kramik may see it. */
  @Get('overview')
  @Contract({ response: adminOverview })
  async overview(
    @CurrentUser() p: Principal,
    @Query(new Zod(overviewQuery)) { days }: Q<typeof overviewQuery>,
  ): Promise<AdminOverview> {
    await this.access.requirePlatform(p.userId, 'platform.overview');
    const [[t], bookings, sources, categories, [m], alerts] = await Promise.all([
      this.db.$queryRaw<[AdminOverview['totals']]>`
        SELECT (SELECT count(*)::int FROM users WHERE status = 'ACTIVE') customers,
          (SELECT count(*)::int FROM users WHERE created_at > now() - make_interval(days => ${days}::int)) "newCustomers",
          count(*) FILTER (WHERE verification_status = 'VERIFIED')::int businesses,
          count(*) FILTER (WHERE verification_status = 'PENDING')::int pending,
          count(*) FILTER (WHERE verification_status = 'SUSPENDED')::int suspended,
          (SELECT count(DISTINCT e.branch_id)::int FROM queue_entries e JOIN bookings b ON b.id = e.booking_id JOIN branches br ON br.id = e.branch_id
            WHERE b.status IN ('WAITING','CALLED','IN_SERVICE') AND e.queue_date = business_day(now(), br.timezone, br.day_ends_min)) "openQueues",
          (SELECT count(*)::int FROM bookings WHERE status IN ('WAITING','CALLED')) "waitingNow",
          (SELECT count(*)::int FROM bookings WHERE status = 'IN_SERVICE') "inServiceNow"
        FROM businesses`,
      this.db.$queryRaw<AdminOverview['bookings']>`
        SELECT to_char(d, 'YYYY-MM-DD') date, count(b.id) FILTER (WHERE status = 'COMPLETED')::int completed,
          count(b.id) FILTER (WHERE status = 'CANCELLED')::int cancelled, count(b.id) FILTER (WHERE status = 'NO_SHOW')::int "noShow",
          count(b.id) FILTER (WHERE status NOT IN ('COMPLETED','CANCELLED','NO_SHOW'))::int open
        FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - ${days - 1}::int, (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day') d
        LEFT JOIN queue_entries q ON q.queue_date = d::date LEFT JOIN bookings b ON b.id = q.booking_id GROUP BY d ORDER BY d`,
      this.db.$queryRaw<AdminOverview['sources']>`
        SELECT source::text source, count(*)::int n FROM bookings WHERE created_at > now() - make_interval(days => ${days}::int) GROUP BY 1 ORDER BY 2 DESC`,
      this.db.$queryRaw<AdminOverview['categories']>`
        SELECT c.id, c.name, c.name_hi "nameHi", count(DISTINCT z.id) FILTER (WHERE z.verification_status = 'VERIFIED')::int businesses,
          count(b.id)::int bookings
        FROM categories c JOIN categories k ON k.id = c.id OR k.parent_id = c.id LEFT JOIN businesses z ON z.category_id = k.id
        LEFT JOIN branches br ON br.business_id = z.id
        LEFT JOIN bookings b ON b.branch_id = br.id AND b.created_at > now() - make_interval(days => ${days}::int)
        WHERE c.parent_id IS NULL GROUP BY c.id ORDER BY bookings DESC, c.sort_order`,
      this.db.$queryRaw<[AdminOverview['messages']]>`
        SELECT count(*) FILTER (WHERE status IN ('ATTEMPTED','DELIVERED'))::int sent, count(*) FILTER (WHERE status = 'DELIVERED')::int delivered,
          count(*) FILTER (WHERE status IN ('FAILED','DEAD'))::int failed
        FROM notifications WHERE channel <> 'IN_APP' AND created_at > now() - make_interval(days => ${days}::int)`,
      alertsOf(this.db, this.config.QUEUE_STALE_AFTER_SECONDS),
    ]);
    return {
      now: new Date().toISOString(),
      days,
      demoIncluded: (await this.db.business.count({ where: { isDemo: true } })) > 0,
      totals: t,
      bookings,
      sources,
      categories,
      messages: m,
      alerts,
    };
  }

  @Get('risk')
  @Contract({ response: z.array(riskSignal) })
  async risk(@CurrentUser() p: Principal) {
    await this.access.requirePlatform(p.userId, 'platform.businesses');
    return risksOf(this.db);
  }

  /* ---------- bookings ---------- */
  private readonly row = (b: B): AdminBookingRow => ({
    id: b.id,
    reference: b.reference,
    token: b.queueEntry!.tokenNumber,
    status: b.status,
    mode: b.mode as AdminBookingRow['mode'],
    source: b.source,
    businessId: b.branch.businessId,
    businessName: b.branch.business.name,
    branchName: b.branch.name,
    isDemo: b.branch.business.isDemo,
    timezone: b.branch.timezone,
    // A name and four digits are enough to find someone. What the visit is for is not shown here.
    customer:
      [b.attendee?.name ?? b.customer?.name, mask(b.customer?.phone ?? b.guestSession?.verifiedPhone)]
        .filter(Boolean)
        .join(' · ') || '—',
    createdAt: b.createdAt.toISOString(),
    scheduledStart: iso(b.scheduledStart),
  });
  @Get('bookings')
  @Contract({ response: page(adminBookingRow) })
  async bookings(
    @CurrentUser() p: Principal,
    @Query(new Zod(adminBookingQuery)) q: Q<typeof adminBookingQuery>,
  ): Promise<Page<AdminBookingRow>> {
    await this.access.requirePlatform(p.userId, 'platform.businesses', 'platform.support');
    const digits = q.q?.replace(/\D/g, '') ?? '';
    const found = await this.db.booking.findMany({
      where: {
        ...(q.status ? { status: q.status } : {}),
        ...(q.businessId ? { branch: { businessId: q.businessId } } : {}),
        ...(q.q
          ? {
              OR: [
                { reference: { equals: q.q.toUpperCase() } },
                { branch: { business: { name: { contains: q.q, mode: 'insensitive' as const } } } },
                ...(digits.length === 10
                  ? [
                      { customer: { phone: `+91${digits}` } },
                      { guestSession: { verifiedPhone: `+91${digits}` } },
                    ]
                  : []),
              ],
            }
          : {}),
      },
      include: BOOKING,
      ...paged(q),
    });
    const { rows, nextCursor } = cut(found, q.limit);
    return { items: rows.map(this.row), nextCursor };
  }
  @Get('bookings/:id')
  @Contract({ response: adminBooking })
  async booking(@CurrentUser() p: Principal, @Param('id', IdParam) id: string): Promise<AdminBooking> {
    const may = await this.access.requirePlatform(
      p.userId,
      'platform.businesses',
      'platform.support',
      'platform.finance',
    );
    const b = await this.db.booking.findUnique({
      where: { id },
      include: { ...BOOKING, serviceEvents: { orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] } },
    });
    if (!b) throw notFound('Booking');
    return {
      ...this.row(b),
      startedAt: iso(b.startedAt),
      endedAt: iso(b.completedAt ?? b.cancelledAt),
      cancelReason: b.cancelReason,
      events: b.serviceEvents.map((e) => ({
        type: e.type,
        by: (e.metadata as { by?: string } | null)?.by ?? 'SYSTEM',
        at: e.recordedAt.toISOString(),
      })),
      money: may.has('platform.finance') || may.has('platform.support') ? await moneyOf(this.db, id) : null,
      canCancel: may.has('platform.businesses') && OPEN.some((s) => s === b.status),
    };
  }
  /** The same rules as for everyone else: nothing that has begun or ended can be changed from here. */
  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @Contract({ body: reasonInput, response: adminBooking })
  async cancelBooking(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reasonInput)) { reason }: Q<typeof reasonInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.businesses');
    const b = await this.db.booking.findUnique({ where: { id }, include: { branch: true } });
    if (!b) throw notFound('Booking');
    await withTx(this.db, async (tx) => {
      await cancel(
        tx,
        { bookingId: id, actor: { kind: 'SYSTEM', userId: p.userId, traceId }, reason },
        this.config,
      );
      await audit(tx, {
        actorId: p.userId,
        action: 'booking.cancelled_by_admin',
        targetType: 'booking',
        targetId: id,
        businessId: b.branch.businessId,
        branchId: b.branchId,
        reason,
        traceId,
      });
    });
    return this.booking(p, id);
  }

  /* ---------- customers ---------- */
  @Get('customers')
  @Contract({ response: page(customerRow) })
  async customers(
    @CurrentUser() p: Principal,
    @Query(new Zod(customerQuery)) q: Q<typeof customerQuery>,
  ): Promise<Page<CustomerRow>> {
    await this.access.requirePlatform(p.userId, 'platform.businesses', 'platform.support');
    const digits = q.q.replace(/\D/g, '');
    const found = await this.db.user.findMany({
      where: q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' } },
              ...(digits.length === 10 ? [{ phone: `+91${digits}` }] : []),
            ],
          }
        : {},
      include: { _count: { select: { bookings: true, memberships: { where: { status: 'ACTIVE' } } } } },
      ...paged(q),
    });
    const { rows, nextCursor } = cut(found, q.limit);
    const missed = await this.db.booking.groupBy({
      by: ['customerId'],
      where: { customerId: { in: rows.map((u) => u.id) }, status: 'NO_SHOW' },
      _count: true,
    });
    return {
      nextCursor,
      items: rows.map((u) => ({
        id: u.id,
        name: u.name,
        phoneMasked: mask(u.phone),
        status: u.status,
        createdAt: u.createdAt.toISOString(),
        bookings: u._count.bookings,
        noShows: missed.find((x) => x.customerId === u.id)?._count ?? 0,
        worksAt: u._count.memberships,
      })),
    };
  }
  private async setStatus(
    p: Principal,
    id: string,
    to: 'ACTIVE' | 'SUSPENDED',
    reason: string,
    traceId: string,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.businesses');
    if (id === p.userId) throw new AppError('CONFLICT', 'You cannot block yourself');
    await withTx(this.db, async (tx) => {
      const works = await tx.membership.count({
        where: { userId: id, status: 'ACTIVE', role: { scope: 'PLATFORM' } },
      });
      if (works) throw new AppError('CONFLICT', 'Remove this person’s Kramik role first');
      const { count } = await tx.user.updateMany({
        where: { id, status: to === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' },
        data: { status: to },
      });
      if (!count) throw new AppError('INVALID_TRANSITION', 'This account is not in that state');
      if (to === 'SUSPENDED')
        await tx.authSession.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date(), revokeReason: 'suspended' },
        });
      await audit(tx, {
        actorId: p.userId,
        action: to === 'ACTIVE' ? 'user.restored' : 'user.suspended',
        targetType: 'user',
        targetId: id,
        reason,
        traceId,
      });
    });
  }
  @Post('customers/:id/suspend')
  @HttpCode(200)
  @Contract({ body: reasonInput })
  suspend(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reasonInput)) { reason }: Q<typeof reasonInput>,
  ) {
    return this.setStatus(p, id, 'SUSPENDED', reason, traceId);
  }
  @Post('customers/:id/restore')
  @HttpCode(200)
  @Contract({ body: reasonInput })
  restore(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reasonInput)) { reason }: Q<typeof reasonInput>,
  ) {
    return this.setStatus(p, id, 'ACTIVE', reason, traceId);
  }

  /** Moves a business to another person, for example after a sale. The former owner loses the owner role. */
  @Post('businesses/:id/transfer')
  @HttpCode(200)
  @Contract({ body: transferInput })
  async transfer(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(transferInput)) { phone, reason }: Q<typeof transferInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.businesses');
    await withTx(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${id}::uuid FOR UPDATE`;
      const b = await tx.business.findUnique({ where: { id } });
      if (!b) throw notFound('Business');
      const to = await tx.user.findUnique({ where: { phone } });
      if (to?.status !== 'ACTIVE')
        throw new AppError('CONFLICT', 'The new owner has to sign in to Kramik once first');
      if (to.id === b.ownerId) throw new AppError('CONFLICT', 'This person already owns the business');
      const role = await tx.role.findUniqueOrThrow({ where: { key: 'owner' } });
      await tx.membership.updateMany({
        where: { businessId: id, userId: b.ownerId, roleId: role.id },
        data: { status: 'REVOKED' },
      });
      const had = await tx.membership.findFirst({
        where: { businessId: id, userId: to.id, roleId: role.id, branchId: null },
      });
      if (had) await tx.membership.update({ where: { id: had.id }, data: { status: 'ACTIVE' } });
      else
        await tx.membership.create({
          data: { businessId: id, userId: to.id, roleId: role.id, status: 'ACTIVE' },
        });
      await tx.business.update({ where: { id }, data: { ownerId: to.id } });
      await audit(tx, {
        actorId: p.userId,
        action: 'business.transferred',
        targetType: 'business',
        targetId: id,
        businessId: id,
        reason,
        changes: { from: b.ownerId, to: to.id },
        traceId,
      });
    });
  }

  /* ---------- Kramik's own people ---------- */
  @Get('staff')
  @Contract({ response: z.array(platformStaffRow) })
  async staff(@CurrentUser() p: Principal): Promise<PlatformStaffRow[]> {
    await this.access.requirePlatform(p.userId, 'platform.settings');
    const rows = await this.db.membership.findMany({
      where: { status: 'ACTIVE', role: { scope: 'PLATFORM' } },
      include: { role: true, user: { include: { secondStep: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((m) => ({
      id: m.id,
      name: m.user.name,
      phoneMasked: mask(m.user.phone),
      role: m.role.key as PlatformStaffRow['role'],
      me: m.userId === p.userId,
      since: m.createdAt.toISOString(),
      secondStep: !!m.user.secondStep?.confirmedAt,
    }));
  }
  @Post('staff')
  @Contract({ body: platformStaffInput, response: z.array(platformStaffRow), status: 201 })
  async addStaff(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(platformStaffInput)) { phone, role }: Q<typeof platformStaffInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.settings');
    const user = await this.db.user.findUnique({ where: { phone } });
    if (user?.status !== 'ACTIVE')
      throw new AppError('CONFLICT', 'This person has to sign in to Kramik once first');
    await withTx(this.db, async (tx) => {
      const r = await tx.role.findUniqueOrThrow({ where: { key: role } });
      const had = await tx.membership.findFirst({
        where: { userId: user.id, roleId: r.id, businessId: null },
      });
      if (had?.status === 'ACTIVE') throw new AppError('CONFLICT', 'This person already has this role');
      if (had) await tx.membership.update({ where: { id: had.id }, data: { status: 'ACTIVE' } });
      else await tx.membership.create({ data: { userId: user.id, roleId: r.id, status: 'ACTIVE' } });
      await audit(tx, {
        actorId: p.userId,
        action: 'platform.role_given',
        targetType: 'user',
        targetId: user.id,
        changes: { role },
        traceId,
      });
    }).catch((e: unknown) => {
      throw isUnique(e) ? new AppError('CONFLICT', 'This person already has this role') : e;
    });
    return this.staff(p);
  }
  @Delete('staff/:id')
  @Contract({ response: z.array(platformStaffRow) })
  async removeStaff(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.settings');
    await withTx(this.db, async (tx) => {
      // Two administrators removing each other at the same moment would leave nobody.
      await tx.$queryRaw`SELECT 1 FROM roles WHERE key = 'platform_admin' FOR UPDATE`;
      const m = await tx.membership.findFirst({
        where: { id, status: 'ACTIVE', role: { scope: 'PLATFORM' } },
        include: { role: true },
      });
      if (!m) throw notFound('Role');
      if (m.role.key === 'platform_admin') {
        const others = await tx.membership.count({
          where: { id: { not: id }, status: 'ACTIVE', role: { key: 'platform_admin' } },
        });
        if (!others) throw new AppError('CONFLICT', 'Kramik needs at least one administrator');
      }
      await tx.membership.update({ where: { id }, data: { status: 'REVOKED' } });
      await audit(tx, {
        actorId: p.userId,
        action: 'platform.role_removed',
        targetType: 'user',
        targetId: m.userId,
        changes: { role: m.role.key },
        traceId,
      });
    });
    return this.staff(p);
  }

  /** For someone who lost their phone. They set up a new app at the next sign-in. */
  @Post('staff/:id/second-step/reset')
  @HttpCode(200)
  @Contract({ body: reasonInput, response: z.array(platformStaffRow) })
  async resetSecondStep(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reasonInput)) { reason }: Q<typeof reasonInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.settings');
    const m = await this.db.membership.findFirst({
      where: { id, status: 'ACTIVE', role: { scope: 'PLATFORM' } },
    });
    if (!m) throw notFound('Role');
    // Otherwise a stolen session could take the protection off its own account.
    if (m.userId === p.userId) throw new AppError('CONFLICT', 'Ask another administrator to do this for you');
    await withTx(this.db, async (tx) => {
      const { count } = await tx.secondStep.deleteMany({ where: { userId: m.userId } });
      if (!count) throw new AppError('CONFLICT', 'This person has no authenticator app set up');
      // Whoever has the lost phone may still be signed in on it.
      await tx.authSession.updateMany({
        where: { userId: m.userId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: 'second_step_reset' },
      });
      await audit(tx, {
        actorId: p.userId,
        action: 'auth.second_step_reset',
        targetType: 'user',
        targetId: m.userId,
        reason,
        traceId,
      });
    });
    return this.staff(p);
  }

  /* ---------- switches ---------- */
  @Get('flags')
  @Contract({ response: flagsView })
  async flags(@CurrentUser() p: Principal): Promise<FlagsView> {
    await this.access.requirePlatform(p.userId, 'platform.settings');
    const rows = await this.db.featureFlag.findMany();
    return {
      features: FEATURES.map((key) => {
        const f = rows.find((r) => r.key === key);
        return {
          key,
          enabled: !!f?.enabled,
          simulated: this.gateway.simulated,
          updatedAt: (f?.updatedAt ?? new Date(0)).toISOString(),
        };
      }),
      proposals: [...PROPOSALS],
    };
  }
  @Post('flags/:key')
  @HttpCode(200)
  @Contract({ body: flagInput, response: flagsView })
  async setFlag(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('key', new Zod(featureKey)) key: Q<typeof featureKey>,
    @Body(new Zod(flagInput)) { enabled, reason }: Q<typeof flagInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.settings');
    if (key === 'online_payments' && enabled && this.gateway.name === 'none')
      throw new AppError('CONFLICT', 'No payment company is connected, so this cannot be turned on');
    await withTx(this.db, async (tx) => {
      const data = { enabled, updatedById: p.userId, updatedAt: new Date() };
      await tx.featureFlag.upsert({ where: { key }, create: { key, ...data }, update: data });
      await audit(tx, {
        actorId: p.userId,
        action: enabled ? 'feature.turned_on' : 'feature.turned_off',
        targetType: 'feature',
        targetId: key,
        reason,
        traceId,
      });
    });
    return this.flags(p);
  }

  /* ---------- health ---------- */
  @Get('health')
  @Contract({ response: healthView })
  async health(@CurrentUser() p: Principal): Promise<HealthView> {
    await this.access.requirePlatform(p.userId, 'platform.health');
    const timed = async (fn: () => Promise<unknown>) => {
      const t = performance.now();
      const ok = await fn().then(
        () => true,
        () => false,
      );
      return { ok, ms: Math.round(performance.now() - t) };
    };
    const [database, redis, storage, pulse] = await Promise.all([
      timed(() => this.db.$queryRaw`SELECT 1`),
      timed(() => this.redis.ping()),
      timed(() => this.storage.ready()),
      pulseOf(this.db, this.config.QUEUE_STALE_AFTER_SECONDS),
    ]);
    const c = this.config;
    return {
      now: new Date().toISOString(),
      parts: [
        { key: 'DATABASE', ...database, lastSeen: null },
        { key: 'REDIS', ...redis, lastSeen: null },
        { key: 'STORAGE', ...storage, lastSeen: null },
        { key: 'WORKER', ok: !pulse.workerSilent, ms: null, lastSeen: iso(pulse.worker) },
        { key: 'BACKUP', ok: pulse.backup ? !pulse.backupOld : null, ms: null, lastSeen: iso(pulse.backup) },
      ],
      adapters: {
        sms: c.SMS_ADAPTER,
        push: c.PUSH_ADAPTER,
        payments: this.gateway.name,
        storage: c.STORAGE_ADAPTER,
      },
      ...healthOf(pulse),
      requests: requestStats.read(),
    };
  }
}
