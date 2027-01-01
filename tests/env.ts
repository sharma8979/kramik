import { tmpdir } from 'node:os';
import path from 'node:path';

Object.assign(process.env, {
  APP_ENV: 'test',
  LOG_LEVEL: process.env.TEST_LOG ?? 'silent',
  APP_URL: 'http://localhost:3100',
  CORS_ORIGINS: 'http://localhost:3100',
  TRUST_PROXY_HOPS: '1',
  DATABASE_URL:
    process.env.TEST_DATABASE_URL ?? 'postgresql://kramik:kramik_local_only@127.0.0.1:55432/kramik_test',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379/1',
  SESSION_SECRET: 'dev-only-session-secret-change-me-0000000',
  OTP_SECRET: 'dev-only-otp-secret-change-me-00000000000',
  STORAGE_DIR: path.join(tmpdir(), 'kramik-test-storage'),
  PIN_SECRET: 'dev-only-pin-secret-change-me-00000000000',
  PAYMENT_WEBHOOK_SECRET: 'dev-only-payment-webhook-change-me-0000000',
});
