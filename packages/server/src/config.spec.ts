import { Writable } from 'node:stream';
import { loadConfig } from './config';
import { createLogger } from './logger';

const local = {
  APP_ENV: 'development',
  APP_URL: 'http://localhost:3100',
  CORS_ORIGINS: 'http://localhost:3100',
  DATABASE_URL: 'postgresql://u:kramik_local_only@localhost/x',
  REDIS_URL: 'redis://localhost',
  SESSION_SECRET: 'dev-only-session-secret-change-me-0000000',
  OTP_SECRET: 'dev-only-otp-secret-change-me-00000000000',
  PIN_SECRET: 'dev-only-pin-secret-change-me-00000000000',
  PAYMENT_WEBHOOK_SECRET: 'dev-only-payment-webhook-change-me-0000000',
};
it('accepts local defaults', () => expect(loadConfig(local).deployed).toBe(false));
it.each(['production', 'staging'])('refuses simulators, placeholder secrets and http in %s', (APP_ENV) => {
  const run = () => loadConfig({ ...local, APP_ENV });
  expect(run).toThrow(/simulator/);
  expect(run).toThrow(/placeholder secret/);
  expect(run).toThrow(/https/);
  expect(run).toThrow(/SCAN_ADAPTER/);
  expect(run).toThrow(/STAFF_SECOND_STEP must be required/);
});
it('starts for real only with real services, or with the ones left out on purpose', () => {
  const secret = (c: string) => c.repeat(40);
  const real = {
    ...local,
    APP_ENV: 'production',
    APP_URL: 'https://kramik.example',
    CORS_ORIGINS: 'https://kramik.example',
    DATABASE_URL: 'postgresql://programs:something@db/kramik',
    SESSION_SECRET: secret('a'),
    OTP_SECRET: secret('b'),
    PIN_SECRET: secret('c'),
    PAYMENT_WEBHOOK_SECRET: secret('d'),
    PUSH_ADAPTER: 'webpush',
    VAPID_PUBLIC_KEY: secret('e').repeat(3),
    VAPID_PRIVATE_KEY: secret('f'),
    MAPS_ADAPTER: 'sketch',
    PAYMENT_ADAPTER: 'none',
    STORAGE_ADAPTER: 's3',
    S3_BUCKET: 'kramik-files',
    SCAN_ADAPTER: 'clamd',
    STAFF_SECOND_STEP: 'required',
  };
  // SMS is the one thing that has no real provider yet. When one is added, this line has to change.
  expect(() => loadConfig(real)).toThrow(
    'Refusing to start in production: SMS_ADAPTER is a development simulator',
  );
  expect(() => loadConfig({ ...real, S3_ENDPOINT: 'http://files' })).toThrow(/S3_ENDPOINT must use https/);
  expect(() => loadConfig({ ...local, STORAGE_ADAPTER: 's3' })).toThrow(/needs S3_BUCKET/);
});
it('names bad variables without echoing values', () => {
  try {
    loadConfig({ ...local, OTP_SECRET: 'hunter2' });
    throw new Error('should fail');
  } catch (e) {
    expect(String(e)).toContain('OTP_SECRET');
    expect(String(e)).not.toContain('hunter2');
  }
});
it('redacts secrets in logs at any supported depth', () => {
  let out = '';
  const log = createLogger('t', 'info', new Writable({ write: (c, _e, cb) => ((out += String(c)), cb()) }));
  log.info({
    pin: '583921',
    body: { code: '123456', phone: '+919876543210' },
    req: { headers: { cookie: 'abc=def' } },
  });
  for (const s of ['583921', '123456', '9876543210', 'abc=def']) expect(out).not.toContain(s);
});
