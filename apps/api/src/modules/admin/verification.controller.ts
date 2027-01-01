import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  audit,
  cancel,
  notFound,
  SYSTEM,
  withTx,
  type Config,
  type Db,
  type StorageAdapter,
} from '@kramik/server';
import {
  adminBusinessView,
  businessStatusInput,
  businessStatusResult,
  decisionInput,
  page,
  verificationDetail,
  verificationListItem,
  verificationStatus,
  type AdminBusinessView,
  type Page,
  type VerificationDetail,
  type VerificationListItem,
} from '@kramik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { CONFIG, DB, STORAGE } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { sendPrivate } from '../provider/business.controller';
import { BusinessService } from '../provider/business.service';

const listQuery = z.object({
  status: verificationStatus.default('PENDING'),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const businessQuery = z.object({
  q: z.string().trim().max(80).optional(),
  status: verificationStatus.optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const pageOf = <T extends { id: string }>(rows: T[], limit: number) => ({
  rows: rows.slice(0, limit),
  nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
});

@ApiTags('admin')
@Controller('admin')
export class VerificationController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    @Inject(CONFIG) private readonly config: Config,
    private readonly access: AccessService,
    private readonly businesses: BusinessService,
  ) {}

  @Get('verification')
  @Contract({ response: page(verificationListItem) })
  async list(
    @CurrentUser() p: Principal,
    @Query(new Zod(listQuery)) q: z.output<typeof listQuery>,
  ): Promise<Page<VerificationListItem>> {
    await this.access.requirePlatform(p.userId, 'platform.verification');
    const found = await this.db.verificationCase.findMany({
      where: { status: q.status },
      // Oldest first, so nobody waits behind newer submissions.
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: {
        business: { include: { category: true, branchs: { orderBy: { createdAt: 'desc' }, take: 1 } } },
      },
    });
    const { rows, nextCursor } = pageOf(found, q.limit);
    return {
      nextCursor,
      items: rows.map((c) => ({
        id: c.id,
        businessId: c.businessId,
        businessName: c.business.name,
        categoryName: c.business.category.name,
        locality: c.business.branchs[0]?.locality ?? null,
        status: c.status,
        submittedAt: c.submittedAt?.toISOString() ?? null,
      })),
    };
  }

  @Get('verification/:id')
  @Contract({ response: verificationDetail })
  async one(@CurrentUser() p: Principal, @Param('id', IdParam) id: string): Promise<VerificationDetail> {
    await this.access.requirePlatform(p.userId, 'platform.verification');
    const c = await this.db.verificationCase.findUnique({
      where: { id },
      include: { business: { include: { category: true, owner: true } } },
    });
    if (!c) throw notFound('Review');
    const [business, branches, possibleDuplicates] = await Promise.all([
      this.businesses.view(c.businessId),
      this.db.$queryRaw<VerificationDetail['branches']>`
        SELECT br.id, br.name, br.address_line "addressLine", br.locality, br.city, br.pin_code "pinCode",
          ST_Y(br.location::geometry) lat, ST_X(br.location::geometry) lng, br.contact_phone "contactPhone", br.active,
          (SELECT count(*)::int FROM services s WHERE s.branch_id = br.id AND s.status = 'ACTIVE') "serviceCount"
        FROM branches br WHERE br.business_id = ${c.businessId}::uuid ORDER BY br.created_at`,
      this.db.$queryRaw<VerificationDetail['possibleDuplicates']>`
        SELECT DISTINCT ON (b.id) b.id, b.name, o.locality, round(ST_Distance(o.location, mine.location))::int "distanceM",
          b.verification_status::text status
        FROM branches mine
        JOIN branches o ON o.business_id <> mine.business_id
        JOIN businesses b ON b.id = o.business_id AND b.verification_status <> 'DRAFT'
        WHERE mine.business_id = ${c.businessId}::uuid
          AND (ST_DWithin(o.location, mine.location, 75)
            OR (o.contact_phone IS NOT NULL AND o.contact_phone = mine.contact_phone))
        ORDER BY b.id, ST_Distance(o.location, mine.location) LIMIT 10`,
    ]);
    return {
      id: c.id,
      status: c.status,
      submittedAt: c.submittedAt?.toISOString() ?? null,
      reason: c.reason,
      clinical: c.business.category.requiresClinicalVerification,
      ownerName: c.business.owner.name,
      ownerPhone: c.business.owner.phone,
      business,
      branches,
      possibleDuplicates,
    };
  }

  /** Every opening of a private document is recorded before the file is sent. */
  @Get('evidence/:id')
  async evidence(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Res() res: Response,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.verification');
    const e = await this.db.verificationEvidence.findUnique({ where: { id }, include: { case: true } });
    if (!e) throw notFound('Document');
    const body = await this.storage.get(e.storageKey);
    await audit(this.db, {
      actorId: p.userId,
      action: 'evidence.viewed',
      targetType: 'verification_evidence',
      targetId: id,
      businessId: e.case.businessId,
      changes: { kind: e.kind },
      traceId,
    });
    sendPrivate(res, body, e.mimeType, `${e.kind.toLowerCase()}-${e.id.slice(0, 8)}`);
  }

  @Post('verification/:id/decision')
  @HttpCode(200)
  @Contract({ body: decisionInput, response: verificationDetail })
  async decide(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(decisionInput)) body: z.output<typeof decisionInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.verification');
    const found = await this.db.verificationCase.findUnique({ where: { id } });
    if (!found) throw notFound('Review');
    const { businessId } = found;
    if (
      await this.db.membership.count({ where: { userId: p.userId, businessId, status: { not: 'REVOKED' } } })
    )
      throw new AppError('FORBIDDEN', 'You belong to this business, so another reviewer must decide');
    await withTx(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${businessId}::uuid FOR UPDATE`;
      const b = await tx.business.findUniqueOrThrow({
        where: { id: businessId },
        include: { category: true },
      });
      const approve = body.decision === 'APPROVE';
      if (approve) {
        const missing = (await this.businesses.checklist(tx, businessId))
          .filter((c) => !c.done)
          .map((c) => c.key);
        if (missing.length)
          throw new AppError(
            'CONFLICT',
            `Not ready to approve. Missing: ${missing.join(', ').toLowerCase()}`,
          );
        if (b.category.requiresClinicalVerification && !body.credentialChecked)
          throw new AppError('VALIDATION_FAILED', 'Confirm that you checked the professional registration', {
            fieldErrors: { credentialChecked: ['Required for clinics'] },
          });
      }
      const status = approve ? 'VERIFIED' : body.decision === 'REJECT' ? 'REJECTED' : 'REVERIFY';
      const reason = approve ? null : body.reason;
      const { count } = await tx.verificationCase.updateMany({
        where: { id, status: 'PENDING' },
        data: { status, reason, reviewerId: p.userId, reviewedAt: new Date() },
      });
      if (!count) throw new AppError('INVALID_TRANSITION', 'This review was already decided');
      // A verified business stays verified when only its new branch is refused.
      if (b.verificationStatus === 'PENDING')
        await tx.business.update({ where: { id: businessId }, data: { verificationStatus: status } });
      if (approve)
        await tx.branch.updateMany({ where: { businessId, active: false }, data: { active: true } });
      await audit(tx, {
        actorId: p.userId,
        action: `verification.${body.decision.toLowerCase()}`,
        targetType: 'verification_case',
        targetId: id,
        businessId,
        reason: reason ?? undefined,
        changes: approve
          ? { identityChecked: true, addressChecked: true, credentialChecked: body.credentialChecked }
          : {},
        traceId,
      });
    });
    return this.one(p, id);
  }

  @Get('businesses')
  @Contract({ response: page(adminBusinessView) })
  async businessList(
    @CurrentUser() p: Principal,
    @Query(new Zod(businessQuery)) q: z.output<typeof businessQuery>,
  ): Promise<Page<AdminBusinessView>> {
    await this.access.requirePlatform(p.userId, 'platform.businesses');
    const found = await this.db.business.findMany({
      where: {
        ...(q.status ? { verificationStatus: q.status } : {}),
        ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: { category: true, branchs: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    const { rows, nextCursor } = pageOf(found, q.limit);
    return {
      nextCursor,
      items: rows.map((b) => ({
        id: b.id,
        name: b.name,
        categoryName: b.category.name,
        locality: b.branchs[0]?.locality ?? null,
        status: b.verificationStatus,
        isDemo: b.isDemo,
        createdAt: b.createdAt.toISOString(),
      })),
    };
  }

  /** Suspension removes the listing at once. Accepted bookings stay unless whoever decides also cancels them. */
  @Post('businesses/:id/status')
  @HttpCode(200)
  @Contract({ body: businessStatusInput, response: businessStatusResult })
  async status(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(businessStatusInput)) body: z.output<typeof businessStatusInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.businesses');
    const suspend = body.action === 'SUSPEND';
    if (!(await this.db.business.count({ where: { id } }))) throw notFound('Business');
    await withTx(this.db, async (tx) => {
      const { count } = await tx.business.updateMany({
        where: { id, verificationStatus: suspend ? 'VERIFIED' : 'SUSPENDED' },
        data: { verificationStatus: suspend ? 'SUSPENDED' : 'VERIFIED' },
      });
      if (!count)
        throw new AppError(
          'INVALID_TRANSITION',
          suspend ? 'Only a verified business can be suspended' : 'This business is not suspended',
        );
      await audit(tx, {
        actorId: p.userId,
        action: suspend ? 'business.suspended' : 'business.reactivated',
        targetType: 'business',
        targetId: id,
        businessId: id,
        reason: body.reason,
        changes: suspend ? { cancelOpen: body.cancelOpen } : {},
        traceId,
      });
    });
    let cancelled = 0;
    if (suspend && body.cancelOpen) {
      const open = await this.db.booking.findMany({
        where: { branch: { businessId: id }, status: { in: ['SCHEDULED', 'WAITING', 'CALLED'] } },
        select: { id: true },
      });
      // One at a time, so no shop stays locked for long. Customers are told, and what they paid goes back.
      for (const b of open) {
        await withTx(this.db, (tx) =>
          cancel(tx, { bookingId: b.id, actor: SYSTEM, reason: 'SHOP_SUSPENDED' }, this.config),
        );
        cancelled++;
      }
    }
    const open = await this.db.booking.count({
      where: { branch: { businessId: id }, status: { in: ['SCHEDULED', 'WAITING', 'CALLED', 'IN_SERVICE'] } },
    });
    return { id, status: suspend ? ('SUSPENDED' as const) : ('VERIFIED' as const), cancelled, open };
  }
}
