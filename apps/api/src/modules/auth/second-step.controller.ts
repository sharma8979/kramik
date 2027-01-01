import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { secondStepInput, secondStepSetup, secondStepView } from '@kramik/shared';
import type { z } from 'zod';
import { Contract, CurrentUser, TraceId, Zod, type Principal } from '../../common/http';
import { SecondStepService } from './second-step.service';

/** A code from an authenticator app, asked from people who run Kramik. A stolen phone number alone opens nothing. */
@ApiTags('auth')
@Controller('auth/second-step')
export class SecondStepController {
  constructor(private readonly steps: SecondStepService) {}

  @Get()
  @Contract({ response: secondStepView })
  state(@CurrentUser() p: Principal) {
    return this.steps.state(p);
  }
  /** A new key for the app. It counts only after a first code from it. */
  @Post('setup')
  @HttpCode(200)
  @Contract({ response: secondStepSetup })
  setup(@CurrentUser() p: Principal) {
    return this.steps.setup(p);
  }
  @Post('check')
  @HttpCode(200)
  @Contract({ body: secondStepInput, response: secondStepView })
  async check(
    @CurrentUser() p: Principal,
    @Body(new Zod(secondStepInput)) body: z.output<typeof secondStepInput>,
    @TraceId() traceId: string,
  ) {
    await this.steps.check(p, body.code, traceId);
    return this.steps.state(p);
  }
}
