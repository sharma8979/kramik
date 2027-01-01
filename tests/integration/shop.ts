import { digest, randomToken, type Db } from '@kramik/server';
import type { BoardView, BookingView, HoldView, PinView, PolicyRules, TrackView } from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import { seedId } from '../../prisma/seed';
import { testPhone, type Client } from './helpers';

/** A zone where the clock now shows this hour, by default ten in the morning, so no test depends on the time of day. */
export const zoneAt = (hour = 10) => {
  const offset = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
};
export const RULES: PolicyRules = {
  bookingModes: ['LIVE_QUEUE', 'FIXED', 'HYBRID'],
  graceMinutes: 7,
  holdSeconds: 180,
  bufferMinutes: 0,
  reminderMinutes: [15],
  pin: { required: true, digits: 6, ttlMinutes: 15, maxAttempts: 5, cooldownMinutes: 5 },
  cancellation: { freeUntilMinutesBefore: 60, lateFeePercent: 0 },
  automaticNoShow: true,
};
/** The same opening hours on every day of the week. */
export const everyDay = (...hours: [string, string][]) =>
  Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, hours]));
export interface Shop {
  businessId: string;
  branchId: string;
  ownerId: string;
  staff: { id: string; resourceId: string }[];
  services: Record<string, string>;
}
/** A verified salon open all day: a 20-minute "cut" (₹150), a 10-minute "beard" (₹80), a 60-minute "colour" (₹600). */
export async function makeShop(
  db: Db,
  o: {
    staff?: string[][];
    rules?: Partial<PolicyRules>;
    operating?: boolean;
    categoryId?: string;
    /** Changes to the published version of a service, for example a price range. */
    versions?: Record<string, object>;
    /** The hour it is now at the shop. */
    hour?: number;
    hours?: ReturnType<typeof everyDay>;
  } = {},
): Promise<Shop> {
  const categoryId = o.categoryId ?? seedId('cat:salons');
  const owner = await db.user.create({ data: { phone: testPhone(), name: 'Shop Owner' } });
  const business = await db.business.create({
    data: {
      ownerId: owner.id,
      categoryId,
      name: 'Test Salon',
      slug: randomUUID(),
      verificationStatus: 'VERIFIED',
    },
  });
  const branchId = randomUUID();
  await db.$executeRaw`
    INSERT INTO branches (id, business_id, name, address_line, locality, city, pin_code, location, timezone, opening_rules, last_queue_heartbeat, updated_at)
    VALUES (${branchId}::uuid, ${business.id}::uuid, 'Main', '1 Test Road', 'Testpur', 'New Delhi', '110001',
      ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography, ${zoneAt(o.hour)}, ${JSON.stringify(o.hours ?? everyDay(['00:00', '24:00']))}::jsonb,
      ${o.operating === false ? null : new Date()}, now())`;
  await db.membership.create({
    data: { userId: owner.id, roleId: seedId('role:owner'), businessId: business.id },
  });
  await db.policyVersion.create({
    data: {
      branchId,
      categoryId,
      version: 1,
      rules: { ...RULES, ...o.rules } as object,
      effectiveAt: new Date(Date.now() - 60_000),
    },
  });
  const services: Shop['services'] = {};
  for (const [key, price, durationMin, durationLowMin, durationHighMin] of [
    ['cut', 15_000, 20, 15, 30],
    ['beard', 8_000, 10, 8, 15],
    ['colour', 60_000, 60, 45, 80],
  ] as const) {
    const s = await db.service.create({
      data: {
        branchId,
        categoryId,
        name: key,
        serviceVersions: {
          create: {
            version: 1,
            priceMinor: price,
            durationMin,
            durationLowMin,
            durationHighMin,
            requiredResourceTypes: ['STAFF'],
            ...o.versions?.[key],
          },
        },
      },
    });
    services[key] = s.id;
  }
  const staff: Shop['staff'] = [];
  for (const [i, skills] of (o.staff ?? [['cut', 'beard', 'colour']]).entries()) {
    const s = await db.staff.create({ data: { branchId, displayName: `Pro ${i + 1}` } });
    const r = await db.resource.create({
      data: {
        branchId,
        staffId: s.id,
        type: 'STAFF',
        name: s.displayName,
        resourceServices: { create: skills.map((k) => ({ serviceId: services[k]! })) },
        shifts: {
          create: {
            startAt: new Date(Date.now() - 86_400_000),
            endAt: new Date(Date.now() + 10 * 86_400_000),
          },
        },
      },
    });
    staff.push({ id: s.id, resourceId: r.id });
  }
  return { businessId: business.id, branchId, ownerId: owner.id, staff, services };
}

/** Signs a client in without the code flow, which has its own tests. */
export async function actAs(db: Db, client: Client, userId?: string) {
  const id = userId ?? (await db.user.create({ data: { phone: testPhone(), name: 'Asha Kumari' } })).id;
  const access = randomToken();
  await db.authSession.create({
    data: {
      userId: id,
      accessDigest: digest(access),
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshDigest: digest(randomToken()),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  client.cookie = `kramik_at=${access}`;
  return id;
}

interface Reply<T> {
  status: number;
  body: { data: T; error?: { code: string; message: string } };
}
export const data = <T>(r: { status: number; body: unknown; text: string }, status = 200): T => {
  if (r.status !== status) throw new Error(`expected ${status}, got ${r.status} ${r.text}`);
  return (r as Reply<T>).body.data;
};
export const code = (r: { body: unknown }) => (r as Reply<unknown>).body.error?.code;

/** The next quarter hour at least `minutes` from now, as offered to customers. */
export const slotIn = (minutes: number) =>
  new Date(Math.ceil((Date.now() + minutes * 60_000) / 900_000) * 900_000).toISOString();
export const holdBody = (shop: Shop, o: object = {}) => ({
  branchId: shop.branchId,
  serviceIds: [shop.services.cut],
  mode: 'LIVE_QUEUE',
  ...o,
});
export const fixedBody = (shop: Shop, startAt: string, o: object = {}) =>
  holdBody(shop, { mode: 'FIXED', startAt, ...o });
export async function book(c: Client, body: object, extra: object = {}): Promise<BookingView> {
  const hold = data<HoldView>(await c.post('/booking-holds', body), 201);
  return data<BookingView>(await c.keyed('/bookings', { holdId: hold.id, ...extra }), 201);
}
export const board = async (c: Client, shop: Shop, date = '') =>
  data<BoardView>(await c.get(`/provider/branches/${shop.branchId}/queue${date && `?date=${date}`}`));
export const track = async (c: Client, id: string): Promise<TrackView> =>
  data<BookingView>(await c.get(`/bookings/${id}`)).track;
export const minutesFromNow = (at: string | null | undefined) =>
  at ? Math.round((Date.parse(at) - Date.now()) / 60_000) || 0 : null; // never -0

/** A category where things can be left for work. It sits below another one, so the public list does not change. */
export async function dropOffCategory(db: Db) {
  const c = await db.category.create({
    data: {
      slug: `test-${randomUUID()}`,
      name: 'Test workshop',
      status: 'ENABLED',
      parentId: seedId('cat:vehicles'),
    },
  });
  await db.policyVersion.create({
    data: {
      categoryId: c.id,
      version: 1,
      rules: { ...RULES, bookingModes: ['LIVE_QUEUE', 'FIXED', 'DROP_OFF'] } as object,
      effectiveAt: new Date(Date.now() - 60_000),
    },
  });
  return c.id;
}
/** Someone with a role at the shop. With `staffIndex` they are that professional. */
export async function addMember(db: Db, shop: Shop, role: string, staffIndex?: number) {
  const user = await db.user.create({ data: { phone: testPhone(), name: `Test ${role}` } });
  const m = await db.membership.create({
    data: {
      userId: user.id,
      roleId: seedId(`role:${role}`),
      businessId: shop.businessId,
      branchId: shop.branchId,
    },
  });
  if (staffIndex !== undefined)
    await db.staff.update({ where: { id: shop.staff[staffIndex]!.id }, data: { membershipId: m.id } });
  return user.id;
}
export const act = (staff: Client, id: string, action: string, body: object = {}) =>
  staff.post(`/provider/bookings/${id}/${action}`, body);
/** Calls someone and marks them as arrived, so that their service can start. */
export async function bringIn(staff: Client, id: string) {
  data(await act(staff, id, 'call'));
  data(await act(staff, id, 'check-in'));
}
export const pinOf = async (c: Client, id: string) => data<PinView>(await c.get(`/bookings/${id}/pin`)).pin!;
