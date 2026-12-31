import { Controller, Get, Inject, Ip, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  arrivalCode,
  boardConfidence,
  digest,
  loadBoard,
  notFound,
  rateLimit,
  type Config,
  type Db,
  type Redis,
} from '@kramik/server';
import { displayView, type DisplayView } from '@kramik/shared';
import { CONFIG, DB, REDIS } from '../../common/tokens';
import { Contract, Public } from '../../common/http';

/** The screen in the shop. Anyone in the room can read it, so it carries token numbers and counters only. */
@ApiTags('display')
@Controller('displays')
export class DisplayController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Public()
  @Get(':token')
  @Contract({ response: displayView, auth: false })
  async view(@Param('token') token: string, @Ip() ip: string): Promise<DisplayView> {
    await rateLimit(this.redis, `display:${ip}`, 240, 60);
    const branchId = await displayBranch(this.db, token);
    const board = await loadBoard(this.db, branchId);
    const s = board.branch;
    const nameOf = new Map(board.resources.map((r) => [r.id, r.name]));
    const station = (ids: string[]) => ids.flatMap((id) => nameOf.get(id) ?? [])[0] ?? null;
    const stale = boardConfidence(s, this.config.QUEUE_STALE_AFTER_SECONDS) === 'STALE';
    const rows = board.bookings.map((b) => b.row);
    const waiting = rows
      .filter((b) => b.status === 'WAITING' || b.status === 'SCHEDULED')
      .filter((b) => b.queueEntry!.position !== null && b.queueEntry!.eligibility !== 'DEFERRED')
      .sort((a, b) => a.queueEntry!.position! - b.queueEntry!.position!);
    const code = arrivalCode(this.config, branchId, s.now);
    return {
      businessName: s.businessName,
      branchName: s.name,
      isDemo: s.isDemo,
      timezone: s.timezone,
      availability: s.availability,
      now: s.now.toISOString(),
      asOf: s.heartbeat?.toISOString() ?? null,
      stale,
      version: s.queueVersion,
      serving: rows
        .filter((b) => b.status === 'CALLED' || b.status === 'IN_SERVICE')
        .sort((a, b) => b.calledAt!.getTime() - a.calledAt!.getTime())
        .map((b) => ({
          token: b.queueEntry!.tokenNumber,
          station: station(b.resourceReservations.map((r) => r.resourceId)) ?? s.name,
          state: b.status as 'CALLED' | 'IN_SERVICE',
        })),
      // An old order would only mislead the people reading it.
      next: stale
        ? []
        : waiting.slice(0, 3).map((b) => ({
            token: b.queueEntry!.tokenNumber,
            station: b.queueEntry!.assignedResourceId ? station([b.queueEntry!.assignedResourceId]) : null,
          })),
      upcoming: stale ? [] : waiting.slice(3, 15).map((b) => b.queueEntry!.tokenNumber),
      checkIn: { path: code.path, expiresAt: code.expiresAt.toISOString(), now: s.now.toISOString() },
    };
  }
}
export async function displayBranch(db: Db, token: string): Promise<string> {
  const b = /^[\w-]{40,60}$/.test(token)
    ? await db.branch.findUnique({ where: { displayTokenDigest: digest(token) } })
    : null;
  if (!b?.displayEnabled) throw notFound('Display');
  return b.id;
}
