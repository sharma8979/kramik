import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AppError, audit, isUnique, notFound, rateLimit, withTx, type Db, type Redis } from '@kramik/server';
import { invitationView, inviteInput, type InvitationView } from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { DB, REDIS } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';

/** Roles a branch manager may give or remove. Owners may use every business role except owner. */
const MANAGER_MAY_GRANT = ['receptionist', 'professional'];

@ApiTags('provider')
@Controller('provider/memberships')
export class MembersController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly access: AccessService,
  ) {}

  /** Who may manage people here, and up to which role. */
  private async authority(userId: string, businessId: string, branchId: string | null, role: string) {
    const mine = (await this.access.memberships(userId)).filter((m) => m.businessId === businessId);
    if (!mine.length) throw notFound('Business');
    const can = mine.filter(
      (m) => m.role.permissions.includes('staff.manage') && (m.branchId === null || m.branchId === branchId),
    );
    const owner = can.some((m) => m.role.permissions.includes('business.manage'));
    if (!can.length || role === 'owner' || (!owner && !MANAGER_MAY_GRANT.includes(role)))
      throw new AppError('FORBIDDEN', 'Your role does not allow this');
  }

  /** The answer never reveals whether the number already has a Kramik account. */
  @Post()
  @Contract({ body: inviteInput, status: 201 })
  async invite(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(inviteInput)) b: z.output<typeof inviteInput>,
  ) {
    await this.authority(p.userId, b.businessId, b.branchId, b.role);
    await rateLimit(this.redis, `invite:${p.userId}`, 50, 86_400);
    const business = await this.db.business.findUniqueOrThrow({
      where: { id: b.businessId },
      include: { category: true },
    });
    if (b.role === 'clinical_staff' && !business.category.requiresClinicalVerification)
      throw new AppError('VALIDATION_FAILED', 'This role is only for clinics', {
        fieldErrors: { role: ['Only for clinics'] },
      });
    if (b.role !== 'branch_manager' && !b.branchId)
      throw new AppError('VALIDATION_FAILED', 'Choose a branch', {
        fieldErrors: { branchId: ['Choose a branch'] },
      });
    if (b.branchId && !(await this.db.branch.count({ where: { id: b.branchId, businessId: b.businessId } })))
      throw notFound('Branch');
    if (
      b.staffId &&
      !(await this.db.staff.count({
        where: { id: b.staffId, branchId: b.branchId ?? '', membershipId: null },
      }))
    )
      throw new AppError('VALIDATION_FAILED', 'This team member already has a sign-in', {
        fieldErrors: { staffId: ['Already has a sign-in'] },
      });
    try {
      return await withTx(this.db, async (tx) => {
        const user = await tx.user.upsert({
          where: { phone: b.phone },
          create: { phone: b.phone },
          update: {},
        });
        const role = await tx.role.findUniqueOrThrow({ where: { key: b.role } });
        const m = await tx.membership.create({
          data: {
            userId: user.id,
            roleId: role.id,
            businessId: b.businessId,
            branchId: b.branchId,
            status: 'INVITED',
            invitedAt: new Date(),
          },
        });
        if (b.staffId) await tx.staff.update({ where: { id: b.staffId }, data: { membershipId: m.id } });
        await audit(tx, {
          actorId: p.userId,
          action: 'membership.invited',
          targetType: 'membership',
          targetId: m.id,
          businessId: b.businessId,
          branchId: b.branchId ?? undefined,
          changes: { role: b.role },
          traceId,
        });
        return { membershipId: m.id };
      });
    } catch (e) {
      if (isUnique(e))
        throw new AppError('CONFLICT', 'This person already has this role or an open invitation');
      throw e;
    }
  }

  @Delete(':id')
  @Contract({})
  async revoke(@CurrentUser() p: Principal, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    const m = await this.db.membership.findUnique({ where: { id }, include: { role: true } });
    if (!m?.businessId || m.status === 'REVOKED') throw notFound('Member');
    await this.authority(p.userId, m.businessId, m.branchId, m.role.key);
    if (m.userId === p.userId) throw new AppError('CONFLICT', 'You cannot remove your own access');
    await withTx(this.db, async (tx) => {
      await tx.membership.update({ where: { id }, data: { status: 'REVOKED', revokedAt: new Date() } });
      await tx.staff.updateMany({ where: { membershipId: id }, data: { membershipId: null } });
      await audit(tx, {
        actorId: p.userId,
        action: 'membership.revoked',
        targetType: 'membership',
        targetId: id,
        businessId: m.businessId!,
        branchId: m.branchId ?? undefined,
        changes: { role: m.role.key },
        traceId,
      });
    });
    return { membershipId: id };
  }
}

@ApiTags('me')
@Controller('me/invitations')
export class InvitationsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  @Contract({ response: z.array(invitationView) })
  async list(@CurrentUser() p: Principal): Promise<InvitationView[]> {
    const rows = await this.db.membership.findMany({
      where: { userId: p.userId, status: 'INVITED' },
      include: { role: true, business: true, branch: true },
      orderBy: { invitedAt: 'desc' },
    });
    return rows.map((m) => ({
      id: m.id,
      businessName: m.business?.name ?? '',
      branchName: m.branch?.name ?? null,
      role: m.role.key,
    }));
  }

  @Post(':id/accept')
  @HttpCode(200)
  @Contract({})
  accept(@CurrentUser() p: Principal, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    return this.answer(p.userId, id, true, traceId);
  }

  @Post(':id/decline')
  @HttpCode(200)
  @Contract({})
  decline(@CurrentUser() p: Principal, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    return this.answer(p.userId, id, false, traceId);
  }

  private answer(userId: string, id: string, accept: boolean, traceId: string) {
    return withTx(this.db, async (tx) => {
      const { count } = await tx.membership.updateMany({
        where: { id, userId, status: 'INVITED' },
        data: accept ? { status: 'ACTIVE' } : { status: 'REVOKED', revokedAt: new Date() },
      });
      if (!count) throw notFound('Invitation');
      if (!accept) await tx.staff.updateMany({ where: { membershipId: id }, data: { membershipId: null } });
      const m = await tx.membership.findUniqueOrThrow({ where: { id } });
      await audit(tx, {
        actorId: userId,
        action: accept ? 'membership.accepted' : 'membership.declined',
        targetType: 'membership',
        targetId: id,
        businessId: m.businessId ?? undefined,
        branchId: m.branchId ?? undefined,
        traceId,
      });
      return { membershipId: id };
    });
  }
}
