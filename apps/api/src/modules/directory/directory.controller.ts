import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Db } from '@kramik/server';
import { categoryView, type CategoryView } from '@kramik/shared';
import { z } from 'zod';
import { DB } from '../../common/tokens';
import { Contract, Public } from '../../common/http';

@ApiTags('directory')
@Public()
@Controller()
export class DirectoryController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get('categories')
  @Contract({ response: z.array(categoryView), auth: false })
  async categories(): Promise<CategoryView[]> {
    const rows = await this.db.category.findMany({
      where: { parentId: null, status: { not: 'DISABLED' } },
      orderBy: { sortOrder: 'asc' },
    });
    return rows.map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      nameHi: c.nameHi,
      icon: c.icon,
      bookable: c.status === 'ENABLED',
    }));
  }
}
