import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  boardConfidence,
  callable,
  loadBoard,
  notFound,
  planBoard,
  type Board,
  type BoardBooking,
  type Config,
  type Db,
  type Reach,
  type Rights,
} from '@kramik/server';
import type { ActivityView, BoardView, CalendarView, NoticeType, PolicyRules } from '@kramik/shared';
import { AccessService } from '../../common/access.service';
import { CONFIG, DB } from '../../common/tokens';

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const at = (ms: number) => new Date(ms).toISOString();

/** Enough to greet someone, not enough to identify them: "Asha K.", or the end of a phone number. */
export function customerLabel(b: {
  walkInLabel: string | null;
  attendee: { name: string } | null;
  customer: { name: string | null; phone: string | null } | null;
  guestSession: { verifiedPhone: string } | null;
}): string {
  const name = b.attendee?.name ?? b.customer?.name ?? b.walkInLabel;
  if (name) {
    const [first, ...rest] = name.trim().split(/\s+/);
    return rest.length ? `${first} ${rest.at(-1)![0]!.toUpperCase()}.` : first!;
  }
  const phone = b.customer?.phone ?? b.guestSession?.verifiedPhone;
  return phone ? `•••• ${phone.slice(-4)}` : '';
}

@Injectable()
export class QueueService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    private readonly access: AccessService,
  ) {}

  /** Someone with only "queue.view_assigned" sees their own customers and nobody else's. */
  private async scope(userId: string, branchId: string) {
    const { permissions } = await this.access.requireBranch(
      userId,
      branchId,
      'queue.view',
      'queue.view_assigned',
    );
    const own = permissions.has('queue.view')
      ? null
      : await this.db.resource.findMany({
          where: { branchId, staff: { membership: { userId, status: 'ACTIVE' } } },
          select: { id: true, staffId: true },
        });
    return { canOperate: permissions.has('queue.operate'), own, permissions };
  }
  private reserved = (b: BoardBooking) => b.row.resourceReservations.map((r) => r.resourceId);

  /** Worked out fresh on every read, so "call now" is never based on an old forecast. */
  async board(userId: string, branchId: string, date?: string): Promise<BoardView> {
    const { canOperate, own, permissions } = await this.scope(userId, branchId);
    const verify = permissions.has('service.verify');
    const rulesOf = (b: BoardBooking) => b.row.policyVersion.rules as unknown as PolicyRules;
    const board = await loadBoard(this.db, branchId, { at: date });
    const plan = planBoard(board);
    const ready = callable(board, plan);
    const [finished, services] = await Promise.all([
      this.db.booking.groupBy({
        by: ['status'],
        where: {
          branchId,
          status: { in: ['COMPLETED', 'CANCELLED', 'NO_SHOW'] },
          queueEntry: { queueDate: new Date(board.branch.date) },
        },
        _count: true,
      }),
      this.db.service.findMany({
        where: { branchId, status: 'ACTIVE' },
        include: { serviceVersions: { where: { active: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const count = (s: string) => finished.find((f) => f.status === s)?._count ?? 0;
    const nameOf = new Map(board.resources.map((r) => [r.id, r.name]));
    const rows = board.bookings
      .map((x) => {
        const a = plan.get(x.row.id);
        const ok = a?.feasible ? a : null;
        return {
          ...x,
          ok,
          blocked: a && !a.feasible ? a.reason : null,
          ids: ok?.resourceIds ?? this.reserved(x),
          running: board.resources.flatMap((r) => r.busy).find((b) => b.bookingId === x.row.id),
        };
      })
      .filter(
        (x) =>
          !own ||
          own.some((r) => x.ids.includes(r.id) || (r.staffId && r.staffId === x.row.preferredStaffId)),
      )
      .sort((a, b) => this.order(a) - this.order(b) || a.request.orderKey - b.request.orderKey);
    const s = board.branch;
    const serving = (resourceId: string) =>
      board.bookings.find(
        (x) =>
          (x.row.status === 'CALLED' || x.row.status === 'IN_SERVICE') &&
          this.reserved(x).includes(resourceId),
      );
    return {
      branch: {
        id: s.id,
        name: s.name,
        businessName: s.businessName,
        isDemo: s.isDemo,
        timezone: s.timezone,
        availability: s.availability,
        admissionsPaused: s.admissionsPaused,
        modes: s.modes,
        bookable: s.listed ? (s.categoryStatus === 'ENABLED' ? null : 'CATEGORY_CLOSED') : 'NOT_LISTED',
      },
      canOperate,
      canExcept: permissions.has('service.start_exception'),
      canPrioritise: permissions.has('clinical.override'),
      date: s.date,
      today: s.today,
      now: s.now.toISOString(),
      version: s.queueVersion,
      entries: rows.map(({ row, request, ok, blocked, ids, running }) => ({
        bookingId: row.id,
        reference: row.reference,
        token: row.queueEntry!.tokenNumber,
        status: row.status,
        mode: row.mode as 'FIXED' | 'LIVE_QUEUE',
        source: row.source,
        customer: customerLabel(row),
        services: row.bookingItems.map((i) => i.serviceVersion.service.name),
        durationMin: request.durationMs / 60_000,
        scheduledStart: iso(row.scheduledStart),
        start: ok ? at(ok.start) : null,
        low: ok ? at(ok.startLow) : null,
        high: ok ? at(ok.startHigh) : null,
        end: running || ok ? at((running ?? ok)!.end) : null,
        blocked,
        resources: ids.flatMap((id) => nameOf.get(id) ?? []),
        preferredStaffId: row.preferredStaffId,
        callable: canOperate && ready.has(row.id),
        readyAt: row.status === 'WAITING' ? iso(row.queueEntry!.notBefore) : null,
        arrivedAt: iso(row.checkedInAt),
        calledAt: iso(row.calledAt),
        callSeenAt: iso(row.callSeenAt),
        graceDeadline: iso(row.graceDeadline),
        startedAt: iso(row.startedAt),
        canServe:
          verify && (canOperate || !!own?.some((r) => this.reserved({ row, request }).includes(r.id))),
        pinRequired: rulesOf({ row, request }).pin.required,
        noPhone: !row.customerId && !row.guestSessionId,
        priority: canOperate && row.queueEntry!.priority,
        totalMinor: row.totalAmountMinor,
        priceOpen: row.bookingItems.some((i) => i.serviceVersion.pricingMode !== 'FIXED'),
        maxTotalMinor: row.bookingItems.some((i) => i.serviceVersion.pricingMode === 'QUOTE')
          ? null
          : row.bookingItems.reduce(
              (n, i) => n + (i.serviceVersion.maxPriceMinor ?? i.acceptedPriceMinor),
              0,
            ),
      })),
      finished: { completed: count('COMPLETED'), cancelled: count('CANCELLED'), noShow: count('NO_SHOW') },
      resources: board.resources.map((r) => {
        const current = serving(r.id);
        const busy = r.busy.find((x) => x.bookingId === current?.row.id);
        const visible = !own || own.some((o) => o.id === r.id);
        return {
          id: r.id,
          staffId: r.staffId,
          name: r.name,
          type: r.type,
          status: r.status,
          working: r.windows.some((w) => w.start <= board.now && w.end > board.now),
          currentToken: visible ? (current?.row.queueEntry!.tokenNumber ?? null) : null,
          busyUntil: current && busy ? at(busy.end) : null,
        };
      }),
      services: services.flatMap((x) =>
        x.serviceVersions.map((v) => ({
          id: x.id,
          name: x.name,
          nameHi: x.nameHi,
          durationMin: v.durationMin,
        })),
      ),
    };
  }
  /** Being served or called first, then by expected start. Bookings without a workable time come last. */
  private order = (x: BoardBooking & { ok: { start: number } | null }) =>
    x.row.status === 'IN_SERVICE' ? 0 : x.row.status === 'CALLED' ? 1 : (x.ok?.start ?? Infinity);

  async calendar(
    userId: string,
    branchId: string,
    from: string | undefined,
    days: number,
  ): Promise<CalendarView> {
    const { own } = await this.scope(userId, branchId);
    const first = await loadBoard(this.db, branchId, { at: from });
    const start = Date.parse(`${first.branch.date}T00:00:00Z`);
    const boards: Board[] = [first];
    for (let i = 1; i < days; i++)
      boards.push(
        await loadBoard(this.db, branchId, {
          at: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
        }),
      );
    const show = (id: string) => !own || own.some((r) => r.id === id);
    return {
      now: first.branch.now.toISOString(),
      branchId,
      timezone: first.branch.timezone,
      today: first.branch.today,
      dayEndsMin: first.branch.dayEndsMin,
      from: first.branch.date,
      days,
      resources: first.resources
        .filter((r) => show(r.id))
        .map((r) => ({ id: r.id, name: r.name, type: r.type, status: r.status })),
      working: boards.flatMap((b) =>
        b.resources
          .filter((r) => show(r.id))
          .flatMap((r) =>
            r.windows.map((w) => ({ resourceId: r.id, startAt: at(w.start), endAt: at(w.end) })),
          ),
      ),
      // In time order, also for people who hear the calendar instead of seeing it.
      items: boards
        .flatMap((b) => {
          const bookings = new Map(b.bookings.map((x) => [x.row.id, x]));
          return b.resources
            .filter((r) => show(r.id))
            .flatMap((r) => [
              ...r.promised.flatMap((p) => {
                const x = p.bookingId ? bookings.get(p.bookingId) : undefined;
                if (!p.held && !x) return [];
                return {
                  resourceId: r.id,
                  kind: p.held ? ('HOLD' as const) : ('BOOKING' as const),
                  startAt: at(p.start),
                  endAt: at(p.end),
                  bookingId: x?.row.id ?? null,
                  token: x?.row.queueEntry!.tokenNumber ?? null,
                  customer: x ? customerLabel(x.row) : null,
                  status: x?.row.status ?? null,
                };
              }),
              ...r.timeOff.map((t) => ({
                resourceId: r.id,
                kind: 'TIME_OFF' as const,
                startAt: at(t.start),
                endAt: at(t.end),
                bookingId: null,
                token: null,
                customer: null,
                status: null,
              })),
            ]);
        })
        .sort((x, y) => Date.parse(x.startAt) - Date.parse(y.startAt)),
    };
  }

  /** The branch a booking belongs to, if this person may run its queue. */
  async operable(userId: string, bookingId: string) {
    const b = await this.db.booking.findUnique({
      where: { id: bookingId },
      include: { policyVersion: true, queueEntry: true },
    });
    if (!b) throw notFound('Booking');
    await this.access.requireBranch(userId, b.branchId, 'queue.operate').catch((e: unknown) => {
      throw e instanceof AppError && e.code === 'NOT_FOUND' ? notFound('Booking') : e;
    });
    return b;
  }
  /**
   * Who may start or finish this booking: people who run the queue, or the professional it was called to. Whether it
   * really is theirs is checked again under the lock.
   */
  async servable(userId: string, bookingId: string): Promise<{ reach: Reach; rights: Rights }> {
    const b = await this.db.booking.findUnique({ where: { id: bookingId } });
    if (!b) throw notFound('Booking');
    const { permissions } = await this.access
      .requireBranch(userId, b.branchId, 'service.verify')
      .catch((e: unknown) => {
        throw e instanceof AppError && e.code === 'NOT_FOUND' ? notFound('Booking') : e;
      });
    const own = await this.db.resource.findMany({
      where: { branchId: b.branchId, staff: { membership: { userId, status: 'ACTIVE' } } },
      select: { id: true },
    });
    return {
      reach: permissions.has('queue.operate') ? { all: true } : { resourceIds: own.map((r) => r.id) },
      rights: {
        except: permissions.has('service.start_exception'),
        clinical: permissions.has('clinical.override'),
      },
    };
  }

  /** What has just happened, and which customers no message could reach. */
  async activity(userId: string, branchId: string): Promise<ActivityView> {
    await this.access.requireBranch(userId, branchId, 'queue.view');
    const [events, dead] = await Promise.all([
      this.db.serviceEvent.findMany({
        where: { booking: { branchId }, type: { notIn: ['PIN_ISSUED'] } },
        orderBy: { recordedAt: 'desc' },
        take: 20,
        include: {
          booking: {
            include: {
              queueEntry: { select: { tokenNumber: true } },
              attendee: true,
              customer: true,
              guestSession: true,
            },
          },
        },
      }),
      this.db.notification.findMany({
        where: {
          status: 'DEAD',
          createdAt: { gt: new Date(Date.now() - 12 * 3600_000) },
          eventType: { in: ['YOUR_TURN', 'CANCELLED', 'RESCHEDULED', 'JOB_READY'] },
          booking: { branchId, checkedInAt: null },
        },
        include: { booking: { include: { queueEntry: { select: { tokenNumber: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);
    return {
      items: events.map((e) => ({
        id: e.id,
        at: e.recordedAt.toISOString(),
        type: e.type,
        by: (e.metadata as { by?: 'CUSTOMER' | 'STAFF' | 'SYSTEM' }).by ?? 'SYSTEM',
        token: e.booking.queueEntry?.tokenNumber ?? null,
        customer: customerLabel(e.booking),
      })),
      unreached: dead.map((n) => ({
        bookingId: n.bookingId!,
        token: n.booking!.queueEntry!.tokenNumber,
        type: n.eventType as NoticeType,
      })),
    };
  }

  /** True when the queue had gone stale, so customers must be told that estimates are back. */
  async wasStale(branchId: string) {
    const b = await this.db.branch.findUniqueOrThrow({ where: { id: branchId } });
    return (
      boardConfidence(
        { now: new Date(), heartbeat: b.lastQueueHeartbeat, availability: b.availability },
        this.config.QUEUE_STALE_AFTER_SECONDS,
      ) === 'STALE'
    );
  }
}
