import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Db } from '@kramik/server';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { DB } from '../../common/tokens';
import { Contract, CurrentUser, Zod, type Principal } from '../../common/http';

const auditQuery = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
  ) {}

  @Get('audit')
  @Contract({})
  async audit(@CurrentUser() p: Principal, @Query(new Zod(auditQuery)) q: z.output<typeof auditQuery>) {
    await this.access.requirePlatform(p.userId, 'platform.audit');
    const rows = await this.db.auditEvent.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, q.limit);
    return { items, nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }
}
