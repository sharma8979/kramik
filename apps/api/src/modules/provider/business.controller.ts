import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Res,
  UploadedFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  audit,
  notFound,
  rateLimit,
  withTx,
  type Db,
  type Redis,
  type StorageAdapter,
} from '@kramik/server';
import {
  createBranchInput,
  createBusinessInput,
  evidenceKind,
  providerBusinessView,
  updateBusinessInput,
  uuid,
  type ProviderBusinessView,
} from '@kramik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { DB, REDIS, STORAGE } from '../../common/tokens';
import {
  Contract,
  CurrentUser,
  FileUpload,
  IdParam,
  TraceId,
  Zod,
  type Principal,
  type UploadedFileData,
} from '../../common/http';
import { BusinessService } from './business.service';

const created = z.object({ businessId: uuid, branchId: uuid });
const evidenceBody = z.object({ kind: evidenceKind });
const photoBody = z.object({ alt: z.string().trim().min(1, 'Describe the photo').max(120) });
const need = (f?: UploadedFileData) => {
  if (!f?.size)
    throw new AppError('VALIDATION_FAILED', 'Choose a file', { fieldErrors: { file: ['Choose a file'] } });
  return f;
};
/** Sends a private document as a download. It is never rendered on the Kramik origin. */
export function sendPrivate(res: Response, body: Buffer, mimeType: string, name: string) {
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.type(mimeType).send(body);
}

@ApiTags('provider')
@Controller('provider')
export class BusinessController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly access: AccessService,
    private readonly businesses: BusinessService,
  ) {}

  @Get('businesses')
  @Contract({ response: z.array(providerBusinessView) })
  async mine(@CurrentUser() p: Principal): Promise<ProviderBusinessView[]> {
    const ids = new Set(
      (await this.access.memberships(p.userId)).flatMap((m) =>
        m.businessId && !m.branchId && m.role.permissions.includes('business.manage') ? [m.businessId] : [],
      ),
    );
    return Promise.all([...ids].map((id) => this.businesses.view(id)));
  }

  @Post('businesses')
  @Contract({ body: createBusinessInput, response: created, status: 201 })
  create(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(createBusinessInput)) body: z.output<typeof createBusinessInput>,
  ) {
    return this.businesses.create(p.userId, body, traceId);
  }

  @Get('businesses/:id')
  @Contract({ response: providerBusinessView })
  async one(@CurrentUser() p: Principal, @Param('id', IdParam) id: string) {
    await this.access.requireBusiness(p.userId, id, 'business.manage');
    return this.businesses.view(id);
  }

  @Patch('businesses/:id')
  @Contract({ body: updateBusinessInput, response: providerBusinessView })
  async update(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(updateBusinessInput)) body: z.output<typeof updateBusinessInput>,
  ) {
    const { business } = await this.access.requireBusiness(p.userId, id, 'business.manage');
    if (
      body.name &&
      body.name !== business.name &&
      !['DRAFT', 'REJECTED', 'REVERIFY'].includes(business.verificationStatus)
    )
      throw new AppError('CONFLICT', 'The name was reviewed. Start re-verification to change it.');
    await withTx(this.db, async (tx) => {
      await tx.business.update({ where: { id }, data: body });
      await audit(tx, {
        actorId: p.userId,
        action: 'business.updated',
        targetType: 'business',
        targetId: id,
        businessId: id,
        changes: { fields: Object.keys(body) },
        traceId,
      });
    });
    return this.businesses.view(id);
  }

  @Post('businesses/:id/submit')
  @HttpCode(200)
  @Contract({ response: providerBusinessView })
  submit(@CurrentUser() p: Principal, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    return this.businesses.submit(p.userId, id, traceId);
  }

  @Post('businesses/:id/reverify')
  @HttpCode(200)
  @Contract({ response: providerBusinessView })
  reverify(@CurrentUser() p: Principal, @TraceId() traceId: string, @Param('id', IdParam) id: string) {
    return this.businesses.reverify(p.userId, id, traceId);
  }

  @Post('branches')
  @Contract({ body: createBranchInput, response: created, status: 201 })
  async addBranch(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(createBranchInput)) { businessId, ...details }: z.output<typeof createBranchInput>,
  ) {
    const { business } = await this.access.requireBusiness(p.userId, businessId, 'business.manage');
    if (['PENDING', 'SUSPENDED'].includes(business.verificationStatus))
      throw new AppError(
        'INVALID_TRANSITION',
        'A branch cannot be added while the business is under review or suspended',
      );
    const branchId = await withTx(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${businessId}::uuid FOR UPDATE`;
      if ((await tx.branch.count({ where: { businessId } })) >= 20)
        throw new AppError('CONFLICT', 'Please contact support to add more than 20 branches');
      // A new branch of a verified business stays unlisted until it is reviewed.
      const id = await this.businesses.insertBranch(
        tx,
        businessId,
        details,
        business.verificationStatus !== 'VERIFIED',
      );
      await audit(tx, {
        actorId: p.userId,
        action: 'branch.created',
        targetType: 'branch',
        targetId: id,
        businessId,
        branchId: id,
        traceId,
      });
      return id;
    });
    return { businessId, branchId };
  }

  @Post('businesses/:id/evidence')
  @FileUpload()
  @Contract({ response: providerBusinessView, status: 201 })
  async evidence(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(evidenceBody)) { kind }: z.output<typeof evidenceBody>,
    @UploadedFile() file?: UploadedFileData,
  ) {
    await rateLimit(this.redis, `upload:${p.userId}`, 60, 3600);
    return this.businesses.addEvidence(p.userId, id, kind, need(file), traceId);
  }

  @Get('evidence/:id')
  async readEvidence(@CurrentUser() p: Principal, @Param('id', IdParam) id: string, @Res() res: Response) {
    const e = await this.db.verificationEvidence.findUnique({ where: { id }, include: { case: true } });
    if (!e) throw notFound('Document');
    await this.access.requireBusiness(p.userId, e.case.businessId, 'business.manage');
    sendPrivate(
      res,
      await this.storage.get(e.storageKey),
      e.mimeType,
      `${e.kind.toLowerCase()}-${e.id.slice(0, 8)}`,
    );
  }

  @Post('businesses/:id/photos')
  @FileUpload()
  @Contract({ response: providerBusinessView, status: 201 })
  async photo(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) id: string,
    @Body(new Zod(photoBody)) { alt }: z.output<typeof photoBody>,
    @UploadedFile() file?: UploadedFileData,
  ) {
    await rateLimit(this.redis, `upload:${p.userId}`, 60, 3600);
    return this.businesses.addPhoto(p.userId, id, alt, need(file));
  }

  @Get('photos/:id')
  async readPhoto(@CurrentUser() p: Principal, @Param('id', IdParam) id: string, @Res() res: Response) {
    const photo = await this.db.businessPhoto.findUnique({ where: { id } });
    if (!photo) throw notFound('Photo');
    await this.access.requireBusiness(p.userId, photo.businessId, 'business.manage');
    res.type('image/webp').send(await this.storage.get(photo.storageKey));
  }

  @Delete('photos/:id')
  @Contract({ response: providerBusinessView })
  removePhoto(@CurrentUser() p: Principal, @Param('id', IdParam) id: string) {
    return this.businesses.removePhoto(p.userId, id);
  }
}
