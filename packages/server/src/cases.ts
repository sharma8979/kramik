import { appealUntil, caseNext, mayRead, sharedWithShop, type CaseStep, type Viewer } from '@kramik/domain';
import type { CaseEventView, ComplaintCategory, ComplaintRow, ComplaintView } from '@kramik/shared';
import type { CaseActor, CaseEvent, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { audit } from './audit';
import type { Tx } from './db';
import { AppError, notFound } from './errors';
import { refundBooking } from './payments';
import { notifyOwner } from './notify';
import { reference, type Actor, type Owner } from './steps';
import { sniffFile, type StorageAdapter } from './storage';

export const CASE_INCLUDE = {
  booking: { select: { reference: true, customerId: true, guestSessionId: true, branchId: true } },
  business: { select: { name: true } },
  caseEvents: { orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.ComplaintInclude;
export type LoadedCase = Prisma.ComplaintGetPayload<{ include: typeof CASE_INCLUDE }>;
const isShared = (c: Pick<LoadedCase, 'caseEvents'>) => c.caseEvents.some((e) => e.type === 'SHARED');
const appealed = (c: Pick<LoadedCase, 'caseEvents'>) => c.caseEvents.some((e) => e.type === 'APPEAL');
/** The shop is part of a case about a visit, or once Kramik has asked it something. */
export const shopMaySee = (c: Pick<LoadedCase, 'caseEvents'>) =>
  c.caseEvents.some((e) => e.type === 'SHARED' || e.type === 'ASK_SHOP');

export const caseRow = (c: Omit<LoadedCase, 'caseEvents'>): ComplaintRow => ({
  id: c.id,
  reference: c.reference,
  category: c.category as ComplaintCategory,
  status: c.status,
  businessName: c.business?.name ?? null,
  bookingReference: c.booking?.reference ?? null,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});
const eventOf = (e: CaseEvent, viewer: Viewer): CaseEventView => ({
  id: e.id,
  at: e.createdAt.toISOString(),
  by: e.by,
  mine: e.by === viewer,
  type: e.type,
  message: e.message,
  hasFile: !!e.evidenceKey,
  internal: e.internal,
});
const can = (c: LoadedCase, step: CaseStep) =>
  caseNext(c.status, step, {
    assigned: !!c.assignedToId,
    resolvedAt: c.resolvedAt,
    appealed: appealed(c),
    now: new Date(),
  });
export function caseView(c: LoadedCase, viewer: Viewer): ComplaintView {
  const shared = isShared(c);
  return {
    ...caseRow(c),
    bookingId: viewer === 'BUSINESS' && !shared ? null : c.bookingId,
    events: c.caseEvents
      .filter((e) => e.type !== 'SHARED' && mayRead(viewer, shared, e))
      .map((e) => eventOf(e, viewer)),
    canWrite: !!can(c, viewer === 'BUSINESS' ? 'SHOP_WRITES' : 'CUSTOMER_WRITES'),
    canAppeal: viewer === 'CUSTOMER' && !!can(c, 'APPEAL'),
    appealUntil: c.resolvedAt && !appealed(c) ? appealUntil(c.resolvedAt).toISOString() : null,
  };
}

const locked = async (tx: Tx, id: string) => {
  await tx.$queryRaw`SELECT 1 FROM complaints WHERE id = ${id}::uuid FOR UPDATE`;
  const c = await tx.complaint.findUnique({ where: { id }, include: CASE_INCLUDE });
  if (!c) throw notFound('Case');
  return c;
};
const add = (
  tx: Tx,
  complaintId: string,
  by: CaseActor,
  type: string,
  o: { actorId?: string | null; message?: string | null; internal?: boolean; evidenceKey?: string } = {},
) => tx.caseEvent.create({ data: { complaintId, by, type, ...o } });
function advance(c: LoadedCase, step: CaseStep) {
  const next = can(c, step);
  if (!next)
    throw new AppError(
      'INVALID_TRANSITION',
      c.status === 'CLOSED' || c.status === 'RESOLVED'
        ? 'This case has ended'
        : c.assignedToId
          ? 'This is not possible now'
          : 'Take this case first',
    );
  return next;
}

export async function openComplaint(
  tx: Tx,
  o: {
    /** Null for a guest, who is known through the booking. */
    userId: string | null;
    category: ComplaintCategory;
    message: string;
    bookingId: string | null;
    businessId: string | null;
  },
) {
  const booking = o.bookingId
    ? await tx.booking.findUniqueOrThrow({ where: { id: o.bookingId }, include: { branch: true } })
    : null;
  if (!booking && !o.userId)
    throw new AppError('VALIDATION_FAILED', 'Choose the booking this is about', {
      fieldErrors: { bookingId: ['Choose a booking, or sign in to write about something else'] },
    });
  const businessId = booking?.branch.businessId ?? o.businessId;
  if (
    o.businessId &&
    businessId === o.businessId &&
    !(await tx.business.count({ where: { id: o.businessId } }))
  )
    throw notFound('Business');
  // Two taps on "Send" are one case.
  const same = await tx.complaint.findFirst({
    where: {
      ...(booking ? { bookingId: booking.id } : { customerId: o.userId }),
      category: o.category,
      createdAt: { gt: new Date(Date.now() - 10 * 60_000) },
      caseEvents: { some: { type: 'OPENED', message: o.message } },
    },
  });
  if (same) return same.id;
  const c = await tx.complaint.create({
    data: {
      reference: `C-${reference()}`,
      category: o.category,
      customerId: o.userId ?? booking?.customerId,
      bookingId: booking?.id,
      businessId,
    },
  });
  await add(tx, c.id, 'CUSTOMER', 'OPENED', { actorId: o.userId, message: o.message });
  if (sharedWithShop(o.category, !!booking)) await add(tx, c.id, 'SYSTEM', 'SHARED');
  return c.id;
}
export async function customerWrites(
  tx: Tx,
  o: { caseId: string; userId: string | null; message: string; appeal?: boolean },
) {
  const c = await locked(tx, o.caseId);
  const status = advance(c, o.appeal ? 'APPEAL' : 'CUSTOMER_WRITES');
  await add(tx, c.id, 'CUSTOMER', o.appeal ? 'APPEAL' : 'MESSAGE', { actorId: o.userId, message: o.message });
  await tx.complaint.update({
    where: { id: c.id },
    // Someone else looks at an appeal, so it goes back to the open list.
    data: { status, ...(o.appeal ? { assignedToId: null, resolvedAt: null } : {}), updatedAt: new Date() },
  });
}
export async function shopWrites(tx: Tx, o: { caseId: string; userId: string; message: string }) {
  const c = await locked(tx, o.caseId);
  advance(c, 'SHOP_WRITES');
  await add(tx, c.id, 'BUSINESS', 'MESSAGE', { actorId: o.userId, message: o.message });
  await tx.complaint.update({ where: { id: c.id }, data: { updatedAt: new Date() } });
  if (isShared(c)) await tell(tx, c, 'CASE_REPLY');
}
/** Private files for a case: kept outside the public site, opened only by the people in the case. */
export async function attach(
  tx: Tx,
  storage: StorageAdapter,
  o: { caseId: string; userId: string | null; body: Buffer },
) {
  const c = await locked(tx, o.caseId);
  if (!can(c, 'CUSTOMER_WRITES')) throw new AppError('INVALID_TRANSITION', 'This case has ended');
  if (c.caseEvents.filter((e) => e.evidenceKey).length >= 5)
    throw new AppError('CONFLICT', 'A case can have at most 5 files');
  sniffFile(o.body, ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
  const evidenceKey = `evidence/${randomUUID()}`;
  await storage.put(evidenceKey, o.body);
  await add(tx, c.id, 'CUSTOMER', 'FILE', { actorId: o.userId, evidenceKey });
  await tx.complaint.update({ where: { id: c.id }, data: { updatedAt: new Date() } });
  return evidenceKey;
}

const tell = async (tx: Tx, c: LoadedCase, type: 'CASE_REPLY' | 'CASE_RESOLVED') => {
  const owner: Owner | null = c.customerId
    ? { customerId: c.customerId }
    : c.booking?.guestSessionId
      ? { guestSessionId: c.booking.guestSessionId }
      : null;
  if (owner)
    await notifyOwner(tx, {
      owner,
      branchId: c.booking?.branchId ?? null,
      type,
      key: `${c.id}:${c.caseEvents.length}:${type}`,
      data: { reference: c.reference, caseId: c.id },
    });
};
export type PlatformStep = Exclude<CaseStep, 'CUSTOMER_WRITES' | 'SHOP_WRITES' | 'APPEAL'>;
/** What Kramik's support and finance people do with a case. Every step is written down and cannot be changed. */
export async function handleCase(
  tx: Tx,
  o: {
    caseId: string;
    step: PlatformStep;
    message?: string;
    amountMinor?: number;
    actor: Actor & { userId: string };
  },
) {
  const c = await locked(tx, o.caseId);
  const me = o.actor.userId;
  if (o.step === 'TAKE' && c.assignedToId === me) return;
  if (
    o.step !== 'TAKE' &&
    o.step !== 'NOTE' &&
    o.step !== 'REFUND' &&
    c.assignedToId !== me &&
    c.status !== 'RESOLVED'
  )
    throw new AppError('CONFLICT', c.assignedToId ? 'Someone else has this case' : 'Take this case first');
  if (o.step === 'TAKE' && c.status === 'APPEALED') {
    const before = c.caseEvents.findLast((e) => e.type === 'RESOLVED')?.actorId;
    const others = await tx.membership.count({
      where: { userId: { not: me }, status: 'ACTIVE', role: { permissions: { has: 'platform.support' } } },
    });
    if (before === me && others)
      throw new AppError('CONFLICT', 'Someone other than the person who decided must look at an appeal');
  }
  const status = advance(c, o.step);
  if (o.step === 'REFUND') {
    if (!c.bookingId) throw new AppError('CONFLICT', 'This case is not about a booking');
    await refundBooking(tx, {
      bookingId: c.bookingId,
      amountMinor: o.amountMinor!,
      reason: 'COMPLAINT',
      note: `${c.reference}: ${o.message!}`,
      actor: { ...o.actor, kind: 'SYSTEM' },
    });
  }
  const type = {
    TAKE: 'TAKEN',
    REPLY: 'MESSAGE',
    ASK_CUSTOMER: 'MESSAGE',
    ASK_SHOP: 'ASK_SHOP',
    NOTE: 'NOTE',
    RESOLVE: 'RESOLVED',
    CLOSE: 'CLOSED',
    REFUND: 'REFUND',
  }[o.step];
  await add(tx, c.id, 'PLATFORM', type, { actorId: me, message: o.message, internal: o.step === 'NOTE' });
  await tx.complaint.update({
    where: { id: c.id },
    data: {
      status,
      updatedAt: new Date(),
      ...(o.step === 'TAKE' ? { assignedToId: me } : {}),
      ...(o.step === 'RESOLVE' ? { resolvedAt: new Date() } : {}),
    },
  });
  await audit(tx, {
    actorId: me,
    action: `case.${o.step.toLowerCase()}`,
    targetType: 'complaint',
    targetId: c.id,
    businessId: c.businessId ?? undefined,
    changes: { status, ...(o.amountMinor ? { amountMinor: o.amountMinor } : {}) },
    traceId: o.actor.traceId,
  });
  if (['REPLY', 'ASK_CUSTOMER', 'REFUND'].includes(o.step)) await tell(tx, c, 'CASE_REPLY');
  if (o.step === 'RESOLVE' || o.step === 'CLOSE') await tell(tx, c, 'CASE_RESOLVED');
}
export const fileOf = (c: LoadedCase, eventId: string, viewer: Viewer) => {
  const e = c.caseEvents.find((x) => x.id === eventId);
  if (!e?.evidenceKey || !mayRead(viewer, isShared(c), e)) throw notFound('File');
  return e.evidenceKey;
};
