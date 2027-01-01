import {
  REVIEW_EDIT_DAYS,
  type MyReview,
  type ReviewFault,
  type ReviewItem,
  type ReviewSummary,
} from '@kramik/shared';
import type { Booking, Prisma, Review } from '@prisma/client';
import { audit } from './audit';
import { withTx, type Db, type Tx } from './db';
import { AppError, notFound } from './errors';
import { emit } from './outbox';
import type { Actor } from './steps';

const DAY = 86_400_000;
const until = (completedAt: Date) => new Date(completedAt.getTime() + REVIEW_EDIT_DAYS * DAY);
/** Only the first name, and nothing for guests or accounts that were closed. */
export const firstName = (name: string | null | undefined) =>
  name?.trim().split(/\s+/)[0]?.slice(0, 30) || null;
export const REVIEW_INCLUDE = {
  reviewer: { select: { name: true, status: true } },
  _count: { select: { reviewVersions: true } },
} satisfies Prisma.ReviewInclude;
export const reviewOf = (
  r: Review & {
    reviewer: { name: string | null; status: string } | null;
    _count: { reviewVersions: number };
  },
): ReviewItem => ({
  id: r.id,
  rating: r.rating,
  comment: r.comment,
  author: r.reviewer?.status === 'ACTIVE' ? firstName(r.reviewer.name) : null,
  at: r.createdAt.toISOString(),
  edited: r._count.reviewVersions > 1,
  response: r.providerResponse,
  responseAt: r.responseAt?.toISOString() ?? null,
});
export async function reviewSummaryOf(db: Db, businessId: string): Promise<ReviewSummary> {
  const rows = await db.review.groupBy({
    by: ['rating'],
    where: { businessId, moderation: 'PUBLISHED' },
    _count: true,
  });
  const stars = [1, 2, 3, 4, 5].map((n) => rows.find((r) => r.rating === n)?._count ?? 0);
  const count = stars.reduce((a, n) => a + n, 0);
  const total = stars.reduce((a, n, i) => a + n * (i + 1), 0);
  return { average: count ? Math.round((total / count) * 10) / 10 : null, count, stars };
}

/** People who work at a shop, or own it, cannot rate it. */
const insider = async (db: Db | Tx, userId: string | null, businessId: string) =>
  !!userId &&
  (await db.membership.count({ where: { userId, businessId, status: { not: 'REVOKED' } } })) +
    (await db.business.count({ where: { id: businessId, ownerId: userId } })) >
    0;
async function refusal(db: Db | Tx, b: Booking, userId: string | null, businessId: string, now: Date) {
  if (b.status !== 'COMPLETED') return 'You can write a review after your visit';
  if (until(b.completedAt!) <= now)
    return `Reviews can be written or changed for ${REVIEW_EDIT_DAYS} days after a visit`;
  if (await insider(db, userId, businessId)) return 'You work at this shop, so you cannot review it';
  return null;
}
export async function myReviewOf(db: Db, b: Booking, userId: string | null): Promise<MyReview> {
  const { businessId } = await db.branch.findUniqueOrThrow({ where: { id: b.branchId } });
  const [review, reason] = await Promise.all([
    db.review.findUnique({ where: { bookingId: b.id }, include: REVIEW_INCLUDE }),
    refusal(db, b, userId, businessId, new Date()),
  ]);
  // Taking a hidden review and writing it again would undo the decision.
  const blocked =
    review?.moderation === 'HIDDEN' ? 'This review was hidden because it broke the review rules' : reason;
  return {
    allowed: !blocked,
    reason: blocked,
    editableUntil: b.completedAt && until(b.completedAt).toISOString(),
    review: review && {
      ...reviewOf(review),
      hidden: review.moderation === 'HIDDEN' ? review.hiddenReason : null,
    },
  };
}
/** One review for one finished visit. Changing it keeps every earlier version. */
export async function saveReview(
  db: Db,
  o: { booking: Booking; userId: string | null; rating: number; comment: string | null; traceId?: string },
) {
  await withTx(db, async (tx) => {
    const b = o.booking;
    await tx.$queryRaw`SELECT 1 FROM bookings WHERE id = ${b.id}::uuid FOR UPDATE`;
    const { businessId } = await tx.branch.findUniqueOrThrow({ where: { id: b.branchId } });
    const no = await refusal(tx, b, o.userId, businessId, new Date());
    if (no) throw new AppError(b.status === 'COMPLETED' ? 'CONFLICT' : 'INVALID_TRANSITION', no);
    const old = await tx.review.findUnique({
      where: { bookingId: b.id },
      include: { _count: { select: { reviewVersions: true } } },
    });
    if (old?.moderation === 'HIDDEN')
      throw new AppError('CONFLICT', 'This review was hidden because it broke the review rules');
    if (old && old.rating === o.rating && old.comment === o.comment) return;
    const words = { rating: o.rating, comment: o.comment };
    const review = old
      ? await tx.review.update({ where: { id: old.id }, data: { ...words, decidedAt: null } })
      : await tx.review.create({
          data: { ...words, bookingId: b.id, reviewerId: o.userId ?? b.customerId, businessId },
        });
    await tx.reviewVersion.create({
      data: { ...words, reviewId: review.id, version: (old?._count.reviewVersions ?? 0) + 1 },
    });
    await emit(tx, {
      aggregateType: 'review',
      aggregateId: review.id,
      eventType: old ? 'review.changed' : 'review.written',
      branchId: b.branchId,
      payload: {},
      traceId: o.traceId,
    });
  });
}
export async function replyToReview(tx: Tx, o: { review: Review; text: string; actor: Actor }) {
  await tx.review.update({
    where: { id: o.review.id },
    data: { providerResponse: o.text, responseAt: new Date() },
  });
  await audit(tx, {
    actorId: o.actor.userId,
    action: o.review.providerResponse ? 'review.reply_changed' : 'review.replied',
    targetType: 'review',
    targetId: o.review.id,
    businessId: o.review.businessId,
    // The earlier reply stays traceable, so it cannot be quietly rewritten.
    changes: o.review.providerResponse ? { before: o.review.providerResponse } : {},
    traceId: o.actor.traceId,
  });
}
export async function reportReview(
  tx: Tx,
  o: { reviewId: string; reporterId: string; reason: ReviewFault; note: string | null },
) {
  const r = await tx.review.findFirst({ where: { id: o.reviewId, moderation: { not: 'HIDDEN' } } });
  if (!r) throw notFound('Review');
  const { count } = await tx.reviewReport.createMany({ data: [o], skipDuplicates: true });
  if (!count) throw new AppError('CONFLICT', 'You have already reported this review');
  // It stays visible until a person at Kramik has read it. Reporting alone never hides anything.
  if (!r.decidedAt)
    await tx.review.update({ where: { id: r.id }, data: { reportedAt: r.reportedAt ?? new Date() } });
}
/** A person decides, with a reason from the published rules. A low rating is not one of them. */
export async function moderate(
  tx: Tx,
  o: { reviewId: string; hide: ReviewFault | null; note: string; actor: Actor },
) {
  await tx.$queryRaw`SELECT 1 FROM reviews WHERE id = ${o.reviewId}::uuid FOR UPDATE`;
  const r = await tx.review.findUnique({ where: { id: o.reviewId } });
  if (!r) throw notFound('Review');
  if (await insider(tx, o.actor.userId, r.businessId))
    throw new AppError('FORBIDDEN', 'You belong to this business, so someone else must decide');
  await tx.review.update({
    where: { id: r.id },
    data: {
      moderation: o.hide ? 'HIDDEN' : 'PUBLISHED',
      hiddenReason: o.hide,
      decidedAt: new Date(),
      reportedAt: null,
    },
  });
  await audit(tx, {
    actorId: o.actor.userId,
    action: o.hide ? 'review.hidden' : 'review.kept',
    targetType: 'review',
    targetId: r.id,
    businessId: r.businessId,
    reason: o.note,
    changes: { rating: r.rating, ...(o.hide ? { fault: o.hide } : {}) },
    traceId: o.actor.traceId,
  });
}
