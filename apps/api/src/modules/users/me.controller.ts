import { Body, Controller, Delete, Get, HttpCode, Inject, Ip, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { audit, notFound, withTx, type Db } from '@kramik/server';
import {
  meOutput,
  otpVerifyInput,
  recoveryCode,
  recoveryView,
  sessionView,
  updateMeInput,
  type Me,
  type RecoveryView,
  type SessionView,
  type UpdateMeInput,
} from '@kramik/shared';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { DB } from '../../common/tokens';
import { Contract, CurrentUser, IdParam, TraceId, Zod, type Principal } from '../../common/http';
import { AuthService } from '../auth/auth.service';

@ApiTags('me')
@Controller('me')
export class MeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: AccessService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @Contract({ response: meOutput })
  async me(@CurrentUser() p: Principal): Promise<Me> {
    const [u, memberships] = await Promise.all([
      this.db.user.findUniqueOrThrow({ where: { id: p.userId } }),
      this.access.memberships(p.userId),
    ]);
    return {
      id: u.id,
      name: u.name,
      phone: u.phone,
      email: u.email,
      language: u.language === 'hi' ? 'hi' : 'en',
      memberships: memberships.map((m) => ({
        role: m.role.key,
        businessId: m.businessId,
        businessName: m.business?.name ?? null,
        branchId: m.branchId,
        permissions: m.role.permissions,
      })),
    };
  }

  @Patch()
  @Contract({ body: updateMeInput, response: meOutput })
  async update(@CurrentUser() p: Principal, @Body(new Zod(updateMeInput)) body: UpdateMeInput): Promise<Me> {
    await withTx(this.db, async (tx) => {
      await tx.user.update({ where: { id: p.userId }, data: body });
      await audit(tx, {
        actorId: p.userId,
        action: 'user.updated',
        targetType: 'user',
        targetId: p.userId,
        changes: { fields: Object.keys(body) },
      });
    });
    return this.me(p);
  }

  /** Moves the account to a number proved with a code. Every other device is signed out. */
  @Post('phone')
  @HttpCode(200)
  @Contract({ body: otpVerifyInput, response: meOutput })
  async phone(
    @CurrentUser() p: Principal,
    @Body(new Zod(otpVerifyInput)) body: z.output<typeof otpVerifyInput>,
    @Ip() ip: string,
    @TraceId() traceId: string,
  ): Promise<Me> {
    await this.auth.changeNumber(p, { ...body, ip, traceId });
    return this.me(p);
  }
  @Get('recovery-code')
  @Contract({ response: recoveryView })
  recovery(@CurrentUser() p: Principal): Promise<RecoveryView> {
    return this.auth.recovery(p);
  }
  @Post('recovery-code')
  @HttpCode(200)
  @Contract({ response: recoveryCode })
  makeCode(@CurrentUser() p: Principal, @TraceId() traceId: string) {
    return this.auth.makeRecoveryCode(p, traceId);
  }

  @Get('sessions')
  @Contract({ response: z.array(sessionView) })
  async sessions(@CurrentUser() p: Principal): Promise<SessionView[]> {
    const rows = await this.db.authSession.findMany({
      where: { userId: p.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      userAgent: s.userAgent,
      current: s.id === p.sessionId,
    }));
  }

  @Delete('sessions/:id')
  @Contract({})
  async revoke(@CurrentUser() p: Principal, @Param('id', IdParam) id: string) {
    if (!(await this.auth.revokeOwn(p.userId, id))) throw notFound('Session');
  }
}
