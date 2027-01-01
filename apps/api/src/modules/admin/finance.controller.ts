import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  audit,
  flagOn,
  notFound,
  retryRefund,
  withTx,
  type Db,
  type Gateway,
  type Prisma,
} from '@kramik/server';
import { adminFinance, reasonInput, type AdminFinance, type FinanceCaseView } from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { DB, GATEWAY } from '../../common/tokens';
import { LIMIT, MoneyService, rangeQuery } from '../payments/money.service';

const ZONE = 'Asia/Kolkata';
const CASE = {
  order: { include: { booking: { include: { branch: { include: { business: true } } } } } },
  payment: true,
  refund: { include: { payment: true } },
} satisfies Prisma.FinanceCaseInclude;
type C = Prisma.FinanceCaseGetPayload<{ include: typeof CASE }>;
/** A failed refund can be tried again until the same money has gone back some other way. */
const caseOf = (c: C): FinanceCaseView => ({
  id: c.id,
  kind: c.kind,
  status: c.status,
  createdAt: c.createdAt.toISOString(),
  bookingId: c.order?.bookingId ?? null,
  bookingReference: c.order?.booking?.reference ?? null,
  businessName: c.order?.booking?.branch.business.name ?? null,
  amountMinor:
    c.refund?.amountMinor ??
    c.payment?.amountMinor ??
    (c.detail as { amountMinor?: number }).amountMinor ??
    null,
  refundId: c.refundId,
  canRetry: c.status === 'OPEN' && c.kind === 'REFUND_FAILED',
  resolution: c.resolution,
});

@ApiTags('admin')
@Controller('admin/finance')
export class FinanceController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: Gateway,
    private readonly access: AccessService,
    private readonly money: MoneyService,
  ) {}
  @Get()
  @Contract({ response: adminFinance })
  async view(
    @CurrentUser() p: Principal,
    @Query(new Zod(rangeQuery)) q: z.output<typeof rangeQuery>,
  ): Promise<AdminFinance> {
    await this.access.requirePlatform(p.userId, 'platform.finance');
    const span = await this.money.span(q, ZONE);
    const [[payments, refunds], totals, openOrders, cases, events, onlineOn] = await Promise.all([
      this.money.rows({}, span),
      this.money.totals({}, span),
      this.db.paymentOrder.count({ where: { status: 'CREATED', method: 'ONLINE' } }),
      // What is open always shows, whatever days were chosen.
      this.db.financeCase.findMany({
        where: { OR: [{ status: 'OPEN' }, { createdAt: { gte: span.start, lt: span.end } }] },
        include: CASE,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        take: LIMIT,
      }),
      this.db.paymentEvent.findMany({
        where: { createdAt: { gte: span.start, lt: span.end } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
      }),
      flagOn(this.db, 'online_payments'),
    ]);
    const shop = (b: { branch: { business: { name: string; isDemo: boolean } } } | null) => ({
      businessName: b?.branch.business.name ?? '',
      isDemo: !!b?.branch.business.isDemo,
    });
    return {
      now: new Date().toISOString(),
      from: span.from,
      to: span.to,
      onlineOn,
      simulated: this.gateway.simulated,
      totals: { ...totals, openOrders },
      cases: cases.map(caseOf),
      payments: payments.map((x) => ({ ...this.money.payment(x), ...shop(x.order.booking) })),
      refunds: refunds.map((r) => ({ ...this.money.refund(r), ...shop(r.payment.order.booking) })),
      events: events.map((e) => ({
        id: e.id,
        at: e.createdAt.toISOString(),
        type: e.eventType,
        outcome: e.outcome,
      })),
      limit: LIMIT,
    };
  }
  @Get('export.csv')
  async file(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Query(new Zod(rangeQuery)) q: z.output<typeof rangeQuery>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.finance');
    await audit(this.db, {
      actorId: p.userId,
      action: 'finance.exported',
      targetType: 'platform',
      changes: q,
      traceId,
    });
    return this.money.csv({}, q, ZONE);
  }

  /** Closes a case with what was found out. It never changes a payment. */
  @Post('cases/:id/resolve')
  @HttpCode(200)
  @Contract({ body: reasonInput })
  async resolve(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reasonInput)) { reason }: z.output<typeof reasonInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.finance');
    await withTx(this.db, async (tx) => {
      if (!(await tx.financeCase.count({ where: { id } }))) throw notFound('Case');
      const { count } = await tx.financeCase.updateMany({
        where: { id, status: 'OPEN' },
        data: { status: 'RESOLVED', resolution: reason, resolvedById: p.userId, resolvedAt: new Date() },
      });
      if (!count) throw new AppError('INVALID_TRANSITION', 'This case is already closed');
      await audit(tx, {
        actorId: p.userId,
        action: 'finance.case_resolved',
        targetType: 'finance_case',
        targetId: id,
        reason,
        traceId,
      });
    });
  }
  @Post('refunds/:id/retry')
  @HttpCode(200)
  @Contract({ body: reasonInput })
  async retry(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reasonInput)) { reason }: z.output<typeof reasonInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.finance');
    await withTx(this.db, async (tx) => {
      // Closing the case first means a second click finds nothing to retry.
      const { count } = await tx.financeCase.updateMany({
        where: { refundId: id, kind: 'REFUND_FAILED', status: 'OPEN' },
        data: { status: 'RESOLVED', resolution: reason, resolvedById: p.userId, resolvedAt: new Date() },
      });
      if (!count) throw new AppError('CONFLICT', 'This refund is not waiting for another try');
      await retryRefund(tx, { refundId: id, actor: { kind: 'SYSTEM', userId: p.userId, traceId } });
      await audit(tx, {
        actorId: p.userId,
        action: 'refund.retried',
        targetType: 'refund',
        targetId: id,
        reason,
        traceId,
      });
    });
  }
}
