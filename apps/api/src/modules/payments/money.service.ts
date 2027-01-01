import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { csv, notFound, Prisma, refundOf, type Db, type Gateway, type Owner } from '@kramik/server';
import type { PaymentRow, PayOrderView, RefundRow, ShopPayments } from '@kramik/shared';
import { z } from 'zod';
import type { Party } from '../../common/http';
import { DB, GATEWAY } from '../../common/tokens';
import { mine, ownerOf } from '../bookings/party';

const DAY = 86_400_000;
export const rangeQuery = z
  .object({ from: z.iso.date().optional(), to: z.iso.date().optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'The end is before the start' })
  .refine((v) => !v.from || !v.to || Date.parse(v.to) - Date.parse(v.from) <= 92 * DAY, {
    path: ['to'],
    message: 'Choose at most 92 days',
  });
export type Range = z.output<typeof rangeQuery>;
export const LIMIT = 100;
const PAYMENT = {
  refunds: true,
  order: { include: { booking: { include: { queueEntry: true, branch: { include: { business: true } } } } } },
} satisfies Prisma.PaymentInclude;
const REFUND = { payment: { include: PAYMENT } } satisfies Prisma.RefundInclude;
type P = Prisma.PaymentGetPayload<{ include: typeof PAYMENT }>;
type R = Prisma.RefundGetPayload<{ include: typeof REFUND }>;
export const sum = (xs: readonly { amountMinor: number }[]) => xs.reduce((n, x) => n + x.amountMinor, 0);

/** A file the browser saves. Never opened inside the site. */
export const download = (text: string, name: string) =>
  new StreamableFile(Buffer.from(text, 'utf8'), {
    type: 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${name}"`,
  });

@Injectable()
export class MoneyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: Gateway,
  ) {}
  ownerOfBooking = (b: { customerId: string | null; guestSessionId: string | null }): Owner =>
    b.customerId ? { customerId: b.customerId } : { guestSessionId: b.guestSessionId! };

  /** Anyone else's payment looks like one that does not exist. */
  async order(p: Party, id: string): Promise<PayOrderView> {
    const o = await this.db.paymentOrder.findFirst({
      where: { id, method: 'ONLINE', OR: [{ booking: mine(p) }, { bookingId: null, hold: ownerOf(p) }] },
      include: { booking: true, hold: true, payments: { include: { refunds: true } } },
    });
    if (!o) throw notFound('Payment');
    const branchId = o.booking?.branchId ?? o.hold!.branchId;
    const branch = await this.db.branch.findUniqueOrThrow({
      where: { id: branchId },
      include: { business: true },
    });
    const returned = o.payments.some(
      (x) => sum(x.refunds.filter((r) => r.status !== 'FAILED')) >= x.amountMinor,
    );
    const now = new Date();
    return {
      id: o.id,
      shop: branch.business.name,
      locality: branch.locality,
      amountMinor: o.amountMinor,
      totalMinor: o.booking
        ? (o.booking.finalAmountMinor ?? o.booking.totalAmountMinor)
        : o.hold!.totalAmountMinor,
      status:
        o.status === 'PAID'
          ? returned
            ? 'RETURNED'
            : 'PAID'
          : o.status === 'CREATED' && (!o.expiresAt || o.expiresAt > now)
            ? 'OPEN'
            : 'ENDED',
      failure: o.failure,
      bookingId: o.bookingId,
      branchId,
      expiresAt: o.expiresAt?.toISOString() ?? null,
      now: now.toISOString(),
      simulated: this.gateway.simulated,
    };
  }

  /**
   * The chosen days as instants, by the clock of `timezone`. Without a choice: the last 30 days. `endsMin` is for a shop
   * that closes after midnight: what it takes then belongs to the day before.
   */
  async span(q: Range, timezone: string, endsMin = 0) {
    const today = Prisma.sql`business_day(now(), ${timezone}, ${endsMin}::int)`;
    const [r] = await this.db.$queryRaw<[{ from: string; to: string; start: Date; end: Date }]>`
      SELECT to_char(a, 'YYYY-MM-DD') "from", to_char(z, 'YYYY-MM-DD') "to",
        day_start(a, ${timezone}, ${endsMin}::int) "start", day_start(z + 1, ${timezone}, ${endsMin}::int) "end"
      FROM (SELECT COALESCE(${q.from ?? null}::date, COALESCE(${q.to ?? null}::date, ${today}) - 29) a,
        COALESCE(${q.to ?? null}::date, LEAST(${today}, ${q.from ?? null}::date + 92), ${today}) z) d`;
    return r;
  }
  readonly payment = (p: P): PaymentRow => ({
    id: p.id,
    at: p.createdAt.toISOString(),
    bookingId: p.order.bookingId,
    reference: p.order.booking?.reference ?? null,
    token: p.order.booking?.queueEntry?.tokenNumber ?? null,
    amountMinor: p.amountMinor,
    refundedMinor: sum(p.refunds.filter((r) => r.status === 'SUCCEEDED')),
    means: p.means,
    confirmed: p.status === 'CAPTURED',
    settled: p.means === 'GATEWAY' ? p.settlementStatus === 'SETTLED' : null,
  });
  readonly refund = (r: R): RefundRow => ({
    ...refundOf(r),
    bookingId: r.payment.order.bookingId,
    reference: r.payment.order.booking?.reference ?? null,
    failure: r.failure,
  });
  rows(where: Prisma.PaymentWhereInput, span: { start: Date; end: Date }, take = LIMIT) {
    const at = { gte: span.start, lt: span.end };
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    return Promise.all([
      this.db.payment.findMany({
        where: { AND: [where, { createdAt: at, status: { not: 'FAILED' } }] },
        include: PAYMENT,
        orderBy,
        take,
      }),
      this.db.refund.findMany({ where: { payment: where, createdAt: at }, include: REFUND, orderBy, take }),
    ]);
  }
  /** Sums over everything in the range, not only the rows that are listed. */
  async totals(where: Prisma.PaymentWhereInput, span: { start: Date; end: Date }) {
    const at = { gte: span.start, lt: span.end };
    const pay = (w: Prisma.PaymentWhereInput) =>
      this.db.payment
        .aggregate({ where: { AND: [where, { createdAt: at }, w] }, _sum: { amountMinor: true } })
        .then((r) => r._sum.amountMinor ?? 0);
    const back = (status: Prisma.RefundWhereInput['status']) =>
      this.db.refund
        .aggregate({ where: { payment: where, createdAt: at, status }, _sum: { amountMinor: true } })
        .then((r) => r._sum.amountMinor ?? 0);
    const [onlineMinor, atShopMinor, unsettledMinor, refundedMinor, refundPendingMinor] = await Promise.all([
      pay({ status: 'CAPTURED' }),
      pay({ status: 'RECORDED_AT_SHOP' }),
      pay({ status: 'CAPTURED', settlementStatus: 'PENDING' }),
      back('SUCCEEDED'),
      back({ in: ['REQUESTED', 'PROCESSING'] }),
    ]);
    return { onlineMinor, atShopMinor, unsettledMinor, refundedMinor, refundPendingMinor };
  }

  async shop(
    branch: { id: string; name: string; timezone: string; dayEndsMin: number; business: { name: string } },
    q: Range,
  ): Promise<ShopPayments> {
    const span = await this.span(q, branch.timezone, branch.dayEndsMin);
    const where = { order: { booking: { branchId: branch.id } } } satisfies Prisma.PaymentWhereInput;
    const [[payments, refunds], totals, unpaid] = await Promise.all([
      this.rows(where, span),
      this.totals(where, span),
      this.db.$queryRaw<{ id: string; reference: string; token: number; at: Date; due: number }[]>`
        SELECT * FROM (SELECT b.id, b.reference, q.token_number token, b.completed_at "at",
          (COALESCE(b.final_amount_minor, b.total_amount_minor) - b.waived_minor - COALESCE((
            SELECT sum(p.amount_minor - COALESCE((SELECT sum(amount_minor) FROM refunds WHERE payment_id = p.id AND status <> 'FAILED'), 0))
            FROM payments p JOIN payment_orders o ON o.id = p.order_id WHERE o.booking_id = b.id AND p.status <> 'FAILED'), 0))::int due
          FROM bookings b JOIN queue_entries q ON q.booking_id = b.id
          WHERE b.branch_id = ${branch.id}::uuid AND b.status = 'COMPLETED'
            AND b.completed_at >= ${span.start} AND b.completed_at < ${span.end}) x
        WHERE due > 0 ORDER BY "at" DESC`,
    ]);
    return {
      branch: {
        id: branch.id,
        name: branch.name,
        businessName: branch.business.name,
        timezone: branch.timezone,
      },
      now: new Date().toISOString(),
      from: span.from,
      to: span.to,
      totals: { ...totals, dueMinor: unpaid.reduce((n, u) => n + u.due, 0), dueCount: unpaid.length },
      payments: payments.map(this.payment),
      refunds: refunds.map(this.refund),
      unpaid: unpaid.slice(0, LIMIT).map((u) => ({
        bookingId: u.id,
        reference: u.reference,
        token: u.token,
        at: u.at.toISOString(),
        dueMinor: u.due,
      })),
      limit: LIMIT,
    };
  }
  /** Payments and refunds, one line each. No customer details. */
  async csv(o: { branchId?: string }, q: Range, timezone: string, endsMin = 0) {
    const span = await this.span(q, timezone, endsMin);
    const [payments, refunds] = await this.rows(
      o.branchId ? { order: { booking: { branchId: o.branchId } } } : {},
      span,
      20_000,
    );
    const when = (d: Date) =>
      new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(
        d,
      );
    const shop = (x: P) => (o.branchId ? [] : [x.order.booking?.branch.business.name ?? '']);
    const lines = [
      ...payments.map((x) => ({
        at: x.createdAt,
        cells: [
          'Payment',
          when(x.createdAt),
          ...shop(x),
          x.order.booking?.reference,
          x.means,
          (x.amountMinor / 100).toFixed(2),
          x.status,
          x.settlementStatus ?? '',
          x.gatewayPaymentId ?? '',
        ],
      })),
      ...refunds.map((r) => ({
        at: r.createdAt,
        cells: [
          'Refund',
          when(r.createdAt),
          ...shop(r.payment),
          r.payment.order.booking?.reference,
          r.route,
          (-r.amountMinor / 100).toFixed(2),
          r.status,
          r.reason,
          r.gatewayRefundId ?? '',
        ],
      })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());
    const head = [
      'Kind',
      'Time',
      ...(o.branchId ? [] : ['Business']),
      'Booking',
      'Means',
      'Amount (INR)',
      'State',
      'Detail',
      'Payment company reference',
    ];
    return download(
      csv(
        head,
        lines.map((l) => l.cells),
      ),
      `kramik-payments-${span.from}-${span.to}.csv`,
    );
  }
}
