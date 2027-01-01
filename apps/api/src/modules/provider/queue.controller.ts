import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  arrivalCode,
  assign,
  audit,
  call,
  cancel,
  checkInByStaff,
  completeService,
  defer,
  digest,
  idempotent,
  lockBranch,
  noShow,
  notFound,
  prioritise,
  randomToken,
  recalculate,
  reschedule,
  rescheduleSlots,
  setDisplay,
  startByException,
  startService,
  touch,
  walkIn,
  withTx,
  type Actor,
  type Checked,
  type Config,
  type Db,
  type Tx,
} from '@kramik/server';
import {
  activityView,
  admissionsInput,
  assignInput,
  boardQuery,
  boardView,
  calendarQuery,
  calendarView,
  checkInCodeView,
  completeInput,
  deferInput,
  displayLinkView,
  noShowInput,
  priorityInput,
  rescheduleQuery,
  rescheduleView,
  staffCancelInput,
  staffRescheduleInput,
  startExceptionInput,
  startInput,
  walkInInput,
  walkInView,
  type ActivityView,
  type CheckInCodeView,
  type DisplayLinkView,
  type PolicyRules,
  type RescheduleView,
  type WalkInView,
} from '@kramik/shared';
import { z } from 'zod';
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
const displayInput = z.object({ enabled: z.boolean() }).strict();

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

  @Get('branches/:id/activity')
  @Contract({ response: activityView })
  activity(@CurrentUser() { userId }: Principal, @Param('id', IdParam) id: string): Promise<ActivityView> {
    return this.queue.activity(userId, id);
  }
  /** The arrival code for a phone, tablet or screen at the counter. It changes every minute. */
  @Get('branches/:id/check-in-code')
  @Contract({ response: checkInCodeView })
  async checkInCode(
    @CurrentUser() { userId }: Principal,
    @Param('id', IdParam) id: string,
  ): Promise<CheckInCodeView> {
    await this.access.requireBranch(userId, id, 'queue.operate');
    const now = new Date();
    const { path, expiresAt } = arrivalCode(this.config, id, now);
    return { path, expiresAt: expiresAt.toISOString(), now: now.toISOString() };
  }
  @Get('branches/:id/display')
  @Contract({ response: displayLinkView })
  async display(
    @CurrentUser() { userId }: Principal,
    @Param('id', IdParam) id: string,
  ): Promise<DisplayLinkView> {
    const { branch } = await this.access.requireBranch(userId, id, 'branch.settings');
    return { enabled: branch.displayEnabled, path: null };
  }
  /** Makes a link for the screen in the shop. A new link ends the old one; turning it off ends both. */
  @Post('branches/:id/display')
  @HttpCode(200)
  @Contract({ body: displayInput, response: displayLinkView })
  async setDisplay(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(displayInput)) { enabled }: z.output<typeof displayInput>,
  ): Promise<DisplayLinkView> {
    const { branch } = await this.access.requireBranch(userId, id, 'branch.settings');
    const token = enabled ? randomToken() : null;
    await withTx(this.db, (tx) =>
      setDisplay(tx, {
        branchId: id,
        businessId: branch.businessId,
        tokenDigest: token && digest(token),
        actor: { kind: 'STAFF', userId, traceId },
      }),
    );
    return { enabled, path: token && `/display/${token}` };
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
  /** One person, chair or room gets nobody new. Appointments stay, and so does everyone who chose this person. */
  @Post('resources/:id/admissions')
  @HttpCode(200)
  @Contract({ body: admissionsInput })
  async pauseResource(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(admissionsInput)) { paused }: z.output<typeof admissionsInput>,
  ) {
    const r = await this.db.resource.findUnique({ where: { id }, select: { branchId: true } });
    if (!r) throw notFound('Resource');
    const { branch } = await this.access.requireBranch(userId, r.branchId, 'queue.operate', 'staff.manage');
    await withTx(this.db, async (tx) => {
      await lockBranch(tx, branch.id);
      const now = await tx.resource.findUniqueOrThrow({ where: { id } });
      if (now.status === 'ARCHIVED') throw notFound('Resource');
      const status = paused ? 'PAUSED' : 'ACTIVE';
      if (now.status === status) return;
      await tx.resource.update({ where: { id }, data: { status } });
      if (now.staffId) await tx.staff.update({ where: { id: now.staffId }, data: { status } });
      await audit(tx, {
        actorId: userId,
        action: paused ? 'resource.paused' : 'resource.resumed',
        targetType: 'resource',
        targetId: id,
        businessId: branch.businessId,
        branchId: branch.id,
        traceId,
      });
      await this.refresh(tx, branch.id, traceId);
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
  /** A wrong PIN is saved before it is refused, so tries cannot be repeated without limit. */
  @Post('bookings/:id/start')
  @HttpCode(200)
  @Contract({ body: startInput })
  async start(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(startInput)) { pin }: z.output<typeof startInput>,
  ) {
    const { reach } = await this.queue.servable(userId, id);
    const r: Checked = await withTx(this.db, (tx) =>
      startService(tx, { bookingId: id, pin, reach, actor: { kind: 'STAFF', userId, traceId } }, this.config),
    );
    if (!r.ok) throw r.error;
  }
  @Post('bookings/:id/start-exception')
  @HttpCode(200)
  @Contract({ body: startExceptionInput })
  async startException(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(startExceptionInput)) body: z.output<typeof startExceptionInput>,
  ) {
    const rights = await this.queue.servable(userId, id);
    await withTx(this.db, (tx) =>
      startByException(
        tx,
        { bookingId: id, ...body, ...rights, actor: { kind: 'STAFF', userId, traceId } },
        this.config,
      ),
    );
  }
  @Post('bookings/:id/complete')
  @HttpCode(200)
  @Contract({ body: completeInput })
  async complete(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(completeInput)) input: z.output<typeof completeInput>,
  ) {
    const { reach } = await this.queue.servable(userId, id);
    await withTx(this.db, (tx) =>
      completeService(
        tx,
        { bookingId: id, input, reach, actor: { kind: 'STAFF', userId, traceId } },
        this.config,
      ),
    );
  }
  /** Clinical staff move someone ahead for care. The reason stays in the shop's own record. */
  @Post('bookings/:id/priority')
  @HttpCode(200)
  @Contract({ body: priorityInput })
  async priority(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(priorityInput)) { reason }: z.output<typeof priorityInput>,
  ) {
    const { branchId } = await this.queue.operable(p.userId, id);
    await this.access.requireBranch(p.userId, branchId, 'clinical.override');
    await withTx(this.db, (tx) =>
      prioritise(
        tx,
        { bookingId: id, reason, actor: { kind: 'STAFF', userId: p.userId, traceId } },
        this.config,
      ),
    );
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
