import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Config } from '@kramik/server';
import { CONFIG } from '../../common/tokens';
import { GUEST_OK, IS_PUBLIC, type AppRequest } from '../../common/http';
import { cookieNames } from './auth.controller';
import { AuthService } from './auth.service';
import { SecondStepService } from './second-step.service';

/** Global: every route requires a session unless explicitly marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly steps: SecondStepService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const names = cookieNames(this.config.deployed);
    const cookies = req.cookies as Record<string, unknown>;
    const token = cookies[names.access];
    const guest = cookies[names.guest];
    // An expired account session must be renewed, not quietly replaced by a guest one.
    if (
      token === undefined &&
      typeof guest === 'string' &&
      this.reflector.getAllAndOverride<boolean>(GUEST_OK, [ctx.getHandler(), ctx.getClass()])
    ) {
      req.guest = await this.auth.authenticateGuest(guest);
      return true;
    }
    req.principal = await this.auth.authenticate(typeof token === 'string' ? token : undefined);
    // The template the route was declared with. The address itself can be written in many ways.
    if ((req.route as { path: string }).path.startsWith('/api/v1/admin'))
      await this.steps.require(req.principal);
    return true;
  }
}
