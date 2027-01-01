import { Inject, Injectable } from '@nestjs/common';
import { transition, type BookingAction } from '@kramik/domain';
import {
  AppError,
  boardConfidence,
  bookingQuote,
  closedReason,
  dropOffDays,
  etaOf,
  etaOfPlan,
  feeNow,
  JOB_INCLUDE,
  jobFacts,
  loadBoard,
  notFound,
  openSlots,
  payOnlineNow,
  planBoard,
  probeOf,
  quote,
  resourceOfStaff,
  sameDayOnly,
  type BranchState,
  type Config,
  type Db,
  type HeldQuote,
  type Prisma,
} from '@kramik/server';
import type {
  AvailabilityView,
  BookingListItem,
  BookingView,
  HoldView,
  Page,
  PolicyRules,
  SharedView,
  ShopView,
  TrackView,
} from '@kramik/shared';
import { CONFIG, DB } from '../../common/tokens';
import type { Party } from '../../common/http';
import { mine, ownerOf } from './party';

type Shop = ShopView &
  Pick<BranchState, 'heartbeat' | 'availability' | 'now' | 'today'> & { version: number };
const INCLUDE = {
  attendee: true,
  preferredStaff: true,
  policyVersion: true,
  queueEntry: true,
  bookingItems: { include: { serviceVersion: { include: { service: true } } } },
  serviceEvents: { orderBy: { recordedAt: 'asc' } },
  waitlistEntries: {
    where: { status: { in: ['WAITING', 'OFFERED'] } },
    include: { slotOffers: { where: { status: 'OFFERED' } } },
  },
  bookingShares: true,
  jobStatusEvents: JOB_INCLUDE.jobStatusEvents,
  quotes: JOB_INCLUDE.quotes,
} satisfies Prisma.BookingInclude;
/** Kept for the shop's and the platform's records, not shown to the customer. */
const PRIVATE_EVENTS = ['PIN_FAILED', 'PIN_ISSUED', 'PRIORITY_CHANGED', 'JOB_UPDATED'];
type Loaded = Prisma.BookingGetPayload<{ include: typeof INCLUDE }>;
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

@Injectable()
export class BookingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}
  private get stale() {
    return this.config.QUEUE_STALE_AFTER_SECONDS;
  }

  async shop(branchId: string): Promise<Shop> {
    const [s] = await this.db.$queryRaw<Shop[]>`
      SELECT b.id "businessId", b.name "businessName", b.is_demo "isDemo", br.id "branchId", br.name "branchName",
        br.address_line "addressLine", br.locality, br.city, ST_Y(br.location::geometry) lat, ST_X(br.location::geometry) lng,
        br.contact_phone phone, br.timezone, br.last_queue_heartbeat heartbeat, br.availability::text availability,
        br.queue_version version, clock_timestamp() now, business_day(clock_timestamp(), br.timezone, br.day_ends_min)::text today
      FROM branches br JOIN businesses b ON b.id = br.business_id WHERE br.id = ${branchId}::uuid`;
    if (!s) throw notFound('Branch');
    return s;
  }
  private shopView = ({
    heartbeat: _h,
    availability: _a,
    now: _n,
    today: _t,
    version: _v,
    ...view
  }: Shop): ShopView => view;

  async availability(
    branchId: string,
    q: { serviceIds: string[]; staffId?: string; date?: string },
  ): Promise<AvailabilityView> {
    const today = await loadBoard(this.db, branchId);
    if (!today.branch.listed) throw notFound('Branch');
    const wanted = await quote(this.db, branchId, q.serviceIds, q.staffId ?? null);
    const date = q.date ?? today.branch.today;
    if (date < today.branch.today || date > today.branch.lastDate)
      throw new AppError('VALIDATION_FAILED', 'Choose a date in the next 30 days', {
        fieldErrors: { date: ['Choose a date in the next 30 days'] },
      });
    const probe = probeOf(wanted, resourceOfStaff(today, wanted.staffId));
    const plan = planBoard(today, { probes: [probe] }).get('probe');
    const liveClosed =
      closedReason(today, 'LIVE_QUEUE', this.stale) ?? (plan && !plan.feasible ? plan.reason : null);
    const day = date === today.branch.today ? today : await loadBoard(this.db, branchId, { at: date });
    const fixedClosed = closedReason(day, 'FIXED', this.stale);
    const slots = fixedClosed ? [] : openSlots(day, probe);
    const { graceMinutes, cancellation, holdSeconds } = today.branch.rules;
    const dropClosed = closedReason(today, 'DROP_OFF', this.stale);
    return {
      branchId,
      today: today.branch.today,
      date,
      lastDate: today.branch.lastDate,
      timezone: today.branch.timezone,
      quote: wanted,
      policy: { graceMinutes, cancellation, holdSeconds },
      live: {
        closed: liveClosed,
        eta: liveClosed ? null : etaOfPlan(plan, today.branch, this.stale),
      },
      fixed: {
        closed: fixedClosed,
        slots: slots.map((s) => ({
          startAt: new Date(s.start).toISOString(),
          endAt: new Date(s.end).toISOString(),
        })),
      },
      dropOff: today.branch.modes.includes('DROP_OFF')
        ? {
            closed: dropClosed,
            days: dropClosed
              ? []
              : (await dropOffDays(this.db, today.branch)).map((d) => ({
                  date: d.date,
                  from: d.from.toISOString(),
                  to: d.to.toISOString(),
                  left: d.left,
                })),
          }
        : null,
    };
  }

  async hold(p: Party, id: string): Promise<HoldView> {
    const h = await this.db.bookingHold.findFirst({
      where: { id, ...ownerOf(p), slotOffers: { none: {} } },
      include: { policyVersion: true },
    });
    if (!h) throw notFound('Hold');
    const shop = await this.shop(h.branchId);
    if (h.status !== 'ACTIVE' || h.expiresAt <= shop.now)
      throw new AppError('EXPIRED', 'Your reserved time has ended. Please choose again.');
    const { source: _s, rebookOfId: _r, ...held } = h.quote as unknown as HeldQuote;
    const rules = h.policyVersion.rules as unknown as PolicyRules;
    let eta: HoldView['eta'] = null;
    if (h.mode === 'LIVE_QUEUE') {
      const board = await loadBoard(this.db, h.branchId);
      const probe = probeOf(held, resourceOfStaff(board, held.staffId));
      eta = etaOfPlan(planBoard(board, { probes: [probe] }).get('probe'), board.branch, this.stale);
    }
    return {
      id: h.id,
      mode: h.mode as HoldView['mode'],
      startAt: iso(h.startAt),
      endAt: iso(h.endAt),
      expiresAt: h.expiresAt.toISOString(),
      now: shop.now.toISOString(),
      quote: held,
      policy: { graceMinutes: rules.graceMinutes, cancellation: rules.cancellation },
      payment: await payOnlineNow(this.db, h),
      shop: this.shopView(shop),
      eta,
    };
  }

  /** What is happening now, without anything personal. Also used for shared links. */
  private async track(b: Loaded, s: Shop): Promise<TrackView> {
    const e = b.queueEntry!;
    const waiting = b.status === 'SCHEDULED' || b.status === 'WAITING';
    const isToday = e.queueDate.toISOString().slice(0, 10) === s.today;
    const confidence = boardConfidence(s, this.stale);
    return {
      token: e.tokenNumber,
      status: b.status,
      mode: b.mode as TrackView['mode'],
      scheduledStart: b.mode === 'LIVE_QUEUE' ? null : iso(b.scheduledStart),
      eta:
        waiting && isToday && e.estimatedStart && e.estimatedStartLow && e.estimatedStartHigh && e.position
          ? etaOf(
              {
                start: e.estimatedStart.getTime(),
                low: e.estimatedStartLow.getTime(),
                high: e.estimatedStartHigh.getTime(),
                ahead: e.position - 1,
              },
              s,
              this.stale,
            )
          : null,
      serving:
        waiting && isToday && b.mode !== 'DROP_OFF' && confidence !== 'STALE'
          ? await this.servingNow(b.branchId, e.queueDate)
          : [],
      confidence,
      asOf: iso(s.heartbeat),
      availability: s.availability,
      readyAt: b.status === 'WAITING' && e.notBefore && e.notBefore > s.now ? iso(e.notBefore) : null,
      calledAt: iso(b.calledAt),
      graceDeadline: iso(b.graceDeadline),
      arrived: !!b.checkedInAt,
      startedAt: iso(b.startedAt),
      completedAt: iso(b.completedAt),
      version: s.version,
      now: s.now.toISOString(),
    };
  }

  /** Tokens only, and the newest call first. */
  private async servingNow(branchId: string, queueDate: Date): Promise<number[]> {
    const rows = await this.db.booking.findMany({
      where: {
        branchId,
        status: { in: ['CALLED', 'IN_SERVICE'] },
        mode: { not: 'DROP_OFF' },
        queueEntry: { queueDate },
      },
      orderBy: { calledAt: 'desc' },
      take: 4,
      select: { queueEntry: { select: { tokenNumber: true } } },
    });
    return rows.map((r) => r.queueEntry!.tokenNumber);
  }

  /** Checks ownership. Anyone else's booking looks exactly like one that does not exist. */
  async owned(p: Party, id: string) {
    const b = await this.db.booking.findFirst({
      where: { AND: [{ id }, mine(p)] },
      include: { policyVersion: true },
    });
    if (!b) throw notFound('Booking');
    return { ...b, rules: b.policyVersion.rules as unknown as PolicyRules };
  }
  async view(p: Party, id: string): Promise<BookingView> {
    const b = await this.db.booking.findFirst({ where: { AND: [{ id }, mine(p)] }, include: INCLUDE });
    if (!b) throw notFound('Booking');
    const s = await this.shop(b.branchId);
    const rules = b.policyVersion.rules as unknown as PolicyRules;
    const now = s.now;
    const dropOff = b.mode === 'DROP_OFF';
    const may = (a: BookingAction) =>
      (!dropOff || a === 'CANCEL') && transition(b, a, { actor: 'CUSTOMER', now }).ok;
    const today = b.queueEntry!.queueDate.toISOString().slice(0, 10) === s.today;
    const job = dropOff ? jobFacts(b) : null;
    const waiting = b.waitlistEntries[0];
    const offer = waiting?.slotOffers.find((o) => o.expiresAt > now);
    const future = b.scheduledStart !== null && b.scheduledStart > now;
    const deferrals = b.serviceEvents.filter((e) => e.type === 'DEFERRED').length;
    return {
      id: b.id,
      reference: b.reference,
      source: b.source,
      shop: this.shopView(s),
      quote: bookingQuote(b),
      attendee: b.attendee && { name: b.attendee.name, relationship: b.attendee.relationship },
      scheduledEnd: iso(b.scheduledEnd),
      track: await this.track(b, s),
      payment: { method: b.paymentMethod, state: b.paymentState },
      policy: { graceMinutes: rules.graceMinutes, cancellation: rules.cancellation },
      actions: {
        cancel: may('CANCEL'),
        cancelFeeMinor: may('CANCEL') ? feeNow(b, rules, now.getTime()) : 0,
        reschedule: may('RESCHEDULE') && !b.checkedInAt,
        rescheduleSameDayOnly: may('RESCHEDULE') && sameDayOnly(b, rules, now.getTime(), 'CUSTOMER'),
        defer: may('DEFER') && !b.checkedInAt && deferrals < 3,
        waitlist: b.mode === 'FIXED' && b.status === 'SCHEDULED' && future && !b.checkedInAt,
        checkIn: may('CHECK_IN') && !b.checkedInAt && today,
        pin: job
          ? b.status === 'IN_SERVICE' && job.stage === 'READY'
          : rules.pin.required && b.status === 'CALLED' && !!b.checkedInAt,
      },
      service: {
        pinRequired: dropOff || rules.pin.required,
        startException: b.startException,
        outcome: b.outcome,
        finalAmountMinor: b.finalAmountMinor,
      },
      job: job && {
        stage: job.stage,
        estimatedPickup: iso(job.estimatedPickup),
        agreedMinor: job.agreedMinor,
        quote: job.pending && {
          id: job.pending.id,
          version: job.pending.version,
          amountMinor: job.pending.amountMinor,
          description: job.pending.description,
        },
        timeline: job.events.map((e) => ({
          stage: e.stage,
          at: e.createdAt.toISOString(),
          note: e.note,
          estimatedPickup: iso(e.estimatedPickup),
        })),
      },
      cancelReason: b.cancelReason,
      cancelFeeMinor: b.cancelFeeMinor,
      waiting: waiting ? { id: waiting.id } : null,
      offer: offer
        ? {
            id: offer.id,
            startAt: offer.proposedStart.toISOString(),
            endAt: offer.proposedEnd.toISOString(),
            expiresAt: offer.expiresAt.toISOString(),
          }
        : null,
      shared: b.bookingShares.some((x) => !x.revokedAt && !x.claimable && x.expiresAt > now),
      events: b.serviceEvents.flatMap((e) => {
        if (PRIVATE_EVENTS.includes(e.type)) return [];
        const m = e.metadata as { by?: 'CUSTOMER' | 'STAFF' | 'SYSTEM'; from?: string; to?: string };
        const moved = e.type === 'RESCHEDULED';
        return [
          {
            type: e.type,
            at: e.recordedAt.toISOString(),
            by: m.by ?? 'SYSTEM',
            from: (moved && m.from) || null,
            to: (moved && m.to) || null,
          },
        ];
      }),
      createdAt: b.createdAt.toISOString(),
    };
  }

  async list(
    p: Party,
    q: { scope: 'active' | 'past'; cursor?: string; limit: number },
  ): Promise<Page<BookingListItem>> {
    const rows = await this.db.booking.findMany({
      where: {
        AND: [
          mine(p),
          {
            status: {
              [q.scope === 'active' ? 'in' : 'notIn']: ['SCHEDULED', 'WAITING', 'CALLED', 'IN_SERVICE'],
            },
          },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: {
        attendee: true,
        queueEntry: true,
        branch: { include: { business: true } },
        bookingItems: { include: { serviceVersion: { include: { service: true } } } },
      },
    });
    const items = rows.slice(0, q.limit);
    return {
      nextCursor: rows.length > q.limit ? items.at(-1)!.id : null,
      items: items.map((b) => ({
        id: b.id,
        branchId: b.branchId,
        /** Can still check in today. */
        canCheckIn:
          b.mode !== 'DROP_OFF' && !b.checkedInAt && ['SCHEDULED', 'WAITING', 'CALLED'].includes(b.status),
        reference: b.reference,
        token: b.queueEntry!.tokenNumber,
        status: b.status,
        mode: b.mode as BookingListItem['mode'],
        businessName: b.branch.business.name,
        isDemo: b.branch.business.isDemo,
        locality: b.branch.locality,
        timezone: b.branch.timezone,
        services: b.bookingItems.map(({ serviceVersion: { service } }) => ({
          name: service.name,
          nameHi: service.nameHi,
        })),
        attendeeName: b.attendee?.name ?? null,
        scheduledStart: iso(b.scheduledStart),
        createdAt: b.createdAt.toISOString(),
      })),
    };
  }

  async branchOf(id: string) {
    return (await this.db.booking.findUniqueOrThrow({ where: { id }, select: { branchId: true } })).branchId;
  }

  async share(tokenDigest: string) {
    const s = await this.db.bookingShare.findUnique({ where: { tokenDigest } });
    if (!s) throw notFound('Link');
    if (s.revokedAt || s.expiresAt <= new Date()) throw new AppError('EXPIRED', 'This link has ended');
    return s;
  }
  async shared(tokenDigest: string): Promise<SharedView & { bookingId: string }> {
    const s = await this.share(tokenDigest);
    const b = await this.db.booking.findUniqueOrThrow({ where: { id: s.bookingId }, include: INCLUDE });
    const shop = await this.shop(b.branchId);
    return {
      bookingId: b.id,
      businessName: shop.businessName,
      isDemo: shop.isDemo,
      locality: shop.locality,
      timezone: shop.timezone,
      track: await this.track(b, shop),
      claimable: s.claimable && !b.customerId && !b.guestSessionId,
    };
  }
}
