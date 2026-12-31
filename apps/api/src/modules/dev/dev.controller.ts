import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { devMessages, devSmsKey, notFound } from '@kramik/server';
import { indianMobile } from '@kramik/shared';
import type { Redis } from '@kramik/server';
import { z } from 'zod';
import { REDIS } from '../../common/tokens';
import { Public, Zod } from '../../common/http';

const query = z.object({ phone: indianMobile });

/** The simulated SMS inbox. app.ts registers this only for APP_ENV=development|test. */
@ApiExcludeController()
@Public()
@Controller('dev')
export class DevController {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}
  @Get('sms')
  async sms(@Query(new Zod(query)) q: z.output<typeof query>) {
    const code = await this.redis.get(devSmsKey(q.phone));
    if (!code) throw notFound('Message');
    return { code };
  }
  /** Messages that would have been sent. Nothing here ever left this computer. */
  @Get('messages')
  messages() {
    return devMessages(this.redis);
  }
}
