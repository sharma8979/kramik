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

  async requirePlatform(userId: string, permission: Permission) {
    const ok = (await this.memberships(userId)).some(
      (m) => m.role.scope === 'PLATFORM' && m.role.permissions.includes(permission),
    );
    if (!ok) throw new AppError('FORBIDDEN', 'Your role does not allow this');
  }
}
