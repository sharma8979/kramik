import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  audit,
  isOverlap,
  lockBranch,
  notFound,
  Prisma,
  recalculate,
  withTx,
  type Config,
  type Db,
  type Tx,
} from '@kramik/server';
import {
  DAYS,
  type BranchPolicyInput,
  type BranchSetupView,
  type Permission,
  type PolicyRules,
  type UpdateBranchInput,
  type WeeklyHours,
} from '@kramik/shared';
import { AccessService } from '../../common/access.service';
import { CONFIG, DB } from '../../common/tokens';
import { serviceViews } from './service-view';

const SETUP: Permission[] = ['branch.settings', 'catalogue.manage', 'staff.manage'];
export const maskPhone = (p: string | null) => (p ? `${p.slice(0, 3)} ••••• •${p.slice(-4)}` : '');
/** Reviewed facts. Changing one after approval needs re-verification. */
const REVIEWED = ['name', 'addressLine', 'locality', 'city', 'pinCode', 'lat', 'lng'] as const;
export interface Actor {
  userId: string;
  traceId: string;
}

@Injectable()
export class SetupService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    private readonly access: AccessService,
  ) {}

  /**
   * Changes that can move the queue. They take the same branch lock as bookings, so capacity cannot change
   * underneath one, and estimates are worked out again before anyone sees the new settings.
   */
  private change(a: Actor, branchId: string, fn: (tx: Tx) => Promise<void>) {
    return withTx(this.db, async (tx) => {
      await lockBranch(tx, branchId);
      await fn(tx);
      await recalculate(tx, branchId, {
        changed: true,
        staleAfterSeconds: this.config.QUEUE_STALE_AFTER_SECONDS,
        traceId: a.traceId,
      });
    });
  }

  private log(
    tx: Tx,
    a: Actor,
    branch: { id: string; businessId: string },
    action: string,
    target: [string, string],
    changes?: Prisma.InputJsonObject,
  ) {
    return audit(tx, {
      actorId: a.userId,
      action,
      targetType: target[0],
      targetId: target[1],
      businessId: branch.businessId,
      branchId: branch.id,
      changes,
      traceId: a.traceId,
    });
  }
  /** Rules the category allows now: its own latest version, else its parent's. */
  async categoryRules(db: Db | Tx, categoryId: string): Promise<PolicyRules> {
    const c = await db.category.findUniqueOrThrow({ where: { id: categoryId } });
    for (const id of [c.id, c.parentId]) {
      if (!id) continue;
      const v = await db.policyVersion.findFirst({
        where: { categoryId: id, branchId: null, effectiveAt: { lte: new Date() } },
        orderBy: { version: 'desc' },
      });
      if (v) return v.rules as unknown as PolicyRules;
    }
    throw new AppError('CONFLICT', 'This category has no policy yet');
  }

  async view(userId: string, branchId: string): Promise<BranchSetupView> {
    const { branch, permissions } = await this.access.requireBranch(userId, branchId, ...SETUP);
    const now = new Date();
    const [business, services, resources, exceptions, extra, members] = await Promise.all([
      this.db.business.findUniqueOrThrow({ where: { id: branch.businessId }, include: { category: true } }),
      this.db.service.findMany({
        where: { branchId, status: { not: 'ARCHIVED' } },
        include: { serviceVersions: { where: { active: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.db.resource.findMany({
        where: { branchId, status: { not: 'ARCHIVED' } },
        include: {
          staff: true,
          resourceServices: true,
          shifts: { where: { endAt: { gt: now } }, orderBy: { startAt: 'asc' } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.db.availabilityException.findMany({
        where: { branchId, endAt: { gt: now } },
        orderBy: { startAt: 'asc' },
      }),
      this.db.$queryRaw<{ lat: number; lng: number; version: number; own: boolean; rules: PolicyRules }[]>`
        SELECT ST_Y(br.location::geometry) lat, ST_X(br.location::geometry) lng,
          p.version, p.branch_id IS NOT NULL own, p.rules
        FROM branches br JOIN policy_versions p ON p.id = effective_policy_id(br.id) WHERE br.id = ${branchId}::uuid`,
      permissions.has('staff.manage')
        ? this.db.membership.findMany({
            where: {
              businessId: branch.businessId,
              status: { not: 'REVOKED' },
              OR: [{ branchId: null }, { branchId }],
            },
            include: { user: true, role: true, staff: true },
            orderBy: { createdAt: 'asc' },
          })
        : [],
    ]);
    const x = extra[0];
    if (!x) throw new AppError('CONFLICT', 'This category has no policy yet');
    return {
      id: branch.id,
      businessId: business.id,
      businessName: business.name,
      businessStatus: business.verificationStatus,
      clinical: business.category.requiresClinicalVerification,
      active: branch.active,
      permissions: [...permissions],
      details: {
        name: branch.name,
        addressLine: branch.addressLine,
        locality: branch.locality,
        city: branch.city,
        pinCode: branch.pinCode,
        lat: x.lat,
        lng: x.lng,
        contactPhone: branch.contactPhone,
      },
      openingRules: Object.fromEntries(DAYS.map((d) => [d, (branch.openingRules as WeeklyHours)[d] ?? []])),
      accessibility: branch.accessibility as BranchSetupView['accessibility'],
      availability: branch.availability,
      admissionsPaused: branch.admissionsPaused,
      services: serviceViews(services),
      resources: resources.map((r) => ({
        id: r.id,
        staffId: r.staffId,
        type: r.type,
        name: r.staff?.displayName ?? r.name,
        specialty: r.staff?.specialty ?? null,
        status: r.status,
        serviceIds: r.resourceServices.map((s) => s.serviceId),
        scheduledUntil: r.shifts.at(-1)?.endAt.toISOString() ?? null,
        nextShifts: r.shifts
          .slice(0, 14)
          .map((s) => ({ startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString() })),
      })),
      exceptions: exceptions.map((e) => ({
        id: e.id,
        resourceId: e.resourceId,
        type: e.type,
        startAt: e.startAt.toISOString(),
        endAt: e.endAt.toISOString(),
        reason: e.reason,
      })),
      policy: { version: x.version, own: x.own, rules: x.rules },
      policyLimits: await this.categoryRules(this.db, business.categoryId),
      members: members.map((m) => ({
        id: m.id,
        name: m.status === 'ACTIVE' ? m.user.name : null,
        phoneMasked: maskPhone(m.user.phone),
        role: m.role.key,
        status: m.status === 'ACTIVE' ? 'ACTIVE' : 'INVITED',
        branchId: m.branchId,
        staffId: m.staff?.id ?? null,
        you: m.userId === userId,
      })),
    };
  }

  async updateBranch(a: Actor, branchId: string, input: UpdateBranchInput) {
    const { branch } = await this.access.requireBranch(a.userId, branchId, 'branch.settings');
    const { lat, lng, ...columns } = input;
    if ((lat === undefined) !== (lng === undefined))
      throw new AppError('VALIDATION_FAILED', 'Send lat and lng together', {
        fieldErrors: { lat: ['Required'] },
      });
    await this.change(a, branchId, async (tx) => {
      const [now] = await tx.$queryRaw<{ status: string; lat: number; lng: number; dayEndsMin: number }[]>`
        SELECT b.verification_status::text status, ST_Y(br.location::geometry) lat, ST_X(br.location::geometry) lng,
          br.day_ends_min "dayEndsMin"
        FROM branches br JOIN businesses b ON b.id = br.business_id WHERE br.id = ${branchId}::uuid FOR UPDATE`;
      const current = { ...branch, ...now! };
      const moved = REVIEWED.filter((k) => input[k] !== undefined && input[k] !== current[k]);
      const open =
        ['DRAFT', 'REJECTED', 'REVERIFY'].includes(now!.status) ||
        (now!.status === 'VERIFIED' && !branch.active);
      if (moved.length && !open)
        throw new AppError(
          'CONFLICT',
          'The name and address were reviewed. Start re-verification to change them.',
        );
      await tx.branch.update({ where: { id: branchId }, data: columns });
      if (input.openingRules) {
        await this.refuseOutsideHours(tx, branchId);
        await this.refuseOtherDay(tx, branchId, now!.dayEndsMin);
      }
      if (lat !== undefined)
        await tx.$executeRaw`UPDATE branches SET location = ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography WHERE id = ${branchId}::uuid`;
      await this.log(tx, a, branch, 'branch.updated', ['branch', branchId], { fields: Object.keys(input) });
    });
    return this.view(a.userId, branchId);
  }

  /** Adds a version within the category's limits. Bookings keep the version they accepted. */
  async setPolicy(a: Actor, branchId: string, input: BranchPolicyInput) {
    const { branch } = await this.access.requireBranch(a.userId, branchId, 'branch.settings');
    const { categoryId } = await this.db.business.findUniqueOrThrow({ where: { id: branch.businessId } });
    await this.change(a, branchId, async (tx) => {
      const limits = await this.categoryRules(tx, categoryId);
      const fieldErrors: Record<string, string[]> = {};
      if (input.bookingModes.some((m) => !limits.bookingModes.includes(m)))
        fieldErrors.bookingModes = ['This category does not allow one of these ways to book'];
      if (input.cancellation.lateFeePercent > limits.cancellation.lateFeePercent)
        fieldErrors['cancellation.lateFeePercent'] = [`At most ${limits.cancellation.lateFeePercent}%`];
      if (input.cancellation.freeUntilMinutesBefore > limits.cancellation.freeUntilMinutesBefore)
        fieldErrors['cancellation.freeUntilMinutesBefore'] = [
          `At most ${limits.cancellation.freeUntilMinutesBefore} minutes`,
        ];
      if (Object.keys(fieldErrors).length)
        throw new AppError('VALIDATION_FAILED', 'These rules are outside the category limits', {
          fieldErrors,
        });
      const last = await tx.policyVersion.findFirst({ where: { branchId }, orderBy: { version: 'desc' } });
      const v = await tx.policyVersion.create({
        data: {
          categoryId,
          branchId,
          version: (last?.version ?? 0) + 1,
          rules: { ...limits, ...input },
          // The database clock may be a little behind; a version must apply as soon as it is saved.
          effectiveAt: new Date(Date.now() - 60_000),
          createdById: a.userId,
        },
      });
      await this.log(tx, a, branch, 'policy.updated', ['policy_version', v.id], { version: v.version });
    });
    return this.view(a.userId, branchId);
  }

  async createService(
    a: Actor,
    branchId: string,
    data: { name: string; nameHi: string | null; description: string | null },
    version: Omit<Prisma.ServiceVersionUncheckedCreateInput, 'serviceId' | 'version'>,
  ) {
    const { branch } = await this.access.requireBranch(a.userId, branchId, 'catalogue.manage');
    const { categoryId } = await this.db.business.findUniqueOrThrow({ where: { id: branch.businessId } });
    await this.change(a, branchId, async (tx) => {
      const s = await tx.service.create({ data: { branchId, categoryId, ...data } });
      await tx.serviceVersion.create({ data: { ...version, serviceId: s.id, version: 1 } });
      await this.log(tx, a, branch, 'service.created', ['service', s.id]);
    });
    return this.view(a.userId, branchId);
  }

  async updateService(
    a: Actor,
    serviceId: string,
    data: Prisma.ServiceUncheckedUpdateInput,
    terms?: Omit<Prisma.ServiceVersionUncheckedCreateInput, 'serviceId' | 'version'>,
  ) {
    const service = await this.db.service.findUnique({ where: { id: serviceId } });
    if (!service) throw notFound('Service');
    const { branch } = await this.access.requireBranch(a.userId, service.branchId, 'catalogue.manage');
    await this.change(a, branch.id, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM services WHERE id = ${serviceId}::uuid FOR UPDATE`;
      await tx.service.update({ where: { id: serviceId }, data });
      let version: number | undefined;
      if (terms) {
        const last = await tx.serviceVersion.findFirstOrThrow({
          where: { serviceId },
          orderBy: { version: 'desc' },
        });
        version = last.version + 1;
        await tx.serviceVersion.updateMany({ where: { serviceId, active: true }, data: { active: false } });
        await tx.serviceVersion.create({ data: { ...terms, serviceId, version } });
      }
      await this.log(tx, a, branch, 'service.updated', ['service', serviceId], {
        fields: Object.keys(data),
        ...(version ? { version } : {}),
      });
    });
    return this.view(a.userId, service.branchId);
  }

  private async setSkills(tx: Tx, branchId: string, resourceId: string, serviceIds: string[]) {
    const ids = [...new Set(serviceIds)];
    const known = await tx.service.count({
      where: { id: { in: ids }, branchId, status: { not: 'ARCHIVED' } },
    });
    if (known !== ids.length)
      throw new AppError('VALIDATION_FAILED', 'Choose services from this branch', {
        fieldErrors: { serviceIds: ['Choose services from this branch'] },
      });
    await tx.resourceService.deleteMany({ where: { resourceId } });
    await tx.resourceService.createMany({ data: ids.map((serviceId) => ({ resourceId, serviceId })) });
  }

  async createStaff(
    a: Actor,
    branchId: string,
    input: { displayName: string; specialty: string | null; serviceIds: string[] },
  ) {
    const { branch } = await this.access.requireBranch(a.userId, branchId, 'staff.manage');
    await this.change(a, branchId, async (tx) => {
      const { displayName, specialty } = input;
      const staff = await tx.staff.create({ data: { branchId, displayName, specialty } });
      const r = await tx.resource.create({
        data: { branchId, staffId: staff.id, type: 'STAFF', name: displayName },
      });
      await this.setSkills(tx, branchId, r.id, input.serviceIds);
      await this.log(tx, a, branch, 'staff.created', ['staff', staff.id]);
    });
    return this.view(a.userId, branchId);
  }

  async createResource(
    a: Actor,
    branchId: string,
    input: { type: 'CHAIR' | 'ROOM' | 'EQUIPMENT' | 'BAY'; name: string; serviceIds: string[] },
  ) {
    const { branch } = await this.access.requireBranch(a.userId, branchId, 'staff.manage');
    await this.change(a, branchId, async (tx) => {
      const r = await tx.resource.create({ data: { branchId, type: input.type, name: input.name } });
      await this.setSkills(tx, branchId, r.id, input.serviceIds);
      await this.log(tx, a, branch, 'resource.created', ['resource', r.id]);
    });
    return this.view(a.userId, branchId);
  }

  /** Staff and other resources share one path, so a paused person and their calendar can never disagree. */
  async updateResource(
    a: Actor,
    resourceId: string,
    input: {
      name?: string;
      specialty?: string | null;
      serviceIds?: string[];
      status?: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
    },
  ) {
    const found = await this.db.resource.findUnique({ where: { id: resourceId } });
    if (!found) throw notFound('Resource');
    const { branch } = await this.access.requireBranch(a.userId, found.branchId, 'staff.manage');
    await this.change(a, branch.id, async (tx) => {
      const { name, specialty, status, serviceIds } = input;
      if (status === 'ARCHIVED') {
        const now = new Date();
        await this.refuseIfBooked(tx, branch.id, resourceId, now, new Date(now.getTime() + 366 * 86_400_000));
      }
      await tx.resource.update({ where: { id: resourceId }, data: { name, status } });
      if (found.staffId)
        await tx.staff.update({
          where: { id: found.staffId },
          data: { displayName: name, specialty, status },
        });
      if (serviceIds) await this.setSkills(tx, branch.id, resourceId, serviceIds);
      await this.log(
        tx,
        a,
        branch,
        found.staffId ? 'staff.updated' : 'resource.updated',
        ['resource', resourceId],
        {
          fields: Object.keys(input),
          ...(status ? { status } : {}),
        },
      );
    });
    return this.view(a.userId, branch.id);
  }

  /** Accepted appointments must stay inside opening hours. */
  private async refuseOutsideHours(tx: Tx, branchId: string) {
    const [bad] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT r.booking_id)::int n FROM resource_reservations r
      JOIN bookings b ON b.id = r.booking_id JOIN branches br ON br.id = b.branch_id
      WHERE br.id = ${branchId}::uuid AND b.status = 'SCHEDULED' AND r.status = 'CONFIRMED' AND r.end_at > now()
        AND NOT EXISTS (
          SELECT 1 FROM business_day(r.start_at, br.timezone, br.day_ends_min) AS day, branch_windows(br.id, day, day) w
          WHERE w.start_at <= r.start_at AND w.end_at >= r.end_at)`;
    if (bad!.n)
      throw new AppError(
        'CONFLICT',
        `${bad!.n} accepted booking(s) would fall outside these hours. Move them first.`,
      );
  }
  /**
   * New hours can also change when the working day ends. A booking open at night would then count for another day and
   * vanish from its queue, so such a change waits until nobody is affected.
   */
  private async refuseOtherDay(tx: Tx, branchId: string, endedMin: number) {
    const [moved] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int n FROM bookings b JOIN branches br ON br.id = b.branch_id
      CROSS JOIN LATERAL (SELECT GREATEST(b.scheduled_start, now()) at) t
      WHERE br.id = ${branchId}::uuid AND b.mode <> 'DROP_OFF' AND b.status IN ('SCHEDULED','WAITING','CALLED','IN_SERVICE')
        AND business_day(t.at, br.timezone, br.day_ends_min) <> business_day(t.at, br.timezone, ${endedMin}::int)`;
    if (moved!.n)
      throw new AppError(
        'CONFLICT',
        `${moved!.n} open booking(s) at night would move to another day. Finish or move them first.`,
      );
  }
  private async refuseIfBooked(tx: Tx, branchId: string, resourceId: string | null, from: Date, to: Date) {
    const count = await tx.resourceReservation.count({
      where: {
        resource: { branchId, ...(resourceId ? { id: resourceId } : {}) },
        status: { in: ['HELD', 'CONFIRMED', 'EXECUTING'] },
        startAt: { lt: to },
        endAt: { gt: from },
      },
    });
    if (count)
      throw new AppError(
        'CONFLICT',
        `${count} accepted booking${count > 1 ? 's fall' : ' falls'} in this time. Move or cancel first.`,
      );
  }

  /**
   * Replaces one resource's shifts for whole weeks, in the branch's time zone. Accepted bookings must stay covered. A
   * shift past midnight belongs to the day it starts on, so the check goes on into the last night.
   */
  async applySchedule(
    a: Actor,
    input: { resourceId: string; from: string; weeks: number; hours: WeeklyHours },
  ) {
    const resource = await this.db.resource.findUnique({ where: { id: input.resourceId } });
    if (!resource) throw notFound('Resource');
    const { branch } = await this.access.requireBranch(a.userId, resource.branchId, 'staff.manage');
    const first = Date.parse(`${input.from}T00:00:00Z`);
    const day = (i: number) => new Date(first + i * 86_400_000).toISOString().slice(0, 10);
    const total = input.weeks * 7;
    // getUTCDay: Sunday is 0, DAYS starts on Monday.
    const rows = Array.from({ length: total }, (_, i) => i).flatMap((i) =>
      (input.hours[DAYS[(new Date(first + i * 86_400_000).getUTCDay() + 6) % 7]!] ?? []).map(
        ([from, to]) => [day(i), from, to] as const,
      ),
    );
    const tz = branch.timezone;
    await this.change(a, branch.id, async (tx) => {
      const [range] = await tx.$queryRaw<{ from: Date; to: Date; past: boolean }[]>`
        SELECT ${day(0)}::timestamp AT TIME ZONE ${tz} "from", ${day(total)}::timestamp AT TIME ZONE ${tz} "to",
          ${day(0)}::date < business_day(now(), ${tz}, ${branch.dayEndsMin}::int) past`;
      if (range!.past)
        throw new AppError('VALIDATION_FAILED', 'Choose today or a later date', {
          fieldErrors: { from: ['Choose today or a later date'] },
        });
      await tx.shift.deleteMany({
        where: { resourceId: resource.id, startAt: { gte: range!.from, lt: range!.to } },
      });
      if (rows.length)
        await tx.$executeRaw`
          INSERT INTO shifts (id, resource_id, start_at, end_at, updated_at)
          SELECT gen_random_uuid(), ${resource.id}::uuid, (d::date + s::interval) AT TIME ZONE ${tz},
            (d::date + e::interval) AT TIME ZONE ${tz}, now()
          FROM unnest(${rows.map((r) => r[0])}::text[], ${rows.map((r) => r[1])}::text[], ${rows.map((r) => r[2])}::text[]) t(d, s, e)`;
      const [bad] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int n FROM resource_reservations r
        WHERE r.resource_id = ${resource.id}::uuid AND r.status IN ('HELD','CONFIRMED','EXECUTING')
          AND r.end_at > now() AND r.start_at < ${range!.to}::timestamptz + interval '6 hours' AND r.end_at > ${range!.from}
          AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.resource_id = r.resource_id AND s.start_at <= r.start_at AND s.end_at >= r.end_at)`;
      if (bad!.n)
        throw new AppError(
          'CONFLICT',
          `${bad!.n} accepted booking(s) would fall outside this schedule. Move them first.`,
        );
      await this.log(tx, a, branch, 'schedule.updated', ['resource', resource.id], {
        from: input.from,
        weeks: input.weeks,
      });
    }).catch((e: unknown) => {
      throw isOverlap(e) ? new AppError('CONFLICT', 'These hours overlap another shift') : e;
    });
    return this.view(a.userId, branch.id);
  }

  async addException(
    a: Actor,
    input: {
      branchId: string;
      resourceId: string | null;
      type: 'BREAK' | 'LEAVE' | 'HOLIDAY' | 'BLOCKED' | 'CLOSURE';
      startAt: string;
      endAt: string;
      reason: string | null;
    },
  ) {
    const { branch } = await this.access.requireBranch(
      a.userId,
      input.branchId,
      'branch.settings',
      'staff.manage',
    );
    const startAt = new Date(input.startAt);
    const endAt = new Date(input.endAt);
    if (endAt <= new Date())
      throw new AppError('VALIDATION_FAILED', 'Choose a time in the future', {
        fieldErrors: { endAt: ['Choose a time in the future'] },
      });
    if (
      input.resourceId &&
      !(await this.db.resource.count({ where: { id: input.resourceId, branchId: branch.id } }))
    )
      throw notFound('Resource');
    await this.change(a, branch.id, async (tx) => {
      await this.refuseIfBooked(tx, branch.id, input.resourceId, startAt, endAt);
      const e = await tx.availabilityException.create({ data: { ...input, startAt, endAt } });
      await this.log(tx, a, branch, 'exception.created', ['availability_exception', e.id], {
        type: input.type,
      });
    });
    return this.view(a.userId, branch.id);
  }

  async removeException(a: Actor, id: string) {
    const e = await this.db.availabilityException.findUnique({ where: { id } });
    if (!e) throw notFound('Time off');
    const { branch } = await this.access.requireBranch(
      a.userId,
      e.branchId,
      'branch.settings',
      'staff.manage',
    );
    await this.change(a, branch.id, async (tx) => {
      await tx.availabilityException.deleteMany({ where: { id } });
      await this.log(tx, a, branch, 'exception.removed', ['availability_exception', id], { type: e.type });
    });
    return this.view(a.userId, branch.id);
  }
}
