import { z } from 'zod';
import { uuid } from './contracts';
import { COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, REVIEW_FAULTS } from './values';

const when = z.iso.datetime();
const words = (max: number) => z.string().trim().max(max);
const message = words(2000).min(10, 'Please write a little more');
export const reviewFault = z.enum(REVIEW_FAULTS);
export type ReviewFault = z.infer<typeof reviewFault>;
export const complaintCategory = z.enum(COMPLAINT_CATEGORIES);
export type ComplaintCategory = z.infer<typeof complaintCategory>;
export const complaintStatus = z.enum(COMPLAINT_STATUSES);
export type ComplaintStatusKey = z.infer<typeof complaintStatus>;

/* ---------- reviews ---------- */
export const reviewInput = z
  .object({
    rating: z.number().int().min(1, 'Choose 1 to 5 stars').max(5),
    comment: words(1000)
      .nullish()
      .transform((v) => v || null),
  })
  .strict();
export const reviewItem = z.object({
  id: uuid,
  rating: z.number().int(),
  comment: z.string().nullable(),
  /** First name only, or null for a guest. */
  author: z.string().nullable(),
  at: when,
  edited: z.boolean(),
  response: z.string().nullable(),
  responseAt: when.nullable(),
});
export type ReviewItem = z.infer<typeof reviewItem>;
export const reviewSummary = z.object({
  average: z.number().nullable(),
  count: z.number().int(),
  /** How many gave 1, 2, 3, 4 and 5 stars. */
  stars: z.array(z.number().int()).length(5),
});
export type ReviewSummary = z.infer<typeof reviewSummary>;
export const reviewPage = z.object({
  summary: reviewSummary,
  items: z.array(reviewItem),
  nextCursor: uuid.nullable(),
});
export type ReviewPage = z.infer<typeof reviewPage>;
/** The customer's own review of a visit. */
export const myReview = z.object({
  allowed: z.boolean(),
  /** Why not, in words for the customer. */
  reason: z.string().nullable(),
  editableUntil: when.nullable(),
  review: reviewItem.extend({ hidden: z.string().nullable() }).nullable(),
});
export type MyReview = z.infer<typeof myReview>;
export const reviewReplyInput = z.object({ text: words(1000).min(2, 'Write a reply') }).strict();
export const reviewReportInput = z
  .object({
    reason: reviewFault,
    note: words(300)
      .nullish()
      .transform((v) => v || null),
  })
  .strict();
export const shopReview = reviewItem.extend({
  reference: z.string(),
  hidden: z.boolean(),
  reported: z.boolean(),
});
export type ShopReview = z.infer<typeof shopReview>;
export const shopReviews = z.object({
  summary: reviewSummary,
  items: z.array(shopReview),
  nextCursor: uuid.nullable(),
  canReply: z.boolean(),
});
export type ShopReviews = z.infer<typeof shopReviews>;
export const adminReview = reviewItem.extend({
  businessId: uuid,
  businessName: z.string(),
  moderation: z.string(),
  hiddenReason: z.string().nullable(),
  reports: z.array(
    z.object({ reason: reviewFault, note: z.string().nullable(), byShop: z.boolean(), at: when }),
  ),
  versions: z.array(z.object({ rating: z.number().int(), comment: z.string().nullable(), at: when })),
});
export type AdminReview = z.infer<typeof adminReview>;
export const moderationInput = z.discriminatedUnion('action', [
  /** Only for something the rules forbid. A low rating is never a reason. */
  z
    .object({ action: z.literal('HIDE'), fault: reviewFault, note: words(300).min(5, 'Add a short reason') })
    .strict(),
  z.object({ action: z.literal('KEEP'), note: words(300).min(5, 'Add a short reason') }).strict(),
]);

/* ---------- complaints ---------- */
export const complaintInput = z
  .object({
    category: complaintCategory,
    message,
    bookingId: uuid.nullish().transform((v) => v ?? null),
    businessId: uuid.nullish().transform((v) => v ?? null),
  })
  .strict();
export const caseMessageInput = z.object({ message: words(2000).min(2, 'Write a message') }).strict();
export const caseEventView = z.object({
  id: uuid,
  at: when,
  by: z.enum(['CUSTOMER', 'BUSINESS', 'PLATFORM', 'SYSTEM']),
  mine: z.boolean(),
  type: z.string(),
  message: z.string().nullable(),
  hasFile: z.boolean(),
  /** Only Kramik's own staff see these. */
  internal: z.boolean(),
});
export type CaseEventView = z.infer<typeof caseEventView>;
export const complaintRow = z.object({
  id: uuid,
  reference: z.string(),
  category: complaintCategory,
  status: complaintStatus,
  businessName: z.string().nullable(),
  bookingReference: z.string().nullable(),
  createdAt: when,
  updatedAt: when,
});
export type ComplaintRow = z.infer<typeof complaintRow>;
export const complaintView = complaintRow.extend({
  bookingId: uuid.nullable(),
  events: z.array(caseEventView),
  canWrite: z.boolean(),
  canAppeal: z.boolean(),
  appealUntil: when.nullable(),
});
export type ComplaintView = z.infer<typeof complaintView>;
export const adminCase = complaintView.extend({
  customer: z.object({ name: z.string().nullable(), phone: z.string().nullable(), guest: z.boolean() }),
  assignee: z.object({ id: uuid, name: z.string().nullable(), me: z.boolean() }).nullable(),
  booking: z
    .object({
      status: z.string(),
      startedAt: when.nullable(),
      endedAt: when.nullable(),
      startedWithoutPin: z.boolean(),
      paidMinor: z.number().int(),
      refundableMinor: z.number().int(),
    })
    .nullable(),
  canRefund: z.boolean(),
});
export type AdminCase = z.infer<typeof adminCase>;
export const caseActionInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('TAKE') }).strict(),
  z.object({ action: z.literal('REPLY'), message, waitForCustomer: z.boolean().default(false) }).strict(),
  z.object({ action: z.literal('ASK_SHOP'), message }).strict(),
  z.object({ action: z.literal('NOTE'), message }).strict(),
  z.object({ action: z.literal('RESOLVE'), message }).strict(),
  z.object({ action: z.literal('CLOSE'), message }).strict(),
  z
    .object({ action: z.literal('REFUND'), amountMinor: z.number().int().min(1).max(100_000_000), message })
    .strict(),
]);
export type CaseActionInput = z.output<typeof caseActionInput>;

/* ---------- privacy ---------- */
export const eraseInput = z.object({ confirm: z.literal('DELETE') }).strict();
export const timeSaved = z.object({
  month: z.string(),
  /** Visits joined from somewhere else, with a recorded arrival. */
  visits: z.number().int(),
  /** Time between joining and arriving, for turns taken in the live queue only. An estimate. */
  minutes: z.number().int(),
  months: z.array(z.string()),
});
export type TimeSaved = z.infer<typeof timeSaved>;
