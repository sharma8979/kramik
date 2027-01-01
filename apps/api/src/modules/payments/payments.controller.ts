import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiExcludeController, ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  AppError,
  applyGatewayEvent,
  audit,
  handedBack,
  idempotent,
  moneyOf,
  notFound,
  openComplaint,
  openOrder,
  rateLimit,
  receiptOf,
  recordAtShop,
  refundBooking,
  refundOf,
  register,
  SimulatedGateway,
  undoAtShop,
  withTx,
  type Config,
  type Db,
  type Gateway,
  type Redis,
} from '@kramik/server';
import {
  complaintView,
  moneyView,
  payOrderInput,
  payOrderView,
  receiptView,
  recordPaymentInput,
  refundView,
  shopMoneyView,
  shopPayments,
  shopRefundInput,
  testPayInput,
  type MoneyView,
  type PayOrderView,
  type ReceiptView,
  type ShopMoneyView,
} from '@kramik/shared';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import {
  Contract,
  CurrentParty,
  CurrentUser,
  GuestOk,
  IdempotencyKey,
  IdParam,
  Public,
  TraceId,
  Zod,
  type Party,
  type Principal,
} from '../../common/http';
import { CONFIG, DB, GATEWAY, REDIS } from '../../common/tokens';
import { BookingsService } from '../bookings/bookings.service';
import { confirmWith, mine, ownerOf, scopeOf } from '../bookings/party';
import { MoneyService, rangeQuery } from './money.service';

const KEY = { name: 'Idempotency-Key', required: true, schema: { type: 'string' as const } };
const refundRequest = z
  .object({ bookingId: z.uuid(), message: z.string().trim().min(10, 'Please write a little more').max(2000) })
  .strict();

@ApiTags('payments')
@GuestOk()
@Controller()
export class PaymentsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(GATEWAY) private readonly gateway: Gateway,
    private readonly bookings: BookingsService,
    private readonly money: MoneyService,
  ) {}

  /** The amount comes from the accepted price on the server. The browser never sends one. */
  @Post('payments/orders')
  @ApiHeader(KEY)
  @Contract({ body: payOrderInput, response: payOrderView, status: 201 })
  async order(
    @CurrentParty() p: Party,
    @IdempotencyKey() key: string,
    @Body(new Zod(payOrderInput)) body: z.output<typeof payOrderInput>,
  ): Promise<PayOrderView> {
    await rateLimit(this.redis, `pay:${scopeOf(p)}`, 30, 600);
    // Guest bookings made earlier with the same number belong to an older session, so ownership is checked here.
    const owner =
      'bookingId' in body
        ? this.money.ownerOfBooking(await this.bookings.owned(p, body.bookingId))
        : ownerOf(p);
    const what = 'bookingId' in body ? body : { holdId: body.holdId, attendee: confirmWith(body) };
    const { result } = await idempotent(
      this.db,
      { actor: scopeOf(p), operation: 'payment.order', key, request: body },
      async (tx) => ({ id: (await openOrder(tx, { ...what, owner, provider: this.gateway.name })).id }),
    );
    const { id } = result;
    await register(this.db, this.gateway, await this.db.paymentOrder.findUniqueOrThrow({ where: { id } }));
    return this.money.order(p, id);
  }
  @Get('payments/orders/:id')
  @Contract({ response: payOrderView })
  getOrder(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    return this.money.order(p, id);
  }

  @Get('bookings/:id/payments')
  @Contract({ response: moneyView })
  async payments(@CurrentParty() p: Party, @Param('id', IdParam) id: string): Promise<MoneyView> {
    await this.bookings.owned(p, id);
    return moneyOf(this.db, id);
  }
  @Get('bookings/:id/receipt')
  @Contract({ response: receiptView })
  async receipt(@CurrentParty() p: Party, @Param('id', IdParam) id: string): Promise<ReceiptView> {
    return receiptOf(this.db, await this.bookings.owned(p, id));
  }

  /** A customer asks; a person at the shop or at Kramik decides. The answer comes through the case. */
  @Post('refunds/request')
  @Contract({ body: refundRequest, response: complaintView.pick({ id: true }), status: 201 })
  async refund(@CurrentParty() p: Party, @Body(new Zod(refundRequest)) body: z.output<typeof refundRequest>) {
    await rateLimit(this.redis, `case:${scopeOf(p)}`, 10, 3600);
    await this.bookings.owned(p, body.bookingId);
    const id = await withTx(this.db, (tx) =>
      openComplaint(tx, {
        userId: 'userId' in p ? p.userId : null,
        category: 'REFUND',
        message: body.message,
        bookingId: body.bookingId,
        businessId: null,
      }),
    );
    return { id };
  }
  @Get('refunds/:id')
  @Contract({ response: refundView })
  async getRefund(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    const r = await this.db.refund.findFirst({
      where: {
        id,
        payment: { order: { OR: [{ booking: mine(p) }, { bookingId: null, hold: ownerOf(p) }] } },
      },
    });
    if (!r) throw notFound('Refund');
    return refundOf(r);
  }
}

/** Messages from the payment company. Only the signature over the exact bytes counts, not who sent the request. */
@ApiTags('payments')
@Public()
@Controller('webhooks')
export class WebhookController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(GATEWAY) private readonly gateway: Gateway,
  ) {}
  @Post('payment')
  @HttpCode(200)
  @Contract({ auth: false })
  async payment(@Req() req: RawBodyRequest<Request>, @Headers() headers: Record<string, string>) {
    const event = req.rawBody && this.gateway.readWebhook(req.rawBody, headers);
    if (!event) throw new AppError('FORBIDDEN', 'The signature is not valid');
    await applyGatewayEvent(this.db, this.gateway, event, this.config);
  }
}

/** The stand-in payment page's buttons. Only registered in development and test. */
@ApiExcludeController()
@GuestOk()
@Controller('dev/payments')
export class TestPayController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(GATEWAY) private readonly gateway: Gateway,
    private readonly money: MoneyService,
  ) {}
  @Post(':id')
  @HttpCode(200)
  async act(
    @CurrentParty() p: Party,
    @Param('id', IdParam) id: string,
    @Body(new Zod(testPayInput)) { result }: z.output<typeof testPayInput>,
  ) {
    await this.money.order(p, id);
    const { gatewayOrderId } = await this.db.paymentOrder.findUniqueOrThrow({ where: { id } });
    if (!(this.gateway instanceof SimulatedGateway) || !gatewayOrderId) throw notFound('Payment');
    const message = await this.gateway.act(gatewayOrderId, result);
    // The same check and the same code as for a message that comes from outside.
    const event = message && this.gateway.readWebhook(message.raw, message.headers);
    if (!event) throw notFound('Payment');
    await applyGatewayEvent(this.db, this.gateway, event, this.config);
    return this.money.order(p, id);
  }
}

/** Money at the shop. What staff type in is always marked as their word. */
@ApiTags('provider')
@Controller('provider')
export class ShopMoneyController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly money: MoneyService,
  ) {}
  private async at(
    userId: string,
    bookingId: string,
    ...anyOf: Parameters<AccessService['requireBranch']>[2][]
  ) {
    const b = await this.db.booking.findUnique({ where: { id: bookingId } });
    if (!b) throw notFound('Booking');
    const { permissions } = await this.access.requireBranch(userId, b.branchId, ...anyOf);
    return { b, permissions };
  }
  private async view(userId: string, bookingId: string): Promise<ShopMoneyView> {
    const { permissions } = await this.at(
      userId,
      bookingId,
      'payments.record',
      'payments.view',
      'refunds.request',
    );
    return {
      ...(await moneyOf(this.db, bookingId)),
      canRecord: permissions.has('payments.record'),
      canRefund: permissions.has('refunds.request'),
    };
  }

  @Get('bookings/:id/payments')
  @Contract({ response: shopMoneyView })
  one(@CurrentUser() { userId }: Principal, @Param('id', IdParam) id: string) {
    return this.view(userId, id);
  }
  @Post('bookings/:id/payments')
  @ApiHeader(KEY)
  @Contract({ body: recordPaymentInput, response: shopMoneyView, status: 201 })
  async record(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @IdempotencyKey() key: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(recordPaymentInput)) body: z.output<typeof recordPaymentInput>,
  ) {
    await this.at(userId, id, 'payments.record');
    await idempotent(
      this.db,
      { actor: `user:${userId}`, operation: `payment.record:${id}`, key, request: body },
      (tx) =>
        recordAtShop(tx, { bookingId: id, ...body, actor: { kind: 'STAFF', userId, traceId } }).then((p) => ({
          id: p.id,
        })),
    );
    return this.view(userId, id);
  }
  /** Takes back an entry made by mistake. Both stay in the books. */
  @Post('payments/:id/undo')
  @HttpCode(200)
  @Contract({ response: shopMoneyView })
  async undo(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
  ) {
    const p = await this.db.payment.findUnique({ where: { id }, include: { order: true } });
    if (!p?.order.bookingId) throw notFound('Payment');
    const { permissions } = await this.at(userId, p.order.bookingId, 'payments.record');
    if (
      p.recordedById !== userId &&
      !permissions.has('refunds.request') &&
      !permissions.has('branch.settings')
    )
      throw new AppError('FORBIDDEN', 'Only the person who wrote this down, or a manager, can correct it');
    await withTx(this.db, (tx) =>
      undoAtShop(tx, { paymentId: id, actor: { kind: 'STAFF', userId, traceId } }),
    );
    return this.view(userId, p.order.bookingId);
  }
  @Post('bookings/:id/refund')
  @ApiHeader(KEY)
  @Contract({ body: shopRefundInput, response: shopMoneyView, status: 201 })
  async refund(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @IdempotencyKey() key: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(shopRefundInput)) body: z.output<typeof shopRefundInput>,
  ) {
    await this.at(userId, id, 'refunds.request');
    await idempotent(
      this.db,
      { actor: `user:${userId}`, operation: `refund:${id}`, key, request: body },
      (tx) =>
        refundBooking(tx, {
          bookingId: id,
          ...body,
          reason: 'GOODWILL',
          actor: { kind: 'STAFF', userId, traceId },
        }).then(() => ({ ok: true })),
    );
    return this.view(userId, id);
  }
  /** Staff gave the money back at the counter. */
  @Post('refunds/:id/handed-back')
  @HttpCode(200)
  @Contract({ response: shopMoneyView })
  async done(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
  ) {
    const r = await this.db.refund.findUnique({
      where: { id },
      include: { payment: { include: { order: true } } },
    });
    if (!r?.payment.order.bookingId) throw notFound('Refund');
    const bookingId = r.payment.order.bookingId;
    await this.at(userId, bookingId, 'payments.record');
    await withTx(this.db, (tx) =>
      handedBack(tx, { refundId: id, actor: { kind: 'STAFF', userId, traceId } }),
    );
    return this.view(userId, bookingId);
  }

  @Get('branches/:id/payments')
  @Contract({ response: shopPayments })
  async list(
    @CurrentUser() { userId }: Principal,
    @Param('id', IdParam) id: string,
    @Query(new Zod(rangeQuery)) q: z.output<typeof rangeQuery>,
  ) {
    const { branch } = await this.access.requireBranch(userId, id, 'payments.view');
    return this.money.shop(branch, q);
  }
  @Get('branches/:id/payments.csv')
  async file(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Query(new Zod(rangeQuery)) q: z.output<typeof rangeQuery>,
  ) {
    const { branch } = await this.access.requireBranch(userId, id, 'payments.view');
    await audit(this.db, {
      actorId: userId,
      action: 'payments.exported',
      targetType: 'branch',
      targetId: id,
      businessId: branch.businessId,
      branchId: id,
      changes: q,
      traceId,
    });
    return this.money.csv({ branchId: id }, q, branch.timezone, branch.dayEndsMin);
  }
}
