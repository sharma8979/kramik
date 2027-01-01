import { Controller, Get, Headers, Inject, Res } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { AppError, safeEqual, type Config, type Db, type Redis } from '@kramik/server';
import type { Response } from 'express';
import { registry, scrape } from '../../common/metrics';
import { CONFIG, DB, REDIS } from '../../common/tokens';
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

/** For a monitoring system inside the private network. Closed unless METRICS_TOKEN is set. */
@ApiExcludeController()
@Public()
@Controller('metrics')
export class MetricsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}
  @Get()
  async metrics(@Headers('authorization') sent: string | undefined, @Res() res: Response) {
    const token = this.config.METRICS_TOKEN;
    if (!token || !safeEqual(sent ?? '', `Bearer ${token}`))
      throw new AppError('NOT_FOUND', 'Resource not found');
    const text = await scrape(this.db, this.config.QUEUE_STALE_AFTER_SECONDS);
    res.type(registry.contentType).send(text);
  }
}
