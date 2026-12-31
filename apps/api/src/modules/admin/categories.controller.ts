import { Body, Controller, Get, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AppError, audit, isUnique, notFound, withTx, type Db } from '@kramik/server';
import {
  adminCategoryView,
  categoryPolicyInput,
  createCategoryInput,
  updateCategoryInput,
  type AdminCategoryView,
  type PolicyRules,
} from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { DB } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';

const listing = z.array(adminCategoryView);

@ApiTags('admin')
@Controller('admin/categories')
export class CategoriesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
  ) {}

  @Get()
  @Contract({ response: listing })
  async list(@CurrentUser() p: Principal): Promise<AdminCategoryView[]> {
    await this.access.requirePlatform(p.userId, 'platform.categories');
    const rows = await this.db.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        _count: { select: { businesss: true } },
        policyVersions: { where: { branchId: null }, orderBy: { version: 'desc' }, take: 1 },
      },
    });
    return rows.map((c) => ({
      id: c.id,
      parentId: c.parentId,
      slug: c.slug,
      name: c.name,
      nameHi: c.nameHi,
      status: c.status,
      clinical: c.requiresClinicalVerification,
      businessCount: c._count.businesss,
      policyVersion: c.policyVersions[0]?.version ?? null,
      policy: (c.policyVersions[0]?.rules as unknown as PolicyRules | undefined) ?? null,
    }));
  }

  /** New top-level categories need their own operational review, so only subcategories are created here. */
  @Post()
  @Contract({ body: createCategoryInput, response: listing, status: 201 })
  async create(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(createCategoryInput)) body: z.output<typeof createCategoryInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.categories');
    const parent = await this.db.category.findUnique({ where: { id: body.parentId } });
    if (!parent || parent.parentId) throw notFound('Parent category');
    await withTx(this.db, async (tx) => {
      const c = await tx.category.create({
        data: {
          ...body,
          icon: parent.icon,
          status: parent.status,
          requiresClinicalVerification: parent.requiresClinicalVerification,
          sortOrder: parent.sortOrder,
        },
      });
      await audit(tx, {
        actorId: p.userId,
        action: 'category.created',
        targetType: 'category',
        targetId: c.id,
        traceId,
      });
    }).catch((e: unknown) => {
      throw isUnique(e) ? new AppError('CONFLICT', 'This short name is already used') : e;
    });
    return this.list(p);
  }

  @Patch(':id')
  @Contract({ body: updateCategoryInput, response: listing })
  async update(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(updateCategoryInput)) { reason, ...data }: z.output<typeof updateCategoryInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.categories');
    await withTx(this.db, async (tx) => {
      const { count } = await tx.category.updateMany({ where: { id }, data });
      if (!count) throw notFound('Category');
      // Subcategories follow their parent, so switching one off hides everything under it.
      if (data.status)
        await tx.category.updateMany({ where: { parentId: id }, data: { status: data.status } });
      await audit(tx, {
        actorId: p.userId,
        action: 'category.updated',
        targetType: 'category',
        targetId: id,
        reason,
        changes: { fields: Object.keys(data), ...(data.status ? { status: data.status } : {}) },
        traceId,
      });
    });
    return this.list(p);
  }

  @Post(':id/policy')
  @Contract({ body: categoryPolicyInput, response: listing, status: 201 })
  async policy(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(categoryPolicyInput)) body: z.output<typeof categoryPolicyInput>,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.categories');
    await withTx(this.db, async (tx) => {
      const locked = await tx.$queryRaw<
        unknown[]
      >`SELECT 1 FROM categories WHERE id = ${id}::uuid FOR UPDATE`;
      if (!locked.length) throw notFound('Category');
      const last = await tx.policyVersion.findFirst({
        where: { categoryId: id, branchId: null },
        orderBy: { version: 'desc' },
      });
      const v = await tx.policyVersion.create({
        data: {
          categoryId: id,
          version: (last?.version ?? 0) + 1,
          rules: body.rules,
          effectiveAt: new Date(Date.now() - 60_000),
          createdById: p.userId,
        },
      });
      await audit(tx, {
        actorId: p.userId,
        action: 'category.policy_updated',
        targetType: 'category',
        targetId: id,
        reason: body.reason,
        changes: { version: v.version },
        traceId,
      });
    });
    return this.list(p);
  }
}
