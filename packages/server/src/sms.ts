import type { Redis } from 'ioredis';
import type { Config } from './config';

export interface SmsAdapter {
  sendOtp(phone: string, code: string): Promise<void>;
}
export const devSmsKey = (phone: string) => `dev:sms:${phone}`;

/** Simulator: parks the message in Redis for the dev-only inbox route. loadConfig bars it from deployed envs. */
export function createSms(config: Config, redis: Redis): SmsAdapter {
  if (config.deployed) throw new Error('No production SMS provider is integrated yet');
  return {
    async sendOtp(phone, code) {
      await redis.set(devSmsKey(phone), code, 'EX', config.OTP_TTL_SECONDS);
    },
  };
}
