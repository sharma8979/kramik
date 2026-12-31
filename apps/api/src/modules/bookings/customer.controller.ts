import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Ip,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AppError,
  audit,
  claim,
  digest,
  notFound,
  rateLimit,
  withTx,
  type Config,
  type Db,
  type Redis,
} from '@kramik/server';
import {
  attendeeInput,
  attendeeView,
  bookingListItem,
  bookingListQuery,
  guestSessionInput,
  guestView,
  page,
  sharedView,
  type AttendeeView,
  type SharedView,
} from '@kramik/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CONFIG, DB, REDIS } from '../../common/tokens';
import {
  Contract,
  CurrentParty,
  CurrentUser,
  GuestOk,
  IdParam,
  Public,
  TraceId,
  Zod,
  type Party,
  type Principal,
} from '../../common/http';
import { cookieNames, cookieOptions } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { maskPhone } from '../provider/setup.service';
import { BookingsService } from './bookings.service';
import { actorOf, mine, ownerOf } from './party';

@ApiTags('guest')
@Controller('guest-sessions')
export class GuestController {
  private readonly names;
  constructor(
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.names = cookieNames(config.deployed);
  }

  /** Books without an account after proving a phone number. Replaces any account session in this browser. */
  @Public()
  @Post()
  @Contract({ body: guestSessionInput, response: guestView, status: 201, auth: false })
  async start(
    @Body(new Zod(guestSessionInput)) body: z.output<typeof guestSessionInput>,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const g = await this.auth.startGuest(body.challengeId, body.code, ip, body.language);
    const deployed = this.config.deployed;
    res.clearCookie(this.names.access, cookieOptions(deployed));
    res.clearCookie(this.names.refresh, cookieOptions(deployed, '/api/v1/auth'));
    res.cookie(this.names.guest, g.token, { ...cookieOptions(deployed), expires: g.expiresAt });
    return { phoneMasked: maskPhone(g.phone), expiresAt: g.expiresAt.toISOString() };
  }
  /** Null when this browser has no guest session, so the page can ask without causing an error. */
  @Public()
  @Get('current')
  @Contract({ response: guestView.nullable(), auth: false })
  async current(@Req() req: Request) {
    const token = (req.cookies as Record<string, unknown>)[this.names.guest];
    const g = typeof token === 'string' ? await this.auth.findGuest(token) : null;
    return g && { phoneMasked: maskPhone(g.verifiedPhone), expiresAt: g.expiresAt.toISOString() };
  }
  @Public()
  @Delete('current')
  @Contract({ auth: false })
  async end(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = (req.cookies as Record<string, unknown>)[this.names.guest];
    if (typeof token === 'string') await this.auth.endGuest(token);
    res.clearCookie(this.names.guest, cookieOptions(this.config.deployed));
  }
}

const token = z.string().regex(/^[\w-]{40,60}$/);
@ApiTags('guest')
@Controller('shared')
export class SharedController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly bookings: BookingsService,
  ) {}
  private digest(raw: string) {
    if (!token.safeParse(raw).success) throw notFound('Link');
    return digest(raw);
  }

  @Public()
  @Get(':token')
  @Contract({ response: sharedView, auth: false })
  async view(@Param('token') raw: string, @Ip() ip: string): Promise<SharedView> {
    await rateLimit(this.redis, `shared:${ip}`, 240, 60);
    const { bookingId: _, ...view } = await this.bookings.shared(this.digest(raw));
    return view;
  }
  @GuestOk()
  @Post(':token/claim')
  @HttpCode(200)
  @Contract({ response: z.object({ bookingId: z.uuid() }) })
  async claim(@CurrentParty() p: Party, @TraceId() traceId: string, @Param('token') raw: string) {
    const s = await this.bookings.share(this.digest(raw));
    const bookingId = await withTx(this.db, (tx) =>
      claim(tx, { shareId: s.id, owner: ownerOf(p), actor: actorOf(p, traceId) }),
    );
    return { bookingId };
  }
}

@ApiTags('me')
@Controller('me')
export class MyBookingsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly bookings: BookingsService,
  ) {}

  @GuestOk()
  @Get('bookings')
  @Contract({ response: page(bookingListItem) })
  list(@CurrentParty() p: Party, @Query(new Zod(bookingListQuery)) q: z.output<typeof bookingListQuery>) {
    return this.bookings.list(p, q);
  }

  /** Guest bookings made with the phone number of this account, not yet part of it. */
  @Get('guest-bookings')
  @Contract({ response: z.object({ count: z.number().int() }) })
  async linkable(@CurrentUser() { userId }: Principal) {
    return { count: await this.db.booking.count({ where: { guestSession: await this.unlinked(userId) } }) };
  }
  /** Both the account and the guest session proved the same number by code. */
  @Post('guest-bookings/link')
  @HttpCode(200)
  @Contract({ response: z.object({ count: z.number().int() }) })
  async link(@CurrentUser() { userId }: Principal, @TraceId() traceId: string) {
    const where = await this.unlinked(userId);
    return withTx(this.db, async (tx) => {
      const { count } = await tx.guestSession.updateMany({ where, data: { linkedUserId: userId } });
      if (count)
        await audit(tx, {
          actorId: userId,
          action: 'guest.linked',
          targetType: 'user',
          targetId: userId,
          changes: { sessions: count },
          traceId,
        });
      return { count };
    });
  }
  private async unlinked(userId: string) {
    const { phone } = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    return { verifiedPhone: phone ?? '', linkedUserId: null };
  }

  @GuestOk()
  @Get('attendees')
  @Contract({ response: z.array(attendeeView) })
  attendees(@CurrentParty() p: Party): Promise<AttendeeView[]> {
    return this.db.attendee.findMany({
      where: this.people(p),
      select: { id: true, name: true, relationship: true },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
  }
  @GuestOk()
  @Post('attendees')
  @Contract({ body: attendeeInput, response: attendeeView, status: 201 })
  async addAttendee(
    @CurrentParty() p: Party,
    @Body(new Zod(attendeeInput)) { name, relationship }: z.output<typeof attendeeInput>,
  ): Promise<AttendeeView> {
    const a = await this.db.attendee.create({
      data: { ...this.people(p), name, relationship, consentAt: new Date() },
    });
    return { id: a.id, name, relationship };
  }
  /** Past bookings stay, but no longer say who they were for. */
  @GuestOk()
  @Delete('attendees/:id')
  @Contract({})
  async removeAttendee(@CurrentParty() p: Party, @Param('id', IdParam) id: string) {
    const found = await this.db.attendee.findFirst({
      where: { id, ...this.people(p) },
      include: { _count: { select: { bookings: true } } },
    });
    if (!found) throw notFound('Person');
    const open = await this.db.booking.count({
      where: {
        AND: [mine(p)],
        attendeeId: id,
        status: { in: ['SCHEDULED', 'WAITING', 'CALLED', 'IN_SERVICE'] },
      },
    });
    if (open) throw new AppError('CONFLICT', 'This person has an open booking. Cancel it first.');
    if (found._count.bookings)
      await this.db.attendee.update({
        where: { id },
        data: { userId: null, guestSessionId: null, name: 'Removed', relationship: null },
      });
    else await this.db.attendee.delete({ where: { id } });
  }
  private people(p: Party) {
    return 'userId' in p ? { userId: p.userId } : { guestSessionId: p.guestId };
  }
}
