import { Body, Controller, HttpCode, Inject, Ip, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Config } from '@kramik/server';
import { otpRequestInput, otpRequestOutput, otpVerifyInput, recoverInput } from '@kramik/shared';
import type { CookieOptions, Request, Response } from 'express';
import type { z } from 'zod';
import { CONFIG } from '../../common/tokens';
import { Contract, Public, TraceId, Zod } from '../../common/http';
import { AuthService, type Tokens } from './auth.service';

export const cookieNames = (deployed: boolean) =>
  deployed
    ? { access: '__Host-kramik_at', refresh: '__Secure-kramik_rt', guest: '__Host-kramik_gt' }
    : { access: 'kramik_at', refresh: 'kramik_rt', guest: 'kramik_gt' };
export const cookieOptions = (deployed: boolean, path = '/'): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: deployed,
  path,
});

@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  private readonly names;
  constructor(
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.names = cookieNames(config.deployed);
  }

  @Post('otp/request')
  @HttpCode(200)
  @Contract({ body: otpRequestInput, response: otpRequestOutput, auth: false })
  request(@Body(new Zod(otpRequestInput)) body: z.output<typeof otpRequestInput>, @Ip() ip: string) {
    return this.auth.requestOtp(body.phone, ip, body.purpose);
  }

  @Post('otp/verify')
  @HttpCode(200)
  @Contract({ body: otpVerifyInput, auth: false })
  async verify(
    @Body(new Zod(otpVerifyInput)) body: z.output<typeof otpVerifyInput>,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.set(res, await this.auth.verifyOtp(body.challengeId, body.code, ip, req.header('user-agent')));
  }

  /** For someone who no longer has the number of their account. */
  @Post('recover')
  @HttpCode(200)
  @Contract({ body: recoverInput, auth: false })
  async recover(
    @Body(new Zod(recoverInput)) body: z.output<typeof recoverInput>,
    @Ip() ip: string,
    @TraceId() traceId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.set(res, await this.auth.recover({ ...body, ip, traceId, userAgent: req.header('user-agent') }));
  }

  @Post('refresh')
  @HttpCode(200)
  @Contract({})
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.set(res, await this.auth.refresh(this.read(req, this.names.refresh)));
  }

  @Post('logout')
  @HttpCode(200)
  @Contract({})
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(this.read(req, this.names.access), this.read(req, this.names.refresh));
    res.clearCookie(this.names.access, this.options('/'));
    res.clearCookie(this.names.refresh, this.options('/api/v1/auth'));
  }

  private read(req: Request, name: string) {
    const v = (req.cookies as Record<string, unknown>)[name];
    return typeof v === 'string' ? v : undefined;
  }
  private options(path: string): CookieOptions {
    return cookieOptions(this.config.deployed, path);
  }
  private set(res: Response, t: Tokens) {
    // The access cookie outlives its server-side expiry so the client can tell "expired" from "signed out".
    res.cookie(this.names.access, t.access, { ...this.options('/'), expires: t.refreshExpiresAt });
    res.cookie(this.names.refresh, t.refresh, {
      ...this.options('/api/v1/auth'),
      expires: t.refreshExpiresAt,
    });
  }
}
