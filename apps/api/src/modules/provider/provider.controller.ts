import { Controller, Get, Inject, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Db } from '@kramik/server';
import { providerBranchView, type ProviderBranchView } from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { DB } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, type Principal } from '../../common/http';

type Row = {
  id: string;
  name: string;
  locality: string;
  city: string;
  availability: string;
  active: boolean;
  businessId: string;
  business: { name: string; verificationStatus: string };
};
const view = (b: Row): ProviderBranchView => ({
  id: b.id,
  name: b.name,
  locality: b.locality,
  city: b.city,
  availability: b.availability,
  active: b.active,
  businessId: b.businessId,
  businessName: b.business.name,
  verificationStatus: b.business.verificationStatus,
});

@ApiTags('provider')
@Controller('provider/branches')
export class ProviderController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
  ) {}

  @Get()
  @Contract({ response: z.array(providerBranchView) })
  async mine(@CurrentUser() p: Principal) {
    const scopes = (await this.access.memberships(p.userId)).flatMap((m) =>
      m.businessId ? [{ businessId: m.businessId, ...(m.branchId ? { id: m.branchId } : {}) }] : [],
    );
    if (!scopes.length) return [];
    const rows = await this.db.branch.findMany({
      where: { OR: scopes },
      include: { business: { select: { name: true, verificationStatus: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(view);
  }

  @Get(':id')
  @Contract({ response: providerBranchView })
  async one(@CurrentUser() p: Principal, @Param('id', IdParam) id: string) {
    const { branch } = await this.access.requireBranch(p.userId, id, 'queue.view', 'queue.view_assigned');
    return view(branch);
  }
}
