import { Inject, Injectable } from '@nestjs/common';
import { AppError, notFound, type Db } from '@kramik/server';
import type { Permission } from '@kramik/shared';
import { DB } from './tokens';

/** Single place that answers "may this user do X to this tenant?". Always reads live memberships. */
@Injectable()
export class AccessService {
  constructor(@Inject(DB) private readonly db: Db) {}

  memberships(userId: string) {
    return this.db.membership.findMany({
      where: { userId, status: 'ACTIVE' },
      include: { role: true, business: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Outsiders get 404 so branch ids cannot be probed; members lacking the permission get 403. */
  async requireBranch(userId: string, branchId: string, ...anyOf: Permission[]) {
    const branch = await this.db.branch.findUnique({
      where: { id: branchId },
      include: { business: { select: { id: true, name: true, verificationStatus: true } } },
    });
    const mine = branch
      ? (await this.memberships(userId)).filter(
          (m) =>
            m.role.scope === 'BUSINESS' &&
            m.businessId === branch.businessId &&
            (m.branchId === null || m.branchId === branch.id),
        )
      : [];
    if (!branch || !mine.length) throw notFound('Branch');
    const permissions = new Set(mine.flatMap((m) => m.role.permissions));
    if (!anyOf.some((p) => permissions.has(p)))
      throw new AppError('FORBIDDEN', 'Your role does not allow this');
    return { branch, permissions };
  }

  /** Business-wide actions need a membership that is not limited to one branch. */
  async requireBusiness(userId: string, businessId: string, ...anyOf: Permission[]) {
    const business = await this.db.business.findUnique({
      where: { id: businessId },
      include: { category: true },
    });
    const mine = business
      ? (await this.memberships(userId)).filter(
          (m) => m.role.scope === 'BUSINESS' && m.businessId === business.id,
        )
      : [];
    if (!business || !mine.length) throw notFound('Business');
    const permissions = new Set(mine.filter((m) => m.branchId === null).flatMap((m) => m.role.permissions));
    if (!anyOf.some((p) => permissions.has(p)))
      throw new AppError('FORBIDDEN', 'Your role does not allow this');
    return { business, permissions };
  }

  /** Any one of the permissions is enough. Returns all that this person has, for pages that show more to some. */
  async requirePlatform(userId: string, ...anyOf: [Permission, ...Permission[]]) {
    const mine = (await this.memberships(userId)).filter((m) => m.role.scope === 'PLATFORM');
    const permissions = new Set(mine.flatMap((m) => m.role.permissions));
    if (!anyOf.some((p) => permissions.has(p)))
      throw new AppError('FORBIDDEN', 'Your role does not allow this');
    return permissions;
  }
}
