import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  assign,
  audit,
  call,
  cancel,
  checkInByStaff,
  defer,
  digest,
  idempotent,
  lockBranch,
  noShow,
  randomToken,
  recalculate,
  reschedule,
  rescheduleSlots,
  touch,
  walkIn,
  withTx,
  type Actor,
  type Config,
  type Db,
  type Tx,
} from '@kramik/server';
import {
  admissionsInput,
  assignInput,
  boardQuery,
  boardView,
  calendarQuery,
  calendarView,
  deferInput,
  noShowInput,
  rescheduleQuery,
  rescheduleView,
  staffCancelInput,
  staffRescheduleInput,
  walkInInput,
  walkInView,
  type PolicyRules,
  type RescheduleView,
  type WalkInView,
} from '@kramik/shared';
import type { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { CONFIG, DB } from '../../common/tokens';
import {
  Contract,
  CurrentUser,
  IdempotencyKey,
  IdParam,
  TraceId,
  Zod,
  type Principal,
} from '../../common/http';
import { QueueService } from './queue.service';

const KEY = { name: 'Idempotency-Key', required: true, schema: { type: 'string' as const } };
const CLAIM_HOURS = 24;

/**
 * Running the queue. Each action re-checks the person's role for that branch, then the state machine under the
 * branch lock, and leaves a history entry, an audit entry and an event.
 */
@ApiTags('provider')
@Controller('provider')
export class QueueController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    private readonly access: AccessService,
    private readonly queue: QueueService,
  ) {}

  @Get('branches/:id/queue')
  @Contract({ response: boardView })
  board(
    @CurrentUser() { userId }: Principal,
    @Param('id', IdParam) id: string,
    @Query(new Zod(boardQuery)) { date }: z.output<typeof boardQuery>,
  ) {
    return this.queue.board(userId, id, date);
  }
  @Get('branches/:id/calendar')
  @Contract({ response: calendarView })
  calendar(
    @CurrentUser() { userId }: Principal,
    @Param('id', IdParam) id: string,
    @Query(new Zod(calendarQuery)) { from, days }: z.output<typeof calendarQuery>,
  ) {
    return this.queue.calendar(userId, id, from, days);
  }

  /** Sent every minute while staff have the queue open. Without it, customers stop seeing live estimates. */
  @Post('branches/:id/heartbeat')
  @HttpCode(200)
  @Contract({})
  async heartbeat(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
  ) {
    await this.access.requireBranch(userId, id, 'queue.operate');
    const stale = await this.queue.wasStale(id);
    await withTx(this.db, async (tx) => {
      await lockBranch(tx, id);
      await touch(tx, id);
      if (stale) await this.refresh(tx, id, traceId);
    });
  }
  @Post('branches/:id/admissions')
  @HttpCode(200)
  @Contract({ body: admissionsInput })
  async admissions(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(admissionsInput)) { paused }: z.output<typeof admissionsInput>,
  ) {
    const { branch } = await this.access.requireBranch(userId, id, 'queue.operate', 'branch.settings');
    await withTx(this.db, async (tx) => {
      await lockBranch(tx, id);
      await tx.branch.update({ where: { id }, data: { admissionsPaused: paused } });
      await audit(tx, {
        actorId: userId,
        action: paused ? 'admissions.paused' : 'admissions.resumed',
        targetType: 'branch',
        targetId: id,
        businessId: branch.businessId,
        branchId: id,
        traceId,
      });
      await this.refresh(tx, id, traceId);
    });
  }
  private refresh(tx: Tx, branchId: string, traceId: string) {
    return recalculate(tx, branchId, {
      changed: true,
      staleAfterSeconds: this.config.QUEUE_STALE_AFTER_SECONDS,
      traceId,
    });
  }

  @Post('walk-ins')
  @ApiHeader(KEY)
  @Contract({ body: walkInInput, response: walkInView, status: 201 })
  async walkIn(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @IdempotencyKey() key: string,
    @Body(new Zod(walkInInput)) body: z.output<typeof walkInInput>,
  ): Promise<WalkInView> {
    await this.access.requireBranch(userId, body.branchId, 'queue.operate');
    const { result } = await idempotent(
      this.db,
      { actor: `user:${userId}`, operation: 'walk_in.create', key, request: body },
      async (tx) => ({
        id: await walkIn(tx, { ...body, actor: { kind: 'STAFF', userId, traceId } }, this.config),
      }),
    );
    const b = await this.db.booking.findUniqueOrThrow({
      where: { id: result.id },
      include: { queueEntry: true },
    });
    return {
      bookingId: b.id,
      token: b.queueEntry!.tokenNumber,
      claimPath: await this.claimLink(b.id, b.scheduledEnd),
    };
  }
  /** A new link replaces the earlier one, so a mistyped or lost link stops working. */
  private async claimLink(bookingId: string, end: Date | null) {
    const token = randomToken();
    await withTx(this.db, async (tx) => {
      await tx.bookingShare.updateMany({
        where: { bookingId, claimable: true, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.bookingShare.create({
        data: {
          bookingId,
          tokenDigest: digest(token),
          claimable: true,
          expiresAt: new Date(Math.max(Date.now(), end?.getTime() ?? 0) + CLAIM_HOURS * 3600_000),
        },
      });
    });
    return `/g/${token}`;
  }

  private async act(p: Principal, traceId: string, id: string, fn: (tx: Tx, actor: Actor) => Promise<void>) {
    await this.queue.operable(p.userId, id);
    await withTx(this.db, (tx) => fn(tx, { kind: 'STAFF', userId: p.userId, traceId }));
  }
  @Post('bookings/:id/call')
  @HttpCode(200)
  @Contract({})
  call(@CurrentUser() p: Principal, @TraceId() t: string, @Param('id', IdParam) id: string) {
    return this.act(p, t, id, (tx, actor) => call(tx, { bookingId: id, actor }, this.config));
  }
  @Post('bookings/:id/check-in')
  @HttpCode(200)
  @Contract({})
  checkIn(@CurrentUser() p: Principal, @TraceId() t: string, @Param('id', IdParam) id: string) {
    return this.act(p, t, id, (tx, actor) => checkInByStaff(tx, { bookingId: id, actor }, this.config));
  }
  @Post('bookings/:id/no-show')
  @HttpCode(200)
  @Contract({ body: noShowInput })
  noShow(
    @CurrentUser() p: Principal,
    @TraceId() t: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(noShowInput)) { told }: z.output<typeof noShowInput>,
  ) {
    return this.act(p, t, id, (tx, actor) => noShow(tx, { bookingId: id, actor, told }, this.config));
  }
  @Post('bookings/:id/defer')
  @HttpCode(200)
  @Contract({ body: deferInput })
  defer(
    @CurrentUser() p: Principal,
    @TraceId() t: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(deferInput)) { minutes }: z.output<typeof deferInput>,
  ) {
    return this.act(p, t, id, (tx, actor) => defer(tx, { bookingId: id, minutes, actor }, this.config));
  }
  @Post('bookings/:id/assign')
  @HttpCode(200)
  @Contract({ body: assignInput })
  assign(
    @CurrentUser() p: Principal,
    @TraceId() t: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(assignInput)) body: z.output<typeof assignInput>,
  ) {
    return this.act(p, t, id, (tx, actor) => assign(tx, { bookingId: id, actor, ...body }, this.config));
  }
  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @Contract({ body: staffCancelInput })
  cancel(
    @CurrentUser() p: Principal,
    @TraceId() t: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(staffCancelInput)) { reason }: z.output<typeof staffCancelInput>,
  ) {
    return this.act(p, t, id, (tx, actor) => cancel(tx, { bookingId: id, actor, reason }, this.config));
  }
  @Get('bookings/:id/reschedule-options')
  @Contract({ response: rescheduleView })
  async times(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) id: string,
    @Query(new Zod(rescheduleQuery)) q: z.output<typeof rescheduleQuery>,
  ): Promise<RescheduleView> {
    const { policyVersion, ...b } = await this.queue.operable(p.userId, id);
    const { board, slots } = await rescheduleSlots(
      this.db,
      { ...b, rules: policyVersion.rules as unknown as PolicyRules },
      'STAFF',
      { at: q.date, staffId: q.staffId },
    );
    const s = board.branch;
    return {
      today: s.today,
      date: s.date,
      lastDate: s.lastDate,
      timezone: s.timezone,
      sameDayOnly: false,
      slots:
        b.status === 'SCHEDULED'
          ? slots.map((x) => ({
              startAt: new Date(x.start).toISOString(),
              endAt: new Date(x.end).toISOString(),
            }))
          : [],
    };
  }
  @Post('bookings/:id/reschedule')
  @HttpCode(200)
  @Contract({ body: staffRescheduleInput })
  reschedule(
    @CurrentUser() p: Principal,
    @TraceId() t: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(staffRescheduleInput))
    { startAt, staffId, reason }: z.output<typeof staffRescheduleInput>,
  ) {
    return this.act(p, t, id, (tx, actor) =>
      reschedule(tx, { bookingId: id, startAt, staffId, reason, actor }, this.config),
    );
  }
}
