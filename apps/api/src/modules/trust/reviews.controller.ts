import { Body, Controller, Get, HttpCode, Inject, Ip, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  moderate,
  myReviewOf,
  notFound,
  rateLimit,
  replyToReview,
  reportReview,
  REVIEW_INCLUDE,
  reviewOf,
  reviewSummaryOf,
  saveReview,
  withTx,
  type Db,
  type Redis,
} from '@kramik/server';
import {
  adminReview,
  moderationInput,
  myReview,
  page,
  reviewInput,
  reviewPage,
  reviewReplyInput,
  reviewReportInput,
  shopReviews,
  type AdminReview,
  type Page,
  type ReviewFault,
  type ReviewPage,
  type ShopReviews,
} from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import {
  Contract,
  CurrentParty,
  CurrentUser,
  GuestOk,
  IdParam,
  Public,
  TraceId,
  Zod,
  type Party,
  type Principal,
} from '../../common/http';
import { DB, REDIS } from '../../common/tokens';
import { BookingsService } from '../bookings/bookings.service';
import { scopeOf } from '../bookings/party';

const listQuery = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
type ListQuery = z.output<typeof listQuery>;
const paged = (q: ListQuery) => ({
  orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
  take: q.limit + 1,
  ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
});
const cut = <T extends { id: string }>(rows: T[], limit: number) => ({
  rows: rows.slice(0, limit),
  nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
});

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly bookings: BookingsService,
    private readonly access: AccessService,
  ) {}

  @Public()
  @Get('businesses/:id/reviews')
  @Contract({ response: reviewPage, auth: false })
  async list(
    @Ip() ip: string,
    @Param('id', IdParam) businessId: string,
    @Query(new Zod(listQuery)) q: ListQuery,
  ): Promise<ReviewPage> {
    await rateLimit(this.redis, `reviews:${ip}`, 120, 60);
    if (!(await this.db.business.count({ where: { id: businessId, verificationStatus: 'VERIFIED' } })))
      throw notFound('Business');
    const [summary, found] = await Promise.all([
      reviewSummaryOf(this.db, businessId),
      this.db.review.findMany({
        where: { businessId, moderation: 'PUBLISHED' },
        include: REVIEW_INCLUDE,
        ...paged(q),
      }),
    ]);
    const { rows, nextCursor } = cut(found, q.limit);
    return { summary, items: rows.map(reviewOf), nextCursor };
  }

  @GuestOk()
  @Get('bookings/:id/review')
  @Contract({ response: myReview })
  async mine(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    return myReviewOf(this.db, await this.bookings.owned(p, id), 'userId' in p ? p.userId : null);
  }
  private async save(p: Party, bookingId: string, body: z.output<typeof reviewInput>, traceId: string) {
    await rateLimit(this.redis, `review:${scopeOf(p)}`, 20, 3600);
    const booking = await this.bookings.owned(p, bookingId);
    await saveReview(this.db, { booking, userId: 'userId' in p ? p.userId : null, ...body, traceId });
    return this.mine(p, bookingId);
  }
  /** One review per finished visit. Sending it again changes it, and earlier versions are kept. */
  @GuestOk()
  @Post('bookings/:id/review')
  @Contract({ body: reviewInput, response: myReview, status: 201 })
  write(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reviewInput)) body: z.output<typeof reviewInput>,
  ) {
    return this.save(p, id, body, traceId);
  }
  @GuestOk()
  @Patch('reviews/:id')
  @Contract({ body: reviewInput, response: myReview })
  async change(
    @CurrentParty() p: Party,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reviewInput)) body: z.output<typeof reviewInput>,
  ) {
    const r = await this.db.review.findUnique({ where: { id } });
    if (!r) throw notFound('Review');
    return this.save(p, r.bookingId, body, traceId);
  }

  @Post('reviews/:id/report')
  @HttpCode(200)
  @Contract({ body: reviewReportInput })
  async report(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) reviewId: string,
    @Body(new Zod(reviewReportInput)) body: z.output<typeof reviewReportInput>,
  ) {
    await rateLimit(this.redis, `report:${p.userId}`, 20, 3600);
    await withTx(this.db, (tx) => reportReview(tx, { reviewId, reporterId: p.userId, ...body }));
  }

  /* ---------- the shop ---------- */
  @Get('provider/businesses/:id/reviews')
  @Contract({ response: shopReviews })
  async shop(
    @CurrentUser() p: Principal,
    @Param('id', IdParam) businessId: string,
    @Query(new Zod(listQuery)) q: ListQuery,
  ): Promise<ShopReviews> {
    const { permissions } = await this.access.requireBusiness(
      p.userId,
      businessId,
      'reports.view',
      'business.manage',
    );
    const [summary, found] = await Promise.all([
      reviewSummaryOf(this.db, businessId),
      this.db.review.findMany({
        where: { businessId },
        include: {
          ...REVIEW_INCLUDE,
          booking: { select: { reference: true } },
          reviewReports: { where: { reporterId: p.userId } },
        },
        ...paged(q),
      }),
    ]);
    const { rows, nextCursor } = cut(found, q.limit);
    return {
      summary,
      nextCursor,
      canReply: permissions.has('business.manage'),
      items: rows.map((r) => ({
        ...reviewOf(r),
        reference: r.booking.reference,
        hidden: r.moderation === 'HIDDEN',
        reported: r.reviewReports.length > 0,
      })),
    };
  }
  @Post('provider/reviews/:id/response')
  @HttpCode(200)
  @Contract({ body: reviewReplyInput })
  async reply(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(reviewReplyInput)) { text }: z.output<typeof reviewReplyInput>,
  ) {
    const review = await this.db.review.findUnique({ where: { id } });
    if (!review) throw notFound('Review');
    await this.access.requireBusiness(userId, review.businessId, 'business.manage');
    await withTx(this.db, (tx) =>
      replyToReview(tx, { review, text, actor: { kind: 'STAFF', userId, traceId } }),
    );
  }

  /* ---------- Kramik ---------- */
  @Get('admin/reviews')
  @Contract({ response: page(adminReview) })
  async reported(
    @CurrentUser() p: Principal,
    @Query(new Zod(listQuery.extend({ scope: z.enum(['reported', 'hidden', 'all']).default('reported') })))
    q: ListQuery & { scope: 'reported' | 'hidden' | 'all' },
  ): Promise<Page<AdminReview>> {
    await this.access.requirePlatform(p.userId, 'platform.support');
    const found = await this.db.review.findMany({
      where:
        q.scope === 'reported'
          ? { reportedAt: { not: null } }
          : q.scope === 'hidden'
            ? { moderation: 'HIDDEN' }
            : {},
      include: {
        ...REVIEW_INCLUDE,
        business: { select: { name: true } },
        reviewVersions: { orderBy: { version: 'desc' } },
        reviewReports: { orderBy: { createdAt: 'asc' } },
      },
      ...paged(q),
    });
    const { rows, nextCursor } = cut(found, q.limit);
    const staff = await this.db.membership.findMany({
      where: {
        userId: { in: rows.flatMap((r) => r.reviewReports.map((x) => x.reporterId)) },
        businessId: { not: null },
      },
      select: { userId: true, businessId: true },
    });
    return {
      nextCursor,
      items: rows.map((r) => ({
        ...reviewOf(r),
        businessId: r.businessId,
        businessName: r.business.name,
        moderation: r.moderation,
        hiddenReason: r.hiddenReason,
        reports: r.reviewReports.map((x) => ({
          reason: x.reason as ReviewFault,
          note: x.note,
          byShop: staff.some((m) => m.userId === x.reporterId && m.businessId === r.businessId),
          at: x.createdAt.toISOString(),
        })),
        versions: r.reviewVersions.map((v) => ({
          rating: v.rating,
          comment: v.comment,
          at: v.editedAt.toISOString(),
        })),
      })),
    };
  }
  @Post('admin/reviews/:id/decision')
  @HttpCode(200)
  @Contract({ body: moderationInput })
  async decide(
    @CurrentUser() { userId }: Principal,
    @TraceId() traceId: string,
    @Param('id', IdParam) id: string,
    @Body(new Zod(moderationInput)) body: z.output<typeof moderationInput>,
  ) {
    await this.access.requirePlatform(userId, 'platform.support');
    await withTx(this.db, (tx) =>
      moderate(tx, {
        reviewId: id,
        hide: body.action === 'HIDE' ? body.fault : null,
        note: body.note,
        actor: { kind: 'SYSTEM', userId, traceId },
      }),
    );
  }
}
