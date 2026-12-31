import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  audit,
  digest,
  keyedDigest,
  randomToken,
  rateLimit,
  safeEqual,
  sixDigitCode,
  withTx,
  type Config,
  type Db,
  type SmsAdapter,
  type Tx,
} from '@kramik/server';
import type { Redis } from '@kramik/server';
import { CONFIG, DB, REDIS, SMS } from '../../common/tokens';
import type { Guest, Principal } from '../../common/http';

export interface Tokens {
  access: string;
  refresh: string;
  refreshExpiresAt: Date;
}
/** Two tabs may refresh together; only reuse after this window is treated as token theft. */
const ROTATION_GRACE_MS = 20_000;
/** Long enough to follow an appointment booked a month ahead. */
export const GUEST_TTL_DAYS = 31;
type Purpose = 'LOGIN' | 'GUEST';
const badOtp = () => new AppError('OTP_INVALID', 'That code is incorrect or has expired');
const expired = () => new AppError('SESSION_EXPIRED', 'Your session has ended. Please sign in again.');

@Injectable()
export class AuthService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(SMS) private readonly sms: SmsAdapter,
  ) {}

  /** Behaves identically whether or not the number has an account. */
  async requestOtp(phone: string, ip: string, purpose: Purpose = 'LOGIN') {
    const c = this.config;
    await rateLimit(this.redis, `otp:ip:${ip}`, c.OTP_MAX_PER_IP_HOUR, 3600);
    await rateLimit(this.redis, `otp:resend:${phone}`, 1, c.OTP_RESEND_SECONDS);
    await rateLimit(this.redis, `otp:phone:${phone}`, c.OTP_MAX_PER_PHONE_HOUR, 3600);
    const code = sixDigitCode();
    const now = new Date();
    const challenge = await withTx(this.db, async (tx) => {
      await tx.otpChallenge.updateMany({
        where: { phone, purpose, consumedAt: null, invalidatedAt: null },
        data: { invalidatedAt: now },
      });
      return tx.otpChallenge.create({
        data: {
          phone,
          purpose,
          codeDigest: this.codeDigest(purpose, phone, code),
          maxAttempts: c.OTP_MAX_ATTEMPTS,
          expiresAt: new Date(now.getTime() + c.OTP_TTL_SECONDS * 1000),
        },
      });
    });
    await this.sms.sendOtp(phone, code);
    return {
      challengeId: challenge.id,
      expiresInSeconds: c.OTP_TTL_SECONDS,
      resendInSeconds: c.OTP_RESEND_SECONDS,
    };
  }

  private codeDigest(purpose: Purpose, phone: string, code: string) {
    return keyedDigest(this.config.OTP_SECRET, purpose.toLowerCase(), phone, code);
  }

  /** Returns the verified phone. The code can still be consumed only once, by the caller's transaction. */
  private async checkCode(challengeId: string, code: string, ip: string, purpose: Purpose): Promise<string> {
    await rateLimit(this.redis, `otpv:ip:${ip}`, this.config.OTP_MAX_PER_IP_HOUR * 5, 3600);
    // Spend an attempt atomically and commit it before comparing, so parallel guesses cannot exceed the limit.
    const [row] = await this.db.$queryRaw<{ phone: string; code_digest: string }[]>`
      UPDATE otp_challenges SET attempts = attempts + 1
      WHERE id = ${challengeId}::uuid AND purpose = ${purpose}::"OtpPurpose" AND attempts < max_attempts AND consumed_at IS NULL
        AND invalidated_at IS NULL AND expires_at > now()
      RETURNING phone, code_digest`;
    if (!row || !safeEqual(row.code_digest, this.codeDigest(purpose, row.phone, code))) throw badOtp();
    return row.phone;
  }
  private async consume(tx: Tx, challengeId: string) {
    const consumed = await tx.otpChallenge.updateMany({
      where: { id: challengeId, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (!consumed.count) throw badOtp();
  }

  /** Opens a guest session: enough to book and manage bookings made with this phone, and nothing else. */
  async startGuest(challengeId: string, code: string, ip: string, language: 'en' | 'hi') {
    const phone = await this.checkCode(challengeId, code, ip, 'GUEST');
    const token = randomToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + GUEST_TTL_DAYS * 86_400_000);
    await withTx(this.db, async (tx) => {
      await this.consume(tx, challengeId);
      // What this number chose before still holds: the same person has only opened a new session.
      const before = await tx.guestSession.findFirst({
        where: { verifiedPhone: phone },
        orderBy: { createdAt: 'desc' },
      });
      const g = await tx.guestSession.create({
        data: {
          verifiedPhone: phone,
          tokenDigest: digest(token),
          verifiedAt: now,
          expiresAt,
          language,
          ...(before && { reminderMinutes: before.reminderMinutes, smsConsent: before.smsConsent }),
        },
      });
      await audit(tx, {
        actorId: null,
        action: 'guest.verified',
        targetType: 'guest_session',
        targetId: g.id,
      });
    });
    return { token, phone, expiresAt };
  }
  async findGuest(token: string) {
    const g = await this.db.guestSession.findUnique({ where: { tokenDigest: digest(token) } });
    return g && !g.revokedAt && g.expiresAt > new Date() ? g : null;
  }
  async authenticateGuest(token: string): Promise<Guest> {
    const g = await this.findGuest(token);
    if (!g) throw new AppError('UNAUTHENTICATED', 'Please verify your phone number again');
    return { guestId: g.id, phone: g.verifiedPhone };
  }
  async endGuest(token: string) {
    await this.db.pushSubscription.updateMany({
      where: { guestSession: { tokenDigest: digest(token) }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.db.guestSession.updateMany({
      where: { tokenDigest: digest(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async verifyOtp(challengeId: string, code: string, ip: string, userAgent?: string): Promise<Tokens> {
    const phone = await this.checkCode(challengeId, code, ip, 'LOGIN');
    return withTx(this.db, async (tx) => {
      await this.consume(tx, challengeId);
      const user = await tx.user.upsert({
        where: { phone },
        create: { phone },
        update: {},
      });
      if (user.status !== 'ACTIVE')
        throw new AppError('FORBIDDEN', 'This account is unavailable. Please contact support.');
      const tokens = this.newTokens();
      const session = await tx.authSession.create({
        data: {
          userId: user.id,
          ...this.digests(tokens),
          expiresAt: tokens.refreshExpiresAt,
          userAgent: userAgent?.slice(0, 200),
        },
      });
      await audit(tx, {
        actorId: user.id,
        action: 'auth.signed_in',
        targetType: 'auth_session',
        targetId: session.id,
      });
      return tokens;
    });
  }

  async authenticate(accessToken: string | undefined): Promise<Principal> {
    if (!accessToken) throw new AppError('UNAUTHENTICATED', 'Please sign in');
    const s = await this.db.authSession.findUnique({
      where: { accessDigest: digest(accessToken) },
      include: { user: { select: { status: true } } },
    });
    const now = new Date();
    if (!s || s.revokedAt || s.expiresAt <= now || s.accessExpiresAt <= now || s.user.status !== 'ACTIVE')
      throw expired();
    return { userId: s.userId, sessionId: s.id };
  }

  async refresh(refreshToken: string | undefined): Promise<Tokens> {
    if (!refreshToken) throw new AppError('UNAUTHENTICATED', 'Please sign in');
    const presented = digest(refreshToken);
    // Outcomes are returned, not thrown, inside the transaction: a theft revocation must commit.
    const outcome = await withTx(this.db, async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM auth_sessions WHERE refresh_digest = ${presented} OR previous_refresh_digest = ${presented} FOR UPDATE`;
      if (!locked) return 'expired' as const;
      const s = await tx.authSession.findUniqueOrThrow({
        where: { id: locked.id },
        include: { user: { select: { status: true } } },
      });
      if (s.revokedAt || s.expiresAt <= new Date() || s.user.status !== 'ACTIVE') return 'expired' as const;
      if (s.refreshDigest !== presented) {
        if (s.rotatedAt && Date.now() - s.rotatedAt.getTime() < ROTATION_GRACE_MS) return 'race' as const;
        await this.revoke(tx, s.id, s.userId, 'refresh_reuse');
        return 'expired' as const;
      }
      const tokens = { ...this.newTokens(), refreshExpiresAt: s.expiresAt };
      await tx.authSession.update({
        where: { id: s.id },
        data: { ...this.digests(tokens), previousRefreshDigest: presented, rotatedAt: new Date() },
      });
      return tokens;
    });
    if (outcome === 'expired') throw expired();
    if (outcome === 'race') throw new AppError('REFRESH_RACE', 'Session was just renewed; retry the request');
    return outcome;
  }

  async logout(accessToken?: string, refreshToken?: string) {
    const or = [
      ...(accessToken ? [{ accessDigest: digest(accessToken) }] : []),
      ...(refreshToken ? [{ refreshDigest: digest(refreshToken) }] : []),
    ];
    if (!or.length) return;
    const s = await this.db.authSession.findFirst({ where: { OR: or, revokedAt: null } });
    if (s) await withTx(this.db, (tx) => this.revoke(tx, s.id, s.userId, 'logout'));
  }

  async revokeOwn(userId: string, sessionId: string): Promise<boolean> {
    const s = await this.db.authSession.findFirst({ where: { id: sessionId, userId, revokedAt: null } });
    if (!s) return false;
    await withTx(this.db, (tx) => this.revoke(tx, s.id, userId, 'user_revoked'));
    return true;
  }

  private async revoke(tx: Tx, id: string, userId: string, reason: string) {
    await tx.authSession.update({ where: { id }, data: { revokedAt: new Date(), revokeReason: reason } });
    await audit(tx, {
      actorId: userId,
      action: 'auth.session_revoked',
      targetType: 'auth_session',
      targetId: id,
      reason,
    });
  }
  private newTokens(): Tokens {
    return {
      access: randomToken(),
      refresh: randomToken(),
      refreshExpiresAt: new Date(Date.now() + this.config.REFRESH_TTL_DAYS * 86_400_000),
    };
  }
  private digests(t: Tokens) {
    return {
      accessDigest: digest(t.access),
      accessExpiresAt: new Date(Date.now() + this.config.ACCESS_TTL_SECONDS * 1000),
      refreshDigest: digest(t.refresh),
    };
  }
}
