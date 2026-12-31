import type { Redis } from 'ioredis';
import type { Config } from './config';
import { devPark, type SendResult } from './push';

export interface SmsAdapter {
  simulated: boolean;
  sendOtp(phone: string, code: string): Promise<void>;
  /** Only for people who agreed to SMS. */
  sendText(phone: string, text: { title: string; body: string }): Promise<SendResult>;
}
export const devSmsKey = (phone: string) => `dev:sms:${phone}`;

/** Simulator: parks messages in Redis for the dev-only inbox. loadConfig bars it from deployed envs. */
export function createSms(config: Config, redis: Redis): SmsAdapter {
  if (config.deployed) throw new Error('No production SMS provider is integrated yet');
  return {
    simulated: true,
    async sendOtp(phone, code) {
      await redis.set(devSmsKey(phone), code, 'EX', config.OTP_TTL_SECONDS);
    },
    async sendText(phone, text) {
      const reference = await devPark(redis, { channel: 'SMS', to: `•••• ${phone.slice(-4)}`, ...text });
      return { state: 'ACCEPTED', reference };
    },
  };
}
