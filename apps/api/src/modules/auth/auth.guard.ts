import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Config } from '@kramik/server';
import { CONFIG } from '../../common/tokens';
import { IS_PUBLIC, type AppRequest } from '../../common/http';
import { cookieNames } from './auth.controller';
import { AuthService } from './auth.service';

/** Global: every route requires a session unless explicitly marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const token = (req.cookies as Record<string, unknown>)[cookieNames(this.config.deployed).access];
    req.principal = await this.auth.authenticate(typeof token === 'string' ? token : undefined);
    return true;
  }
}
