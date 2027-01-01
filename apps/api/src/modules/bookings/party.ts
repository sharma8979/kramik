import type { Actor, Owner, Prisma } from '@kramik/server';
import type { bookingInput } from '@kramik/shared';
import type { z } from 'zod';
import type { Party } from '../../common/http';

export const ownerOf = (p: Party): Owner =>
  'userId' in p ? { customerId: p.userId } : { guestSessionId: p.guestId };
export const actorOf = (p: Party, traceId: string): Actor => ({
  kind: 'CUSTOMER',
  userId: 'userId' in p ? p.userId : null,
  traceId,
});
/** Scope for rate limits and idempotency keys. */
export const scopeOf = (p: Party) => ('userId' in p ? `user:${p.userId}` : `guest:${p.guestId}`);
/**
 * Bookings this person may see. A guest proved a phone number, so they see every guest booking made with it. An
 * account sees its own, and guest bookings it has linked.
 */
export const mine = (p: Party): Prisma.BookingWhereInput =>
  'userId' in p
    ? { OR: [{ customerId: p.userId }, { guestSession: { linkedUserId: p.userId } }] }
    : { guestSession: { verifiedPhone: p.phone } };

/** Who the booking is for: the customer, someone saved, or a new person who agreed. */
export const confirmWith = (b: z.output<typeof bookingInput>) =>
  b.attendeeId
    ? { id: b.attendeeId }
    : b.attendee && { name: b.attendee.name, relationship: b.attendee.relationship };
