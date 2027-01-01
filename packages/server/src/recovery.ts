import { randomInt } from 'node:crypto';
import { audit } from './audit';
import { digest } from './crypto';
import type { Tx } from './db';
import { AppError } from './errors';

/** Letters and digits that are hard to mistake for each other when written by hand. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 100 random bits in groups of five. Too many to guess, so a plain digest protects it like any other token. */
export function newRecoveryCode() {
  const code = Array.from({ length: 20 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return { shown: code.match(/.{5}/g)!.join('-'), digest: digest(code) };
}

export const badRecoveryCode = () =>
  new AppError('RECOVERY_INVALID', 'This recovery code is not right, or was already used');

/**
 * Gives an account another number, which the caller has just proved with a code. Everyone else who was signed in is
 * signed out. Returns the number it had before.
 */
export async function moveToNumber(
  tx: Tx,
  o: {
    userId: string;
    phone: string;
    keepSession: string | null;
    /** Set when the person proved the account with a recovery code instead of a session. */
    recoveryDigest?: string;
    traceId?: string;
  },
): Promise<string | null> {
  const rows = await tx.$queryRaw<
    { id: string; phone: string | null; status: string; recoveryDigest: string | null }[]
  >`
    SELECT id, phone, status, recovery_digest "recoveryDigest" FROM users WHERE id = ${o.userId}::uuid OR phone = ${o.phone} ORDER BY id FOR UPDATE`;
  const me = rows.find((r) => r.id === o.userId);
  // Asked again under the lock: of two people with the same code, only the first gets in.
  if (o.recoveryDigest && me?.recoveryDigest !== o.recoveryDigest) throw badRecoveryCode();
  if (me?.status !== 'ACTIVE')
    throw new AppError('FORBIDDEN', 'This account is unavailable. Please contact support.');
  const other = rows.find((r) => r.id !== o.userId);
  if (other) await closeUnused(tx, other, o.traceId);
  const now = new Date();
  await tx.user.update({
    where: { id: o.userId },
    // A recovery code works once. Changing the number while signed in leaves it as it is.
    data: { phone: o.phone, ...(o.recoveryDigest && { recoveryDigest: null, recoveryMadeAt: null }) },
  });
  await tx.authSession.updateMany({
    where: { userId: o.userId, revokedAt: null, ...(o.keepSession && { id: { not: o.keepSession } }) },
    data: { revokedAt: now, revokeReason: 'number_changed' },
  });
  // A phone that was lost must not go on showing messages. This device can turn them on again.
  await tx.pushSubscription.updateMany({
    where: { userId: o.userId, revokedAt: null },
    data: { revokedAt: now },
  });
  await audit(tx, {
    actorId: o.userId,
    action: o.recoveryDigest ? 'account.recovered' : 'account.number_changed',
    targetType: 'user',
    targetId: o.userId,
    traceId: o.traceId,
  });
  return me.phone;
}

/**
 * Someone who lost a number often signs in with the new one first, which makes an empty account. That one may go. An
 * account that was used stays, because two histories cannot be joined without asking both.
 */
async function closeUnused(tx: Tx, other: { id: string; status: string }, traceId?: string) {
  const u = await tx.user.findUniqueOrThrow({
    where: { id: other.id },
    select: {
      secondStep: { select: { userId: true } },
      _count: {
        select: {
          memberships: true,
          businesss: true,
          bookings: true,
          bookingHolds: true,
          guestSessions: true,
          attendees: true,
          favourites: true,
          complaintsAsCustomer: true,
          waitlistEntries: true,
        },
      },
    },
  });
  if (other.status !== 'ACTIVE' || u.secondStep || Object.values(u._count).some((n) => n > 0))
    throw new AppError(
      'NUMBER_IN_USE',
      'This number already has its own Kramik account. Use another number, or write to support.',
    );
  const now = new Date();
  await tx.user.update({
    where: { id: other.id },
    data: {
      status: 'DELETED',
      name: null,
      phone: null,
      email: null,
      recoveryDigest: null,
      recoveryMadeAt: null,
    },
  });
  await tx.authSession.updateMany({
    where: { userId: other.id, revokedAt: null },
    data: { revokedAt: now, revokeReason: 'number_changed' },
  });
  await tx.pushSubscription.updateMany({
    where: { userId: other.id, revokedAt: null },
    data: { revokedAt: now },
  });
  await audit(tx, {
    actorId: null,
    action: 'account.unused_closed',
    targetType: 'user',
    targetId: other.id,
    traceId,
  });
}
