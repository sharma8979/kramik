import { Body, Controller, Get, HttpCode, Inject, Post, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  audit,
  erase,
  exportOf,
  FRESH_SIGN_IN_MS,
  rateLimit,
  timeSavedOf,
  withTx,
  type Db,
  type Redis,
} from '@kramik/server';
import { eraseInput, timeSaved, type TimeSaved } from '@kramik/shared';
import { z } from 'zod';
import { Contract, CurrentUser, TraceId, Zod, type Principal } from '../../common/http';
import { DB, REDIS } from '../../common/tokens';

/** What a person may do with their own data. */
@ApiTags('me')
@Controller('me')
export class PrivacyController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  /** Handing out or deleting everything needs more than a phone someone left unlocked. */
  private async fresh(p: Principal) {
    const s = await this.db.authSession.findUniqueOrThrow({ where: { id: p.sessionId } });
    if (s.createdAt.getTime() < Date.now() - FRESH_SIGN_IN_MS)
      throw new AppError(
        'SIGN_IN_AGAIN',
        'For your safety, sign out and sign in again, then do this within 15 minutes',
      );
  }
  @Post('export')
  @HttpCode(200)
  async export(@CurrentUser() p: Principal, @TraceId() traceId: string) {
    await rateLimit(this.redis, `export:${p.userId}`, 5, 3600);
    await this.fresh(p);
    const data = await exportOf(this.db, p.userId);
    await withTx(this.db, async (tx) => {
      await tx.privacyRequest.create({ data: { userId: p.userId, type: 'EXPORT' } });
      await audit(tx, {
        actorId: p.userId,
        action: 'account.exported',
        targetType: 'user',
        targetId: p.userId,
        traceId,
      });
    });
    return new StreamableFile(Buffer.from(JSON.stringify(data, null, 2), 'utf8'), {
      type: 'application/json; charset=utf-8',
      disposition: 'attachment; filename="kramik-my-data.json"',
    });
  }
  @Post('erase')
  @HttpCode(200)
  @Contract({ body: eraseInput })
  async erase(
    @CurrentUser() p: Principal,
    @TraceId() traceId: string,
    @Body(new Zod(eraseInput)) _: z.output<typeof eraseInput>,
  ) {
    await this.fresh(p);
    await erase(this.db, p.userId, traceId);
  }
  @Get('time-saved')
  @Contract({ response: timeSaved })
  async saved(@CurrentUser() p: Principal): Promise<TimeSaved> {
    const rows = await timeSavedOf(this.db, p.userId);
    const [first] = rows;
    return {
      month: first?.month ?? new Date().toISOString().slice(0, 7),
      visits: first?.visits ?? 0,
      minutes: first?.minutes ?? 0,
      months: rows.map((r) => r.month),
    };
  }
}
