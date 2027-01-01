import { audit } from './audit';
import { withTx, type Db } from './db';
import { AppError } from './errors';

/** Deleting an account asks for a sign-in this recent, so an unlocked phone is not enough. */
export const FRESH_SIGN_IN_MS = 15 * 60_000;

/** Everything Kramik keeps about one person, in a form they can read and take with them. */
export async function exportOf(db: Db, userId: string) {
  const mine = { OR: [{ customerId: userId }, { guestSession: { linkedUserId: userId } }] };
  const [profile, bookings, reviews, complaints, messages, favourites, memberships] = await Promise.all([
    db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        name: true,
        phone: true,
        email: true,
        language: true,
        createdAt: true,
        reminderMinutes: true,
        recoveryMadeAt: true,
        attendees: { select: { name: true, relationship: true, consentAt: true } },
        notificationPreferences: {
          select: { channel: true, transactional: true, marketing: true, updatedAt: true },
        },
        authSessions: { select: { createdAt: true, userAgent: true, revokedAt: true } },
      },
    }),
    db.booking.findMany({
      where: mine,
      orderBy: { createdAt: 'asc' },
      select: {
        reference: true,
        status: true,
        mode: true,
        source: true,
        createdAt: true,
        scheduledStart: true,
        checkedInAt: true,
        startedAt: true,
        completedAt: true,
        totalAmountMinor: true,
        finalAmountMinor: true,
        cancelFeeMinor: true,
        branch: { select: { name: true, business: { select: { name: true } } } },
        attendee: { select: { name: true } },
        bookingItems: { select: { serviceVersion: { select: { service: { select: { name: true } } } } } },
        paymentOrders: {
          select: {
            method: true,
            payments: {
              select: {
                amountMinor: true,
                means: true,
                status: true,
                createdAt: true,
                refunds: { select: { amountMinor: true, status: true, reason: true, createdAt: true } },
              },
            },
          },
        },
      },
    }),
    db.review.findMany({
      where: { booking: mine },
      select: {
        rating: true,
        comment: true,
        createdAt: true,
        reviewVersions: { select: { rating: true, comment: true, editedAt: true } },
      },
    }),
    db.complaint.findMany({
      where: { OR: [{ customerId: userId }, { booking: mine }] },
      select: {
        reference: true,
        category: true,
        status: true,
        createdAt: true,
        caseEvents: { where: { by: 'CUSTOMER' }, select: { type: true, message: true, createdAt: true } },
      },
    }),
    db.notification.findMany({
      where: { recipientUserId: userId },
      orderBy: { createdAt: 'asc' },
      select: { channel: true, title: true, body: true, status: true, createdAt: true, readAt: true },
    }),
    db.favourite.findMany({
      where: { userId },
      select: { createdAt: true, business: { select: { name: true } } },
    }),
    db.membership.findMany({
      where: { userId },
      select: {
        status: true,
        createdAt: true,
        role: { select: { key: true } },
        business: { select: { name: true } },
      },
    }),
  ]);
  return {
    madeAt: new Date().toISOString(),
    profile,
    bookings,
    reviews,
    complaints,
    messages,
    favourites,
    memberships,
  };
}

/**
 * Closes an account. What identifies the person goes at once; bookings, payments and cases stay without a name, because
 * the shop's books and any dispute need them.
 */
export async function erase(db: Db, userId: string, traceId?: string) {
  await withTx(db, async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.status === 'DELETED') return;
    const mine = { OR: [{ customerId: userId }, { guestSession: { linkedUserId: userId } }] };
    const [open, works, owns, money] = await Promise.all([
      tx.booking.count({
        where: { ...mine, status: { in: ['SCHEDULED', 'WAITING', 'CALLED', 'IN_SERVICE'] } },
      }),
      tx.membership.count({ where: { userId, status: 'ACTIVE' } }),
      tx.business.count({ where: { ownerId: userId } }),
      tx.booking.count({ where: { ...mine, paymentState: 'REFUND_PENDING' } }),
    ]);
    if (open) throw new AppError('CONFLICT', 'Finish or cancel your open bookings first');
    if (money)
      throw new AppError(
        'CONFLICT',
        'A refund to you is still on its way. Please wait until it has arrived.',
      );
    if (owns)
      throw new AppError('CONFLICT', 'You own a business. Ask support to move it to someone else first.');
    if (works) throw new AppError('CONFLICT', 'You still work at a shop. Ask its owner to remove you first.');
    const now = new Date();
    await tx.user.update({
      where: { id: userId },
      data: {
        status: 'DELETED',
        name: null,
        phone: null,
        email: null,
        preferences: {},
        recoveryDigest: null,
        recoveryMadeAt: null,
      },
    });
    await tx.attendee.updateMany({
      where: { OR: [{ userId }, { guestSession: { linkedUserId: userId } }] },
      data: { name: 'Deleted' },
    });
    await tx.authSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    await tx.guestSession.updateMany({
      where: { linkedUserId: userId },
      data: { revokedAt: now, verifiedPhone: `deleted:${userId}` },
    });
    await tx.pushSubscription.updateMany({
      where: { OR: [{ userId }, { guestSession: { linkedUserId: userId } }], revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.favourite.deleteMany({ where: { userId } });
    await tx.notificationAttempt.deleteMany({ where: { notification: { recipientUserId: userId } } });
    await tx.notification.deleteMany({ where: { recipientUserId: userId } });
    await tx.privacyRequest.create({ data: { userId, type: 'ERASE' } });
    await audit(tx, {
      actorId: userId,
      action: 'account.erased',
      targetType: 'user',
      targetId: userId,
      traceId,
    });
  });
}

/**
 * Waiting done somewhere else: from joining the live queue to arriving at the shop. It assumes the person would
 * otherwise have stood there all that time, so it is an estimate and is always shown as one.
 */
export const timeSavedOf = (
  db: Db,
  userId: string,
): Promise<{ month: string; visits: number; minutes: number }[]> =>
  db.$queryRaw`
    SELECT to_char(b.created_at AT TIME ZONE br.timezone, 'YYYY-MM') "month", count(*)::int visits,
      sum(EXTRACT(EPOCH FROM b.checked_in_at - b.created_at) / 60)::int minutes
    FROM bookings b JOIN branches br ON br.id = b.branch_id JOIN queue_entries q ON q.booking_id = b.id
    LEFT JOIN guest_sessions g ON g.id = b.guest_session_id
    WHERE (b.customer_id = ${userId}::uuid OR g.linked_user_id = ${userId}::uuid) AND b.mode = 'LIVE_QUEUE'
      AND b.status = 'COMPLETED' AND b.source IN ('ONLINE','GUEST') AND b.checked_in_at > b.created_at
      AND q.queue_date = business_day(b.created_at, br.timezone, br.day_ends_min)
    GROUP BY 1 ORDER BY 1 DESC LIMIT 24`;
