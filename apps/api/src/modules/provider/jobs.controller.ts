import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { jobActions } from '@kramik/domain';
import {
  advanceJob,
  audit,
  JOB_INCLUDE,
  jobFacts,
  withTx,
  type Checked,
  type Config,
  type Db,
} from '@kramik/server';
import {
  dropOffLimitInput,
  jobActionInput,
  jobBoard,
  jobListQuery,
  type JobActionInput,
  type JobBoard,
} from '@kramik/shared';
import type { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { CONFIG, DB } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { customerLabel, QueueService } from './queue.service';

/** Work that customers leave at the shop. Its steps are checked on the server under the same lock as the queue. */
@ApiTags('provider')
@Controller('provider')
export class JobsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    private readonly access: AccessService,
    private readonly queue: QueueService,
  ) {}

  @Get('branches/:id/jobs')
  @Contract({ response: jobBoard })
  async list(
    @CurrentUser() { userId }: Principal,
    @Param('id', IdParam) id: string,
    @Query(new Zod(jobListQuery)) { scope }: z.output<typeof jobListQuery>,
  ): Promise<JobBoard> {
    const { branch, permissions } = await this.access.requireBranch(userId, id, 'queue.view');
    const [s] = await this.db.$queryRaw<{ now: Date; today: string; modes: string[]; isDemo: boolean }[]>`
      SELECT clock_timestamp() now, business_day(clock_timestamp(), br.timezone, br.day_ends_min)::text today, branch_modes(br.id) modes,
        b.is_demo "isDemo"
      FROM branches br JOIN businesses b ON b.id = br.business_id WHERE br.id = ${id}::uuid`;
    const rows = await this.db.booking.findMany({
      where: {
        branchId: id,
        mode: 'DROP_OFF',
        status: { in: scope === 'open' ? ['SCHEDULED', 'IN_SERVICE'] : ['COMPLETED', 'CANCELLED'] },
      },
      include: {
        ...JOB_INCLUDE,
        bookingItems: { include: { serviceVersion: { include: { service: true } } } },
        queueEntry: true,
        attendee: true,
        customer: true,
        guestSession: true,
      },
      orderBy: scope === 'open' ? { scheduledStart: 'asc' } : { updatedAt: 'desc' },
      take: scope === 'open' ? 200 : 50,
    });
    const { now, today, modes, isDemo } = s!;
    const canOperate = permissions.has('queue.operate');
    return {
      branch: {
        id,
        name: branch.name,
        businessName: branch.business.name,
        isDemo,
        timezone: branch.timezone,
        enabled: modes.includes('DROP_OFF'),
        perDay: branch.dropOffPerDay,
      },
      now: now.toISOString(),
      today,
      canOperate,
      canExcept: permissions.has('service.start_exception'),
      jobs: rows.map((b) => {
        const f = jobFacts(b);
        const last = f.events.at(-1);
        const noPhone = !b.customerId && !b.guestSessionId;
        const running = b.status === 'SCHEDULED' || b.status === 'IN_SERVICE' || f.stage === 'COLLECTED';
        return {
          bookingId: b.id,
          reference: b.reference,
          token: b.queueEntry!.tokenNumber,
          status: b.status,
          customer: customerLabel(b),
          noPhone,
          services: b.bookingItems.map((i) => i.serviceVersion.service.name),
          day: b.queueEntry!.queueDate.toISOString().slice(0, 10),
          stage: f.stage,
          estimatedPickup: f.estimatedPickup?.toISOString() ?? null,
          overdue:
            !!f.estimatedPickup &&
            f.estimatedPickup < now &&
            !!f.stage &&
            !['READY', 'COLLECTED', 'CLOSED'].includes(f.stage),
          note: last?.note ?? null,
          agreedMinor: f.agreedMinor,
          quote: f.pending && { amountMinor: f.pending.amountMinor, description: f.pending.description },
          actions: canOperate && running ? jobActions(f).filter((a) => a !== 'APPROVE' || noPhone) : [],
          updatedAt: (last?.createdAt ?? b.createdAt).toISOString(),
        };
      }),
    };
  }

  @Post('bookings/:id/job')
  @HttpCode(200)
  @Contract({ body: jobActionInput })
  async act(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(jobActionInput)) input: JobActionInput,
  ) {
    await this.queue.operable(userId, id);
    const { rights } = await this.queue.servable(userId, id);
    const r: Checked = await withTx(this.db, (tx) =>
      advanceJob(
        tx,
        { bookingId: id, input, rights, actor: { kind: 'STAFF', userId, traceId } },
        this.config,
      ),
    );
    if (!r.ok) throw r.error;
  }

  /** How many drop-offs can be booked online for one day. */
  @Post('branches/:id/drop-off-limit')
  @HttpCode(200)
  @Contract({ body: dropOffLimitInput })
  async limit(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(dropOffLimitInput)) { perDay }: z.output<typeof dropOffLimitInput>,
  ) {
    const { branch } = await this.access.requireBranch(userId, id, 'branch.settings');
    await withTx(this.db, async (tx) => {
      await tx.branch.update({ where: { id }, data: { dropOffPerDay: perDay } });
      await audit(tx, {
        actorId: userId,
        action: 'branch.drop_off_limit',
        targetType: 'branch',
        targetId: id,
        businessId: branch.businessId,
        branchId: id,
        changes: { from: branch.dropOffPerDay, to: perDay },
        traceId,
      });
    });
  }
}
