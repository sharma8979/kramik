import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  attach,
  audit,
  booksOf,
  CASE_INCLUDE,
  caseRow,
  caseView,
  customerWrites,
  fileOf,
  handleCase,
  notFound,
  openComplaint,
  rateLimit,
  shopMaySee,
  shopWrites,
  sniffFile,
  withTx,
  type Db,
  type LoadedCase,
  type Prisma,
  type Redis,
  type StorageAdapter,
} from '@kramik/server';
import {
  adminCase,
  caseActionInput,
  caseMessageInput,
  complaintInput,
  complaintRow,
  complaintStatus,
  complaintView,
  page,
  type AdminCase,
  type CaseActionInput,
  type ComplaintRow,
  type ComplaintView,
  type Page,
} from '@kramik/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import {
  Contract,
  CurrentParty,
  CurrentUser,
  FileUpload,
  GuestOk,
  IdParam,
  TraceId,
  Zod,
  type Party,
  type Principal,
  type UploadedFileData,
} from '../../common/http';
import { DB, REDIS, STORAGE } from '../../common/tokens';
import { BookingsService } from '../bookings/bookings.service';
import { mine, scopeOf } from '../bookings/party';
import { sendPrivate } from '../provider/business.controller';

const FILES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const listQuery = z.object({
  status: z.union([complaintStatus, z.literal('WAITING')]).optional(),
  mine: z.stringbool().default(false),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
type ListQuery = z.output<typeof listQuery>;
const need = (f?: UploadedFileData) => {
  if (!f?.size)
    throw new AppError('VALIDATION_FAILED', 'Choose a file', { fieldErrors: { file: ['Choose a file'] } });
  return f.buffer;
};

@ApiTags('support')
@Controller()
export class ComplaintsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly bookings: BookingsService,
    private readonly access: AccessService,
  ) {}
  private async page(
    where: Prisma.ComplaintWhereInput,
    q: Pick<ListQuery, 'cursor' | 'limit'>,
  ): Promise<Page<ComplaintRow>> {
    const rows = await this.db.complaint.findMany({
      where,
      include: CASE_INCLUDE,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, q.limit);
    return { items: items.map(caseRow), nextCursor: rows.length > q.limit ? items.at(-1)!.id : null };
  }
  private async load(where: Prisma.ComplaintWhereInput): Promise<LoadedCase> {
    const c = await this.db.complaint.findFirst({ where, include: CASE_INCLUDE });
    if (!c) throw notFound('Case');
    return c;
  }
  private async send(
    c: LoadedCase,
    eventId: string,
    viewer: 'CUSTOMER' | 'BUSINESS' | 'PLATFORM',
    res: Response,
  ) {
    const body = await this.storage.get(fileOf(c, eventId, viewer));
    sendPrivate(res, body, sniffFile(body, FILES), `case-${c.reference}`);
  }

  /* ---------- the customer ---------- */
  private readonly own = (p: Party): Prisma.ComplaintWhereInput =>
    'userId' in p ? { OR: [{ customerId: p.userId }, { booking: mine(p) }] } : { booking: mine(p) };

  @GuestOk()
  @Post('complaints')
  @Contract({ body: complaintInput, response: complaintView, status: 201 })
  async create(
    @CurrentParty() p: Party,
    @Body(new Zod(complaintInput)) body: z.output<typeof complaintInput>,
  ): Promise<ComplaintView> {
    await rateLimit(this.redis, `case:${scopeOf(p)}`, 10, 3600);
    if (body.bookingId) await this.bookings.owned(p, body.bookingId);
    const id = await withTx(this.db, (tx) =>
      openComplaint(tx, { ...body, userId: 'userId' in p ? p.userId : null }),
    );
    return this.one(p, id);
  }
  @GuestOk()
  @Get('complaints')
  @Contract({ response: page(complaintRow) })
  list(@CurrentParty() p: Party, @Query(new Zod(listQuery)) q: ListQuery) {
    return this.page(this.own(p), q);
  }
  @GuestOk()
  @Get('complaints/:id')
  @Contract({ response: complaintView })
  async one(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    return caseView(await this.load({ AND: [{ id }, this.own(p)] }), 'CUSTOMER');
  }
  private async write(p: Party, id: string, message: string, appeal: boolean) {
    await rateLimit(this.redis, `case-write:${scopeOf(p)}`, 60, 3600);
    await this.one(p, id);
    await withTx(this.db, (tx) =>
      customerWrites(tx, { caseId: id, userId: 'userId' in p ? p.userId : null, message, appeal }),
    );
    return this.one(p, id);
  }
  @GuestOk()
  @Post('complaints/:id/messages')
  @Contract({ body: caseMessageInput, response: complaintView, status: 201 })
  message(
    @CurrentParty() p: Party,
    @Param('id', IdParam) id: string,
    @Body(new Zod(caseMessageInput)) { message }: z.output<typeof caseMessageInput>,
  ) {
    return this.write(p, id, message, false);
  }
  @GuestOk()
  @Post('complaints/:id/appeal')
  @Contract({ body: caseMessageInput, response: complaintView, status: 201 })
  appeal(
    @CurrentParty() p: Party,
    @Param('id', IdParam) id: string,
    @Body(new Zod(caseMessageInput)) { message }: z.output<typeof caseMessageInput>,
  ) {
    return this.write(p, id, message, true);
  }
  @GuestOk()
  @Post('complaints/:id/files')
  @FileUpload()
  @Contract({ response: complaintView, status: 201 })
  async file(
    @CurrentParty() p: Party,
    @Param('id', IdParam) id: string,
    @UploadedFile() file?: UploadedFileData,
  ) {
    await rateLimit(this.redis, `case-file:${scopeOf(p)}`, 20, 3600);
    await this.one(p, id);
    let key: string | undefined;
    try {
      await withTx(this.db, async (tx) => {
        key = await attach(tx, this.storage, {
          caseId: id,
          userId: 'userId' in p ? p.userId : null,
          body: need(file),
        });
      });
    } catch (e) {
      if (key) await this.storage.remove(key);
      throw e;
    }
    return this.one(p, id);
  }
  @GuestOk()
  @Get('complaints/:id/files/:eventId')
  async read(
    @CurrentParty() p: Party,
    @Param('id', IdParam) id: string,
    @Param('eventId', IdParam) eventId: string,
    @Res() res: Response,
  ) {
    await this.send(await this.load({ AND: [{ id }, this.own(p)] }), eventId, 'CUSTOMER', res);
  }

  /* ---------- the shop ---------- */
  private async atShop(userId: string, id: string) {
    const c = await this.load({ id });
    if (!c.businessId || !shopMaySee(c)) throw notFound('Case');
    await this.access.requireBusiness(userId, c.businessId, 'business.manage');
    return c;
  }
  @Get('provider/businesses/:id/complaints')
  @Contract({ response: page(complaintRow) })
  async shopList(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) businessId: string,
    @Query(new Zod(listQuery)) q: ListQuery,
  ) {
    await this.access.requireBusiness(p.userId, businessId, 'business.manage');
    return this.page({ businessId, caseEvents: { some: { type: { in: ['SHARED', 'ASK_SHOP'] } } } }, q);
  }
  @Get('provider/complaints/:id')
  @Contract({ response: complaintView })
  async shopOne(@CurrentUser() p: Principal, @Param('id', IdParam) id: string) {
    return caseView(await this.atShop(p.userId, id), 'BUSINESS');
  }
  @Post('provider/complaints/:id/messages')
  @Contract({ body: caseMessageInput, response: complaintView, status: 201 })
  async shopMessage(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) id: string,
    @Body(new Zod(caseMessageInput)) { message }: z.output<typeof caseMessageInput>,
  ) {
    await this.atShop(p.userId, id);
    await withTx(this.db, (tx) => shopWrites(tx, { caseId: id, userId: p.userId, message }));
    return this.shopOne(p, id);
  }
  @Get('provider/complaints/:id/files/:eventId')
  async shopFile(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) id: string,
    @Param('eventId', IdParam) eventId: string,
    @Res() res: Response,
  ) {
    await this.send(await this.atShop(p.userId, id), eventId, 'BUSINESS', res);
  }

  /* ---------- Kramik ---------- */
  @Get('admin/cases')
  @Contract({ response: page(complaintRow) })
  async cases(@CurrentUser() p: Principal, @Query(new Zod(listQuery)) q: ListQuery) {
    await this.access.requirePlatform(p.userId, 'platform.support', 'platform.finance');
    return this.page(
      {
        ...(q.status === 'WAITING'
          ? { status: { in: ['OPEN', 'APPEALED'] } }
          : q.status
            ? { status: q.status }
            : {}),
        ...(q.mine ? { assignedToId: p.userId } : {}),
      },
      q,
    );
  }
  @Get('admin/cases/:id')
  @Contract({ response: adminCase })
  async adminOne(@CurrentUser() p: Principal, @Param('id', IdParam) id: string): Promise<AdminCase> {
    const permissions = await this.access.requirePlatform(p.userId, 'platform.support', 'platform.finance');
    const c = await this.load({ id });
    const [customer, assignee, booking] = await Promise.all([
      c.customerId ? this.db.user.findUnique({ where: { id: c.customerId } }) : null,
      c.assignedToId ? this.db.user.findUnique({ where: { id: c.assignedToId } }) : null,
      c.bookingId
        ? this.db.booking.findUniqueOrThrow({
            where: { id: c.bookingId },
            include: { guestSession: true, attendee: true },
          })
        : null,
    ]);
    const books = booking && (await booksOf(this.db, booking));
    const refundable =
      books && booking.status === 'COMPLETED' ? books.collectedMinor - books.refundedMinor : 0;
    return {
      ...caseView(c, 'PLATFORM'),
      customer: {
        name: customer?.name ?? booking?.attendee?.name ?? null,
        phone: customer?.phone ?? booking?.guestSession?.verifiedPhone ?? null,
        guest: !c.customerId,
      },
      assignee: assignee && { id: assignee.id, name: assignee.name, me: assignee.id === p.userId },
      booking: booking && {
        status: booking.status,
        startedAt: booking.startedAt?.toISOString() ?? null,
        endedAt: booking.completedAt?.toISOString() ?? null,
        startedWithoutPin: booking.startMethod === 'EXCEPTION',
        paidMinor: books!.collectedMinor,
        refundableMinor: refundable,
      },
      canRefund: permissions.has('platform.finance') && refundable > 0,
    };
  }
  @Post('admin/cases/:id/actions')
  @HttpCode(200)
  @Contract({ body: caseActionInput, response: adminCase })
  async act(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(caseActionInput)) body: CaseActionInput,
  ) {
    // Support looks after cases; only finance can decide about money.
    if (body.action === 'REFUND') await this.access.requirePlatform(p.userId, 'platform.finance');
    else if (body.action === 'NOTE')
      await this.access.requirePlatform(p.userId, 'platform.support', 'platform.finance');
    else await this.access.requirePlatform(p.userId, 'platform.support');
    await withTx(this.db, (tx) =>
      handleCase(tx, {
        caseId: id,
        step: body.action === 'REPLY' && body.waitForCustomer ? 'ASK_CUSTOMER' : body.action,
        message: 'message' in body ? body.message : undefined,
        amountMinor: body.action === 'REFUND' ? body.amountMinor : undefined,
        actor: { kind: 'SYSTEM', userId: p.userId, traceId },
      }),
    );
    return this.adminOne(p, id);
  }
  /** Every opening of a private file is recorded before it is sent. */
  @Get('admin/cases/:id/files/:eventId')
  async adminFile(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Param('eventId', IdParam) eventId: string,
    @Res() res: Response,
  ) {
    await this.access.requirePlatform(p.userId, 'platform.support', 'platform.finance');
    const c = await this.load({ id });
    await audit(this.db, {
      actorId: p.userId,
      action: 'case.file_viewed',
      targetType: 'complaint',
      targetId: id,
      businessId: c.businessId ?? undefined,
      traceId,
    });
    await this.send(c, eventId, 'PLATFORM', res);
  }
}
