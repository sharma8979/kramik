import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Ip,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  acceptOffer,
  callSeen,
  cancel,
  checkIn,
  confirmHold,
  createHold,
  customerPin,
  decideQuote,
  declineOffer,
  defer,
  deferOptions,
  digest,
  etaOfPlan,
  idempotent,
  joinWaitlist,
  leaveWaitlist,
  offerBooking,
  randomToken,
  rateLimit,
  releaseHold,
  reschedule,
  rescheduleSlots,
  withTx,
  type Config,
  type Db,
  type Redis,
} from '@kramik/server';
import {
  availabilityQuery,
  availabilityView,
  bookingInput,
  bookingView,
  cancelInput,
  checkInInput,
  DEFER_MINUTES,
  deferInput,
  deferOption,
  holdInput,
  holdView,
  pinView,
  quoteDecisionInput,
  rescheduleInput,
  rescheduleQuery,
  rescheduleView,
  shareView,
  waitlistInput,
  type CheckInInput,
  type DeferOption,
  type HoldInput,
  type RescheduleView,
  type ShareView,
} from '@kramik/shared';
import { z } from 'zod';
import { CONFIG, DB, REDIS } from '../../common/tokens';
import {
  Contract,
  CurrentParty,
  GuestOk,
  IdempotencyKey,
  IdParam,
  Public,
  TraceId,
  Zod,
  type Party,
} from '../../common/http';
import { BookingsService } from './bookings.service';
import { actorOf, ownerOf, scopeOf } from './party';

const KEY = { name: 'Idempotency-Key', required: true, schema: { type: 'string' as const } };

@ApiTags('booking')
@Controller()
export class AvailabilityController {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly bookings: BookingsService,
  ) {}

  @Public()
  @Get('branches/:id/availability')
  @Contract({ response: availabilityView, auth: false })
  async availability(
    @Ip() ip: string,
    @Param('id', IdParam) id: string,
    @Query(new Zod(availabilityQuery)) q: z.output<typeof availabilityQuery>,
  ) {
    await rateLimit(this.redis, `times:${ip}`, 240, 60);
    return this.bookings.availability(id, q);
  }
}

/** Every write locks the branch, checks the state machine on the server and commits its event with the change. */
@ApiTags('booking')
@GuestOk()
@Controller()
export class BookingsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    private readonly bookings: BookingsService,
  ) {}

  @Post('booking-holds')
  @Contract({ body: holdInput, response: holdView, status: 201 })
  async hold(@CurrentParty() p: Party, @Body(new Zod(holdInput)) body: HoldInput) {
    await rateLimit(this.redis, `hold:${scopeOf(p)}`, 30, 600);
    if (body.rebookOfId) await this.bookings.owned(p, body.rebookOfId);
    const { id } = await withTx(this.db, (tx) => createHold(tx, body, ownerOf(p), this.config));
    return this.bookings.hold(p, id);
  }
  @Get('booking-holds/:id')
  @Contract({ response: holdView })
  getHold(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    return this.bookings.hold(p, id);
  }
  @Delete('booking-holds/:id')
  @Contract({})
  async release(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    await withTx(this.db, (tx) => releaseHold(tx, id, ownerOf(p)));
  }

  @Post('bookings')
  @ApiHeader(KEY)
  @Contract({ body: bookingInput, response: bookingView, status: 201 })
  async book(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @IdempotencyKey() key: string,
    @Body(new Zod(bookingInput)) body: z.output<typeof bookingInput>,
  ) {
    const { result } = await idempotent(
      this.db,
      { actor: scopeOf(p), operation: 'booking.confirm', key, request: body },
      async (tx) => ({
        id: await confirmHold(
          tx,
          {
            holdId: body.holdId,
            owner: ownerOf(p),
            actor: actorOf(p, traceId),
            attendee: body.attendeeId
              ? { id: body.attendeeId }
              : body.attendee && { name: body.attendee.name, relationship: body.attendee.relationship },
          },
          this.config,
        ),
      }),
    );
    return this.bookings.view(p, result.id);
  }
  @Get('bookings/:id')
  @Contract({ response: bookingView })
  one(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    return this.bookings.view(p, id);
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @Contract({ body: cancelInput, response: bookingView })
  async cancel(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(cancelInput)) body: z.output<typeof cancelInput>,
  ) {
    await this.bookings.owned(p, id);
    await withTx(this.db, (tx) =>
      cancel(tx, { bookingId: id, actor: actorOf(p, traceId), ...body }, this.config),
    );
    return this.bookings.view(p, id);
  }

  @Get('bookings/:id/reschedule-options')
  @Contract({ response: rescheduleView })
  async times(
    @CurrentParty() p: Party,
    @Param('id', IdParam) id: string,
    @Query(new Zod(rescheduleQuery)) q: z.output<typeof rescheduleQuery>,
  ): Promise<RescheduleView> {
    const b = await this.bookings.owned(p, id);
    const { board, onlyDay, slots } = await rescheduleSlots(this.db, b, 'CUSTOMER', {
      at: q.date,
      staffId: q.staffId,
    });
    return {
      today: board.branch.today,
      date: board.branch.date,
      lastDate: board.branch.lastDate,
      timezone: board.branch.timezone,
      sameDayOnly: onlyDay,
      slots:
        b.status === 'SCHEDULED'
          ? slots.map((s) => ({
              startAt: new Date(s.start).toISOString(),
              endAt: new Date(s.end).toISOString(),
            }))
          : [],
    };
  }
  @Post('bookings/:id/reschedule')
  @HttpCode(200)
  @ApiHeader(KEY)
  @Contract({ body: rescheduleInput, response: bookingView })
  async reschedule(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @IdempotencyKey() key: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(rescheduleInput)) body: z.output<typeof rescheduleInput>,
  ) {
    await this.bookings.owned(p, id);
    await idempotent(
      this.db,
      { actor: scopeOf(p), operation: `booking.reschedule:${id}`, key, request: body },
      async (tx) => {
        await reschedule(tx, { bookingId: id, actor: actorOf(p, traceId), ...body }, this.config);
        return { id };
      },
    );
    return this.bookings.view(p, id);
  }

  @Get('bookings/:id/defer-options')
  @Contract({ response: z.array(deferOption) })
  async later(@CurrentParty() p: Party, @Param('id', IdParam) id: string): Promise<DeferOption[]> {
    const { board, options } = await deferOptions(this.db, await this.bookings.owned(p, id), DEFER_MINUTES);
    return options.flatMap((o) => {
      const eta = etaOfPlan(o.assignment, board!.branch, this.config.QUEUE_STALE_AFTER_SECONDS);
      return eta ? { minutes: o.minutes as DeferOption['minutes'], eta } : [];
    });
  }
  @Post('bookings/:id/defer')
  @HttpCode(200)
  @Contract({ body: deferInput, response: bookingView })
  async defer(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(deferInput)) { minutes }: z.output<typeof deferInput>,
  ) {
    await this.bookings.owned(p, id);
    await withTx(this.db, (tx) =>
      defer(tx, { bookingId: id, minutes, actor: actorOf(p, traceId) }, this.config),
    );
    return this.bookings.view(p, id);
  }
  /** Sent by the page when it shows "Your turn". A no-show needs this, or staff confirming they told the customer. */
  @Post('bookings/:id/call-seen')
  @HttpCode(200)
  @Contract({})
  async seen(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    await this.bookings.owned(p, id);
    await withTx(this.db, (tx) => callSeen(tx, id));
  }

  /** The customer says they are here, with the code on the shop's screen or their phone's position. */
  @Post('bookings/:id/check-in')
  @HttpCode(200)
  @Contract({ body: checkInInput, response: bookingView })
  async arrive(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(checkInInput)) proof: CheckInInput,
  ) {
    await this.bookings.owned(p, id);
    await rateLimit(this.redis, `arrive:${scopeOf(p)}`, 20, 600);
    await withTx(this.db, (tx) =>
      checkIn(tx, { bookingId: id, actor: actorOf(p, traceId), proof }, this.config),
    );
    return this.bookings.view(p, id);
  }

  /**
   * The only place a PIN ever leaves the server: to the booking's own customer, when it can be used. Staff, live
   * messages, notifications and logs never have it.
   */
  @Get('bookings/:id/pin')
  @Header('Cache-Control', 'no-store')
  @Contract({ response: pinView })
  async pin(@CurrentParty() p: Party, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    await this.bookings.owned(p, id);
    await rateLimit(this.redis, `pin:${scopeOf(p)}`, 60, 600);
    return withTx(this.db, (tx) =>
      customerPin(tx, { bookingId: id, actor: actorOf(p, traceId) }, this.config),
    );
  }
  /** Replaces the PIN, for example after someone else saw it. The old one stops working at once. */
  @Post('bookings/:id/pin/reissue')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Contract({ response: pinView })
  async newPin(@CurrentParty() p: Party, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    await this.bookings.owned(p, id);
    await rateLimit(this.redis, `pin-new:${id}`, 5, 600);
    return withTx(this.db, (tx) =>
      customerPin(tx, { bookingId: id, actor: actorOf(p, traceId), renew: true }, this.config),
    );
  }

  /** Answers a price for drop-off work. The amount is repeated, so nobody agrees to one they did not see. */
  @Post('bookings/:id/quotes/:quoteId')
  @HttpCode(200)
  @Contract({ body: quoteDecisionInput, response: bookingView })
  async quote(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Param('quoteId', IdParam) quoteId: string,
    @Body(new Zod(quoteDecisionInput)) body: z.output<typeof quoteDecisionInput>,
  ) {
    await this.bookings.owned(p, id);
    await withTx(this.db, (tx) =>
      decideQuote(tx, { bookingId: id, quoteId, ...body, actor: actorOf(p, traceId) }),
    );
    return this.bookings.view(p, id);
  }

  /** A read-only link for family. A new link replaces the old one. */
  @Post('bookings/:id/share')
  @Contract({ response: shareView, status: 201 })
  async share(@CurrentParty() p: Party, @Param('id', IdParam) id: string): Promise<ShareView> {
    const b = await this.bookings.owned(p, id);
    await rateLimit(this.redis, `share:${scopeOf(p)}`, 20, 3600);
    const token = randomToken();
    const expiresAt = new Date(Math.max(Date.now(), b.scheduledEnd?.getTime() ?? 0) + 86_400_000);
    await withTx(this.db, async (tx) => {
      await tx.bookingShare.updateMany({
        where: { bookingId: id, revokedAt: null, claimable: false },
        data: { revokedAt: new Date() },
      });
      await tx.bookingShare.create({ data: { bookingId: id, tokenDigest: digest(token), expiresAt } });
    });
    return { path: `/g/${token}`, expiresAt: expiresAt.toISOString() };
  }
  @Delete('bookings/:id/share')
  @Contract({})
  async unshare(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    await this.bookings.owned(p, id);
    await this.db.bookingShare.updateMany({
      where: { bookingId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  @Post('waitlist')
  @Contract({ body: waitlistInput, response: bookingView, status: 201 })
  async wait(
    @CurrentParty() p: Party,
    @Body(new Zod(waitlistInput)) { bookingId }: z.output<typeof waitlistInput>,
  ) {
    await this.bookings.owned(p, bookingId);
    await withTx(this.db, (tx) => joinWaitlist(tx, bookingId));
    return this.bookings.view(p, bookingId);
  }
  @Delete('waitlist/:bookingId')
  @Contract({ response: bookingView })
  async unwait(@CurrentParty() p: Party, @Param('bookingId', IdParam) id: string) {
    await this.bookings.owned(p, id);
    await withTx(this.db, (tx) => leaveWaitlist(tx, id));
    return this.bookings.view(p, id);
  }
  @Post('slot-offers/:id/accept')
  @HttpCode(200)
  @Contract({ response: bookingView })
  async accept(@CurrentParty() p: Party, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    const { id: bookingId } = await this.bookings.owned(p, await offerBooking(this.db, id));
    await withTx(this.db, (tx) => acceptOffer(tx, { offerId: id, actor: actorOf(p, traceId) }, this.config));
    return this.bookings.view(p, bookingId);
  }
  @Post('slot-offers/:id/decline')
  @HttpCode(200)
  @Contract({ response: bookingView })
  async decline(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    const { id: bookingId } = await this.bookings.owned(p, await offerBooking(this.db, id));
    await withTx(this.db, (tx) => declineOffer(tx, id));
    return this.bookings.view(p, bookingId);
  }
}
