import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AppError, type Db } from '@kramik/server';
import type { Redis } from '@kramik/server';
import { DB, REDIS } from '../../common/tokens';
import { Contract, Public } from '../../common/http';

/** Public probes reveal only up/down; dependency detail belongs to the permission-gated admin health view. */
@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  @Get('live')
  @Contract({ auth: false })
  live() {
    return { status: 'ok' };
  }
  @Get('ready')
  @Contract({ auth: false })
  async ready() {
    try {
      await Promise.all([this.db.$queryRaw`SELECT 1`, this.redis.ping()]);
    } catch {
      throw new AppError('UNAVAILABLE', 'Not ready');
    }
    return { status: 'ok' };
  }
}
