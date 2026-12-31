import { Body, Controller, Delete, Get, Inject, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { notFound, Prisma, type Db } from '@kramik/server';
import { directoryQuery, listingView, uuid } from '@kramik/shared';
import { z } from 'zod';
import { DB } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, Zod, type Principal } from '../../common/http';
import { DirectoryService } from './directory.service';

const body = z.object({ businessId: uuid }).strict();

@ApiTags('me')
@Controller('me/favourites')
export class FavouritesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly directory: DirectoryService,
  ) {}

  /** A saved business that is no longer listed is left out until it is listed again. */
  @Get()
  @Contract({ response: z.array(listingView) })
  async list(@CurrentUser() p: Principal) {
    const { items } = await this.directory.search(
      directoryQuery.parse({ sort: 'name', limit: 50 }),
      Prisma.sql`b.id IN (SELECT business_id FROM favourites WHERE user_id = ${p.userId}::uuid)`,
    );
    return items;
  }

  @Post()
  @Contract({ body, status: 201 })
  async add(@CurrentUser() p: Principal, @Body(new Zod(body)) { businessId }: z.output<typeof body>) {
    const listed = await this.db.business.count({
      where: { id: businessId, verificationStatus: 'VERIFIED' },
    });
    if (!listed) throw notFound('Business');
    await this.db.favourite.createMany({ data: [{ userId: p.userId, businessId }], skipDuplicates: true });
    return { businessId };
  }

  @Delete(':id')
  @Contract({})
  async remove(@CurrentUser() p: Principal, @Param('id', IdParam) businessId: string) {
    await this.db.favourite.deleteMany({ where: { userId: p.userId, businessId } });
    return { businessId };
  }
}
