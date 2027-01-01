import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  audit,
  badRecoveryCode,
  digest,
  FRESH_SIGN_IN_MS,
  keyedDigest,
  moveToNumber,
  newRecoveryCode,
  notifyOwner,
  randomToken,
  rateLimit,
  safeEqual,
  sixDigitCode,
  withTx,
  type Config,
  type Db,
  type Logger,
  type SmsAdapter,
  type Tx,
} from '@kramik/server';
import type { Redis } from '@kramik/server';
import { noticeText, type RecoveryView } from '@kramik/shared';
import { CONFIG, DB, LOGGER, REDIS, SMS } from '../../common/tokens';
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
type Purpose = 'LOGIN' | 'GUEST' | 'CHANGE_PHONE' | 'RECOVER';
const badOtp = () => new AppError('OTP_INVALID', 'That code is incorrect or has expired');
const expired = () => new AppError('SESSION_EXPIRED', 'Your session has ended. Please sign in again.');

@Injectable()
export class AuthService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(SMS) private readonly sms: SmsAdapter,
    @Inject(LOGGER) private readonly log: Logger,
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
      return this.open(tx, user.id, userAgent);
    });
  }
  private async open(tx: Tx, userId: string, userAgent?: string): Promise<Tokens> {
    const tokens = this.newTokens();
    const session = await tx.authSession.create({
      data: {
        userId,
        ...this.digests(tokens),
        expiresAt: tokens.refreshExpiresAt,
        userAgent: userAgent?.slice(0, 200),
      },
    });
    await audit(tx, {
      actorId: userId,
      action: 'auth.signed_in',
      targetType: 'auth_session',
      targetId: session.id,
    });
    return tokens;
  }

  /** What could cost someone their account needs more than a phone they left unlocked. */
  async requireFresh(p: Principal) {
    const s = await this.db.authSession.findUniqueOrThrow({ where: { id: p.sessionId } });
    if (s.createdAt.getTime() < Date.now() - FRESH_SIGN_IN_MS)
      throw new AppError(
        'SIGN_IN_AGAIN',
        'For your safety, sign out and sign in again, then do this within 15 minutes',
      );
  }
  async recovery(p: Principal): Promise<RecoveryView> {
    const u = await this.db.user.findUniqueOrThrow({ where: { id: p.userId } });
    return { madeAt: u.recoveryMadeAt?.toISOString() ?? null };
  }
  /** A new code ends the one before. It is shown once and cannot be read again. */
  async makeRecoveryCode(p: Principal, traceId: string) {
    await rateLimit(this.redis, `recovery-code:${p.userId}`, 10, 3600);
    await this.requireFresh(p);
    const made = newRecoveryCode();
    await withTx(this.db, async (tx) => {
      await tx.user.update({
        where: { id: p.userId },
        data: { recoveryDigest: made.digest, recoveryMadeAt: new Date() },
      });
      await audit(tx, {
        actorId: p.userId,
        action: 'account.recovery_code_made',
        targetType: 'user',
        targetId: p.userId,
        traceId,
      });
    });
    return { code: made.shown };
  }
  /** The signed-in person proves a new number, and the account moves to it. */
  async changeNumber(p: Principal, o: { challengeId: string; code: string; ip: string; traceId: string }) {
    await this.requireFresh(p);
    const phone = await this.checkCode(o.challengeId, o.code, o.ip, 'CHANGE_PHONE');
    const before = await withTx(this.db, async (tx) => {
      await this.consume(tx, o.challengeId);
      const moved = await moveToNumber(tx, {
        userId: p.userId,
        phone,
        keepSession: p.sessionId,
        traceId: o.traceId,
      });
      await this.sayMoved(tx, p.userId, o.challengeId);
      return moved;
    });
    await this.tellOldNumber(p.userId, before, phone);
  }
  /** Without the old number: a code to the new one and the recovery code written down earlier, both right. */
  async recover(o: {
    challengeId: string;
    code: string;
    recoveryCode: string;
    ip: string;
    userAgent?: string;
    traceId: string;
  }): Promise<Tokens> {
    await rateLimit(this.redis, `recover:ip:${o.ip}`, 20, 3600);
    const phone = await this.checkCode(o.challengeId, o.code, o.ip, 'RECOVER');
    const recoveryDigest = digest(o.recoveryCode);
    const done = await withTx(this.db, async (tx) => {
      const found = await tx.user.findUnique({ where: { recoveryDigest } });
      if (!found) throw badRecoveryCode();
      await this.consume(tx, o.challengeId);
      const before = await moveToNumber(tx, {
        userId: found.id,
        phone,
        keepSession: null,
        recoveryDigest,
        traceId: o.traceId,
      });
      await this.sayMoved(tx, found.id, o.challengeId);
      return { userId: found.id, before, tokens: await this.open(tx, found.id, o.userAgent) };
    });
    await this.tellOldNumber(done.userId, done.before, phone);
    return done.tokens;
  }
  private sayMoved(tx: Tx, userId: string, challengeId: string) {
    return notifyOwner(tx, {
      type: 'NUMBER_CHANGED',
      key: `number-changed:${challengeId}`,
      owner: { customerId: userId },
      branchId: null,
    });
  }
  /** A warning about the account itself, so it does not depend on a choice about messages. Sent once, if possible. */
  private async tellOldNumber(userId: string, before: string | null, now: string) {
    if (!before || before === now) return;
    const { language } = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    await this.sms
      .sendText(before, noticeText('NUMBER_CHANGED', language === 'hi' ? 'hi' : 'en', {}, true))
      .catch((e: unknown) => this.log.warn({ err: e, userId }, 'The old number could not be told'));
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
