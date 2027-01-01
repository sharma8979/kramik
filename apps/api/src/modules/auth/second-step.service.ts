import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  audit,
  newTotpSecret,
  rateLimit,
  seal,
  totpMatch,
  totpUri,
  unseal,
  withTx,
  type Config,
  type Db,
  type Redis,
} from '@kramik/server';
import type { SecondStepSetup, SecondStepView } from '@kramik/shared';
import type { Principal } from '../../common/http';
import { CONFIG, DB, REDIS } from '../../common/tokens';
import { maskPhone } from '../provider/setup.service';

/** After this the code is asked again, even if the person stayed signed in. */
const VALID_MS = 12 * 3_600_000;
const TRIES = 5;
const WINDOW_SECONDS = 300;

@Injectable()
export class SecondStepService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private async works(userId: string) {
    return !!(await this.db.membership.count({
      where: { userId, status: 'ACTIVE', role: { scope: 'PLATFORM' } },
    }));
  }
  private async read(p: Principal) {
    const [session, step] = await Promise.all([
      this.db.authSession.findUnique({ where: { id: p.sessionId }, select: { secondStepAt: true } }),
      this.db.secondStep.findUnique({ where: { userId: p.userId } }),
    ]);
    const passed = !!session?.secondStepAt && session.secondStepAt.getTime() > Date.now() - VALID_MS;
    return { step, on: !!step?.confirmedAt, passed };
  }
  async state(p: Principal): Promise<SecondStepView> {
    const [{ on, passed }, staff] = await Promise.all([this.read(p), this.works(p.userId)]);
    return { staff, required: this.config.STAFF_SECOND_STEP === 'required', on, passed };
  }
  /** Before any page or action for people who run Kramik. */
  async require(p: Principal) {
    const { on, passed } = await this.read(p);
    if (passed || (!on && this.config.STAFF_SECOND_STEP !== 'required')) return;
    throw new AppError('SECOND_STEP_REQUIRED', 'Enter the code from your authenticator app');
  }
  async setup(p: Principal): Promise<SecondStepSetup> {
    if (!(await this.works(p.userId))) throw new AppError('FORBIDDEN', 'Your role does not allow this');
    const { on } = await this.read(p);
    // Otherwise a stolen session could replace the key with its own.
    if (on) throw new AppError('CONFLICT', 'An authenticator app is already set up');
    const { phone } = await this.db.user.findUniqueOrThrow({ where: { id: p.userId } });
    const secret = newTotpSecret();
    const data = { secret: seal(this.config.PIN_SECRET, secret, `second-step:${p.userId}`), lastStep: 0 };
    await this.db.secondStep.upsert({
      where: { userId: p.userId },
      create: { userId: p.userId, ...data },
      update: data,
    });
    return { secret, uri: totpUri(secret, maskPhone(phone)) };
  }
  async check(p: Principal, code: string, traceId: string) {
    await rateLimit(this.redis, `second-step:${p.userId}`, TRIES, WINDOW_SECONDS);
    await withTx(this.db, async (tx) => {
      const [locked] = await tx.$queryRaw<{ user_id: string }[]>`
        SELECT user_id FROM second_steps WHERE user_id = ${p.userId}::uuid FOR UPDATE`;
      if (!locked) throw new AppError('CONFLICT', 'Set up an authenticator app first');
      const s = await tx.secondStep.findUniqueOrThrow({ where: { userId: p.userId } });
      const secret = unseal(this.config.PIN_SECRET, s.secret, `second-step:${p.userId}`);
      const step = totpMatch(secret, code, s.lastStep);
      if (step === null) throw new AppError('OTP_INVALID', 'This code is not right, or was already used');
      const now = new Date();
      await tx.secondStep.update({
        where: { userId: p.userId },
        data: { lastStep: step, confirmedAt: s.confirmedAt ?? now },
      });
      await tx.authSession.update({ where: { id: p.sessionId }, data: { secondStepAt: now } });
      await audit(tx, {
        actorId: p.userId,
        action: s.confirmedAt ? 'auth.second_step_passed' : 'auth.second_step_set_up',
        targetType: 'user',
        targetId: p.userId,
        traceId,
      });
    });
    await this.redis.del(`rl:second-step:${p.userId}`);
  }
}
