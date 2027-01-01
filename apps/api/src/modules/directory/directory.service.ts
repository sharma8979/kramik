import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  flagOn,
  notFound,
  Prisma,
  publicWait,
  reliabilityOf,
  type Config,
  type Db,
} from '@kramik/server';
import type {
  BusinessDetail,
  DirectoryQuery,
  ListingView,
  LocalityView,
  Page,
  PolicyRules,
  WeeklyHours,
} from '@kramik/shared';
import { DAY_PARTS, DAYS, payRulesOf, SOON_MINUTES, TRAVEL } from '@kramik/shared';
import { CONFIG, DB } from '../../common/tokens';
import { serviceViews } from '../provider/service-view';

const { sql, empty } = Prisma;
/** How far ahead "the first free appointment" looks. */
const EARLIEST_DAYS = 7;
/** Only reviewed businesses, with an active branch, in a category that is not switched off, are ever public. */
const LISTED = sql`b.verification_status = 'VERIFIED' AND br.active AND c.status <> 'DISABLED'`;

interface Row {
  id: string;
  name: string;
  is_demo: boolean;
  c_slug: string;
  c_name: string;
  c_name_hi: string | null;
  c_icon: string | null;
  c_status: string;
  branch_id: string;
  locality: string;
  city: string;
  distance_m: number | null;
  open_now: boolean;
  today: [string, string][] | null;
  availability: ListingView['availability'];
  price_from: number | null;
  team_count: number;
  modes: ListingView['modes'];
  rating: number | null;
  review_count: number;
  photo_id: string | null;
  wait: Parameters<typeof publicWait>[0];
  earliest: Date | null;
  timezone: string;
  lat: number;
  lng: number;
  now: Date;
  /** Sort key as text: the driver rounds floats, which would break paging. */
  k: string;
}
const cursorOf = (r: Row) => Buffer.from(JSON.stringify([r.k, r.id])).toString('base64url');
function readCursor(raw: string): [string, string] {
  try {
    const [k, id] = JSON.parse(Buffer.from(raw, 'base64url').toString()) as [unknown, unknown];
    if (
      typeof k === 'string' &&
      /^-?\d+(\.\d+)?(e[+-]?\d+)?$/.test(k) &&
      typeof id === 'string' &&
      /^[0-9a-f-]{36}$/.test(id)
    )
      return [k, id];
  } catch {
    /* handled below */
  }
  throw new AppError('VALIDATION_FAILED', 'This page link is not valid', {
    fieldErrors: { cursor: ['Invalid'] },
  });
}
const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

@Injectable()
export class DirectoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * One row per business, using its nearest matching branch. Keyset pagination on (sort_key, id).
   * "best": distance in km, minus up to 2.5 for rating (3+ reviews only), plus 3 if closed now, plus 2 when the
   * search words are not in the business name. No paid placement.
   * "wait" and "fastest" put shops without a running queue last instead of assuming they are free.
   * "fastest" is the later of arriving and being served, plus the service itself.
   * "earliest" is about appointments, not the queue.
   * Ordering and filtering look at every shop in range, so they work out only what they need. Everything else about a
   * shop is added at the end, for the rows that are shown.
   */
  async search(q: DirectoryQuery, only?: Prisma.Sql): Promise<Page<ListingView>> {
    const point =
      q.lat === undefined ? null : sql`ST_SetSRID(ST_MakePoint(${q.lng}, ${q.lat}), 4326)::geography`;
    const term = q.q ? like(q.q) : null;
    const nameMiss = term ? sql`CASE WHEN name ILIKE ${term} THEN 0 ELSE 2 END` : sql`0`;
    const unknown = sql`1e9::float8`;
    // GREATEST ignores NULL, so an unknown wait has to be kept apart or it would look like no wait at all.
    const waitMinutes = sql`CASE WHEN wait IS NOT NULL
      THEN GREATEST(0, EXTRACT(EPOCH FROM (wait ->> 'start')::timestamptz - now()) / 60) END`;
    const travelMinutes = sql`COALESCE(distance_m, 0) * ${TRAVEL.detour}::float8 / ${TRAVEL.metresPerMinute}::float8`;
    // A chosen day, or part of one, counts by the shop's own clock.
    const [from, to] = q.part ? DAY_PARTS[q.part] : [0, 24];
    const hour = (h: number) =>
      sql`((${q.date ?? null}::date + make_interval(hours => ${h}::int)) AT TIME ZONE br.timezone)`;
    const first = q.date
      ? sql`branch_earliest(br.id, ${hour(from)}, ${hour(to)})`
      : sql`branch_earliest(br.id, now(), now() + make_interval(days => ${EARLIEST_DAYS}::int))`;
    const wait = sql`branch_wait(br.id, ${this.config.QUEUE_STALE_AFTER_SECONDS}::int)`;
    const has = (...sorts: DirectoryQuery['sort'][]) => sorts.includes(q.sort);
    const needs = (yes: boolean, value: Prisma.Sql, type: Prisma.Sql) => (yes ? value : sql`NULL::${type}`);
    const key = {
      earliest: sql`COALESCE(EXTRACT(EPOCH FROM earliest), 1e11)::float8`,
      wait: sql`COALESCE(${waitMinutes}, ${unknown})`,
      fastest: sql`COALESCE(GREATEST(${travelMinutes}, ${waitMinutes}) + (wait ->> 'durationMin')::float8, ${unknown})`,
      best: sql`COALESCE(distance_m, 0) / 1000 - CASE WHEN review_count >= 3 THEN rating / 2 ELSE 0 END
        + CASE WHEN open_now THEN 0 ELSE 3 END + ${nameMiss}`,
      nearest: sql`distance_m`,
      price: sql`COALESCE(price_from, 2147483647)`,
      rating: sql`-COALESCE(rating, 0)`,
      name: sql`rank() OVER (ORDER BY lower(name), id)`,
    }[q.sort];
    const after = q.cursor ? readCursor(q.cursor) : null;
    const filters = [
      LISTED,
      only,
      point && !only && sql`ST_DWithin(br.location, ${point}, ${q.radiusKm * 1000})`,
      q.category && sql`(c.slug = ${q.category} OR pc.slug = ${q.category})`,
      q.openNow && sql`branch_open_at(br.id, now())`,
      q.accessibility && sql`${q.accessibility} = ANY (br.accessibility)`,
      q.mode && sql`${q.mode} = ANY (branch_modes(br.id))`,
      q.availableNow &&
        sql`(live.wait ->> 'start')::timestamptz <= now() + make_interval(mins => ${SOON_MINUTES}::int)`,
      q.date && sql`soon.at IS NOT NULL`,
      q.maxPriceMinor !== undefined && sql`price.low <= ${q.maxPriceMinor}`,
      q.minRating !== undefined && sql`rev.rating >= ${q.minRating}`,
      term &&
        sql`(b.name ILIKE ${term} OR c.name ILIKE ${term} OR c.name_hi ILIKE ${term} OR br.locality ILIKE ${term}
          OR EXISTS (SELECT 1 FROM services s WHERE s.branch_id = br.id AND s.status = 'ACTIVE'
            AND (s.name ILIKE ${term} OR s.name_hi ILIKE ${term}))
          OR EXISTS (SELECT 1 FROM staff st WHERE st.branch_id = br.id AND st.status = 'ACTIVE'
            AND (st.display_name ILIKE ${term} OR st.specialty ILIKE ${term})))`,
    ].filter((x): x is Prisma.Sql => !!x);
    const price = sql`(
      SELECT min(CASE v.pricing_mode WHEN 'RANGE' THEN v.min_price_minor WHEN 'FIXED' THEN v.price_minor END)
      FROM services s JOIN service_versions v ON v.service_id = s.id AND v.active
      WHERE s.branch_id = br.id AND s.status = 'ACTIVE')`;
    const reviews = sql`(
      SELECT avg(r.rating)::float8 rating, count(*)::int n FROM reviews r
      WHERE r.business_id = b.id AND r.moderation <> 'HIDDEN')`;
    const rows = await this.db.$queryRaw<Row[]>`
      WITH listing AS (
        SELECT DISTINCT ON (b.id) b.id, b.name, br.id branch_id, live.wait, soon.at earliest, price.low price_from,
          rev.rating, rev.n review_count,
          ${needs(has('best'), sql`branch_open_at(br.id, now())`, sql`boolean`)} open_now,
          ${point ? sql`ST_Distance(br.location, ${point})` : sql`NULL::float8`} distance_m
        FROM businesses b
        JOIN categories c ON c.id = b.category_id
        LEFT JOIN categories pc ON pc.id = c.parent_id
        JOIN branches br ON br.business_id = b.id
        CROSS JOIN LATERAL (SELECT ${needs(has('wait', 'fastest') || q.availableNow, wait, sql`jsonb`)} wait) live
        CROSS JOIN LATERAL (SELECT ${needs(has('earliest') || !!q.date, first, sql`timestamptz`)} at) soon
        CROSS JOIN LATERAL (SELECT ${needs(has('price') || q.maxPriceMinor !== undefined, price, sql`int`)} low) price
        CROSS JOIN LATERAL ${
          has('best', 'rating') || q.minRating !== undefined
            ? reviews
            : sql`(SELECT NULL::float8 rating, NULL::int n)`
        } rev
        WHERE ${Prisma.join(filters, ' AND ')}
        ORDER BY b.id, distance_m NULLS LAST, br.created_at
      ), keyed AS (SELECT *, (${key})::float8 sort_key FROM listing),
      shown AS MATERIALIZED (
        SELECT id, branch_id, distance_m, sort_key FROM keyed
        ${after ? sql`WHERE (sort_key, id) > (${after[0]}::text::float8, ${after[1]}::uuid)` : empty}
        ORDER BY sort_key, id LIMIT ${q.limit + 1})
      SELECT b.id, b.name, b.is_demo,
        c.slug c_slug, c.name c_name, c.name_hi c_name_hi, c.icon c_icon, c.status::text c_status,
        br.id branch_id, br.locality, br.city, br.availability::text availability, br.timezone,
        ST_Y(br.location::geometry) lat, ST_X(br.location::geometry) lng, shown.distance_m,
        branch_open_at(br.id, now()) open_now,
        br.opening_rules -> to_char(business_day(now(), br.timezone, br.day_ends_min)::timestamp, 'dy') today,
        ${price} price_from, branch_modes(br.id) modes, ${wait} wait, ${first} earliest, now() now,
        (SELECT count(*)::int FROM staff st WHERE st.branch_id = br.id AND st.status = 'ACTIVE') team_count,
        rev.rating, rev.n review_count,
        (SELECT p.id FROM business_photos p WHERE p.business_id = b.id ORDER BY p.sort_order, p.created_at LIMIT 1) photo_id,
        shown.sort_key::text k
      FROM shown
      JOIN businesses b ON b.id = shown.id
      JOIN categories c ON c.id = b.category_id
      JOIN branches br ON br.id = shown.branch_id
      CROSS JOIN LATERAL ${reviews} rev
      ORDER BY shown.sort_key, shown.id`;
    const items = rows.slice(0, q.limit);
    return {
      nextCursor: rows.length > q.limit ? cursorOf(items.at(-1)!) : null,
      items: items.map((r) => ({
        id: r.id,
        name: r.name,
        isDemo: r.is_demo,
        category: { slug: r.c_slug, name: r.c_name, nameHi: r.c_name_hi, icon: r.c_icon },
        categoryOpen: r.c_status === 'ENABLED',
        branchId: r.branch_id,
        locality: r.locality,
        city: r.city,
        distanceM: r.distance_m === null ? null : Math.round(r.distance_m),
        openNow: r.open_now,
        lat: r.lat,
        lng: r.lng,
        todayHours: r.today ?? [],
        availability: r.availability,
        priceFromMinor: r.price_from,
        teamCount: r.team_count,
        modes: r.modes ?? [],
        rating: { average: r.rating === null ? null : Math.round(r.rating * 10) / 10, count: r.review_count },
        photoId: r.photo_id,
        wait: publicWait(r.wait, r, this.config.QUEUE_STALE_AFTER_SECONDS),
        earliest: r.earliest?.toISOString() ?? null,
        timezone: r.timezone,
      })),
    };
  }

  /** The first free appointment in the coming days, by branch. */
  private async earliest(branchIds: string[]): Promise<Map<string, Date>> {
    if (!branchIds.length) return new Map();
    const rows = await this.db.$queryRaw<{ id: string; at: Date | null }[]>`
      SELECT id, branch_earliest(id, now(), now() + make_interval(days => ${EARLIEST_DAYS}::int)) at
      FROM unnest(${branchIds}::uuid[]) id`;
    return new Map(rows.flatMap((r) => (r.at ? [[r.id, r.at] as const] : [])));
  }

  /** Works without a maps provider: places come from where listed branches actually are. */
  localities(q?: string): Promise<LocalityView[]> {
    const term = q ? like(q) : null;
    return this.db.$queryRaw<LocalityView[]>`
      SELECT br.locality, br.city, min(br.pin_code) "pinCode",
        avg(ST_Y(br.location::geometry))::float8 lat, avg(ST_X(br.location::geometry))::float8 lng
      FROM branches br JOIN businesses b ON b.id = br.business_id JOIN categories c ON c.id = b.category_id
      WHERE ${LISTED}
        ${term ? sql`AND (br.locality ILIKE ${term} OR br.city ILIKE ${term} OR br.pin_code ILIKE ${term})` : empty}
      GROUP BY br.locality, br.city ORDER BY br.locality LIMIT 30`;
  }

  /** One branch, in the same shape as the business page. */
  async branch(branchId: string): Promise<BusinessDetail> {
    const found = await this.db.branch.findUnique({ where: { id: branchId }, select: { businessId: true } });
    const all = found && (await this.detail(found.businessId));
    const branches = all?.branches.filter((b) => b.id === branchId);
    if (!all || !branches?.length) throw notFound('Branch');
    return { ...all, branches };
  }
  async detail(id: string): Promise<BusinessDetail> {
    const b = await this.db.business.findFirst({
      where: { id, verificationStatus: 'VERIFIED', category: { status: { not: 'DISABLED' } } },
      include: {
        category: true,
        businessPhotos: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
        branchs: {
          where: { active: true },
          orderBy: { createdAt: 'asc' },
          include: {
            services: {
              where: { status: 'ACTIVE' },
              include: { serviceVersions: { where: { active: true } } },
              orderBy: { createdAt: 'asc' },
            },
            staff: {
              where: { status: 'ACTIVE' },
              orderBy: { createdAt: 'asc' },
              include: { resource: { include: { resourceServices: true } } },
            },
            availabilityExceptions: {
              where: {
                resourceId: null,
                endAt: { gt: new Date() },
                startAt: { lt: new Date(Date.now() + 30 * 86_400_000) },
              },
              orderBy: { startAt: 'asc' },
            },
          },
        },
      },
    });
    if (!b?.branchs.length) throw notFound('Business');
    const [extra, rating, reliability, payable, soon] = await Promise.all([
      this.db.$queryRaw<
        {
          id: string;
          lat: number;
          lng: number;
          open: boolean;
          rules: PolicyRules;
          modes: PolicyRules['bookingModes'];
          wait: Row['wait'];
          now: Date;
        }[]
      >`
        SELECT br.id, ST_Y(br.location::geometry) lat, ST_X(br.location::geometry) lng,
          branch_open_at(br.id, now()) open, pol.rules, branch_modes(br.id) modes,
          branch_wait(br.id, ${this.config.QUEUE_STALE_AFTER_SECONDS}::int) wait, now() now
        FROM branches br JOIN policy_versions pol ON pol.id = effective_policy_id(br.id)
        WHERE br.business_id = ${id}::uuid`,
      this.db.review.aggregate({
        where: { businessId: id, moderation: { not: 'HIDDEN' } },
        _avg: { rating: true },
        _count: true,
      }),
      reliabilityOf(this.db, id),
      flagOn(this.db, 'online_payments'),
      this.earliest(b.branchs.map((br) => br.id)),
    ]);
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      isDemo: b.isDemo,
      category: {
        slug: b.category.slug,
        name: b.category.name,
        nameHi: b.category.nameHi,
        icon: b.category.icon,
      },
      categoryOpen: b.category.status === 'ENABLED',
      rating: {
        average: rating._avg.rating === null ? null : Math.round(rating._avg.rating * 10) / 10,
        count: rating._count,
      },
      reliability,
      photos: b.businessPhotos.map((p) => ({ id: p.id, alt: p.alt })),
      branches: b.branchs.map((br) => {
        const x = extra.find((e) => e.id === br.id)!;
        const { graceMinutes, cancellation } = x.rules;
        return {
          id: br.id,
          name: br.name,
          addressLine: br.addressLine,
          locality: br.locality,
          city: br.city,
          pinCode: br.pinCode,
          lat: x.lat,
          lng: x.lng,
          contactPhone: br.contactPhone,
          accessibility: br.accessibility as BusinessDetail['branches'][number]['accessibility'],
          openNow: x.open,
          availability: br.availability,
          openingRules: Object.fromEntries(
            DAYS.map((d) => [d, (br.openingRules as WeeklyHours)[d] ?? []]),
          ) as WeeklyHours,
          closures: br.availabilityExceptions.map((c) => ({
            startAt: c.startAt.toISOString(),
            endAt: c.endAt.toISOString(),
          })),
          services: serviceViews(br.services),
          team: br.staff.map((s) => ({
            id: s.id,
            name: s.displayName,
            specialty: s.specialty,
            serviceIds:
              s.resource?.status === 'ACTIVE' ? s.resource.resourceServices.map((x) => x.serviceId) : [],
          })),
          policy: { bookingModes: x.modes, graceMinutes, cancellation },
          timezone: br.timezone,
          earliest: soon.get(br.id)?.toISOString() ?? null,
          payOnline: payable ? payRulesOf(x.rules).online : 'OFF',
          wait: publicWait(
            x.wait,
            { now: x.now, availability: br.availability },
            this.config.QUEUE_STALE_AFTER_SECONDS,
          ),
        };
      }),
    };
  }
}
