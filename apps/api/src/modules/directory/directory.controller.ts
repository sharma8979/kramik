import { Controller, Get, Inject, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { notFound, type Db, type StorageAdapter } from '@kramik/server';
import {
  businessDetail,
  categoryView,
  directoryQuery,
  listingView,
  localityView,
  page,
  reviewView,
  type CategoryView,
  type DirectoryQuery,
} from '@kramik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { DB, STORAGE } from '../../common/tokens';
import { Contract, IdParam, Public, Zod } from '../../common/http';
import { DirectoryService } from './directory.service';

const localityQuery = z.object({ q: z.string().trim().max(80).optional() });
const pageQuery = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

@ApiTags('directory')
@Public()
@Controller()
export class DirectoryController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly directory: DirectoryService,
  ) {}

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

  @Get('businesses')
  @Contract({ response: page(listingView), auth: false })
  search(@Query(new Zod(directoryQuery)) q: DirectoryQuery) {
    return this.directory.search(q);
  }

  @Get('localities')
  @Contract({ response: z.array(localityView), auth: false })
  localities(@Query(new Zod(localityQuery)) { q }: z.output<typeof localityQuery>) {
    return this.directory.localities(q);
  }

  @Get('businesses/:id')
  @Contract({ response: businessDetail, auth: false })
  detail(@Param('id', IdParam) id: string) {
    return this.directory.detail(id);
  }

  @Get('branches/:id')
  @Contract({ response: businessDetail, auth: false })
  branch(@Param('id', IdParam) id: string) {
    return this.directory.branch(id);
  }

  @Get('businesses/:id/reviews')
  @Contract({ response: page(reviewView), auth: false })
  async reviews(@Param('id', IdParam) id: string, @Query(new Zod(pageQuery)) q: z.output<typeof pageQuery>) {
    const rows = await this.db.review.findMany({
      where: { businessId: id, moderation: { not: 'HIDDEN' }, business: { verificationStatus: 'VERIFIED' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: { id: true, rating: true, comment: true, providerResponse: true, createdAt: true },
    });
    const items = rows.slice(0, q.limit);
    return { items, nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }

  /** Photos of listed businesses only. Owners preview drafts through /provider/photos/:id. */
  @Get('photos/:id')
  async photo(@Param('id', IdParam) id: string, @Res() res: Response) {
    const photo = await this.db.businessPhoto.findFirst({
      where: { id, business: { verificationStatus: 'VERIFIED' } },
    });
    if (!photo) throw notFound('Photo');
    const body = await this.storage.get(photo.storageKey);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('image/webp').send(body);
  }
}
