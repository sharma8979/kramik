import { z } from 'zod';

const int = (d: number) => z.coerce.number().int().positive().default(d);
const secret = z.string().min(32);
const schema = z.object({
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  APP_URL: z.url(),
  API_PORT: int(4100),
  CORS_ORIGINS: z.string().transform((s) => s.split(',').map((o) => new URL(o.trim()).origin)),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.string().startsWith('postgresql://'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//),
  SESSION_SECRET: secret,
  OTP_SECRET: secret,
  PIN_SECRET: secret,
  /** Signs the messages of the payment company. With a real one, it is the secret they give you. */
  PAYMENT_WEBHOOK_SECRET: secret,
  ACCESS_TTL_SECONDS: int(900),
  REFRESH_TTL_DAYS: int(30),
  OTP_TTL_SECONDS: int(300),
  OTP_MAX_ATTEMPTS: int(5),
  OTP_RESEND_SECONDS: int(30),
  OTP_MAX_PER_PHONE_HOUR: int(6),
  OTP_MAX_PER_IP_HOUR: int(30),
  OUTBOX_POLL_MS: int(500),
  OUTBOX_MAX_ATTEMPTS: int(8),
  QUEUE_STALE_AFTER_SECONDS: int(900),
  QUEUE_SWEEP_SECONDS: int(30),
  /** No provider is connected yet, so staging and production cannot start. */
  SMS_ADAPTER: z.enum(['dev']).default('dev'),
  /** Real browser push needs no paid service, only a VAPID key pair (`pnpm keys:push`). */
  PUSH_ADAPTER: z.enum(['dev', 'webpush']).default('dev'),
  VAPID_PUBLIC_KEY: z.string().min(80).optional(),
  VAPID_PRIVATE_KEY: z.string().min(40).optional(),
  /** `sketch` is the same drawing as `dev`, chosen on purpose for real use: no streets, no provider. */
  MAPS_ADAPTER: z.enum(['dev', 'sketch']).default('dev'),
  /** `none`: shops take the money themselves and online payment cannot be switched on. */
  PAYMENT_ADAPTER: z.enum(['dev', 'none']).default('dev'),
  STORAGE_ADAPTER: z.enum(['dev', 's3']).default('dev'),
  S3_BUCKET: z.string().min(3).optional(),
  S3_REGION: z.string().min(1).default('ap-south-1'),
  /** Only for a service other than AWS that speaks the same language. */
  S3_ENDPOINT: z.url().optional(),
  STORAGE_DIR: z.string().min(1).default('.storage'),
  /** Checks uploaded files for malware: `clamd` is ClamAV's daemon. */
  SCAN_ADAPTER: z.enum(['dev', 'clamd']).default('dev'),
  CLAMD_HOST: z.string().default('127.0.0.1'),
  CLAMD_PORT: int(3310),
  /** Asks people who run Kramik for a code from an authenticator app. Always required when deployed. */
  STAFF_SECOND_STEP: z.enum(['optional', 'required']).default('optional'),
  /** Opens /metrics to a monitoring system that sends it. Without it the address does not exist. */
  METRICS_TOKEN: z.string().min(32).optional(),
});
export type Config = z.infer<typeof schema> & { deployed: boolean };

/** Fails startup on missing/insecure settings. Error text names variables, never their values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success)
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')} (${i.code})`).join(', ')}`,
    );
  const c = parsed.data;
  if (c.PUSH_ADAPTER === 'webpush' && !(c.VAPID_PUBLIC_KEY && c.VAPID_PRIVATE_KEY))
    throw new Error(
      'Invalid configuration: PUSH_ADAPTER=webpush needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY',
    );
  if (c.STORAGE_ADAPTER === 's3' && !c.S3_BUCKET)
    throw new Error('Invalid configuration: STORAGE_ADAPTER=s3 needs S3_BUCKET');
  const deployed = c.APP_ENV === 'production' || c.APP_ENV === 'staging';
  if (deployed) {
    const problems: string[] = [];
    for (const k of [
      'SMS_ADAPTER',
      'PUSH_ADAPTER',
      'MAPS_ADAPTER',
      'PAYMENT_ADAPTER',
      'STORAGE_ADAPTER',
      'SCAN_ADAPTER',
    ] as const)
      if (c[k] === 'dev') problems.push(`${k} is a development simulator`);
    const secrets = [c.SESSION_SECRET, c.OTP_SECRET, c.PIN_SECRET, c.PAYMENT_WEBHOOK_SECRET];
    if (secrets.some((s) => /dev-only|change-me/i.test(s))) problems.push('a placeholder secret is in use');
    if (new Set(secrets).size !== secrets.length) problems.push('secrets must be distinct');
    if (!c.APP_URL.startsWith('https://') || c.CORS_ORIGINS.some((o) => !o.startsWith('https://')))
      problems.push('APP_URL and CORS_ORIGINS must use https');
    if (c.S3_ENDPOINT && !c.S3_ENDPOINT.startsWith('https://')) problems.push('S3_ENDPOINT must use https');
    if (c.STAFF_SECOND_STEP !== 'required') problems.push('STAFF_SECOND_STEP must be required');
    if (c.METRICS_TOKEN && /dev-only|change-me/i.test(c.METRICS_TOKEN))
      problems.push('METRICS_TOKEN is a placeholder');
    if (c.DATABASE_URL.includes('kramik_local_only')) problems.push('DATABASE_URL uses the local password');
    if (problems.length) throw new Error(`Refusing to start in ${c.APP_ENV}: ${problems.join('; ')}`);
  }
  return { ...c, deployed };
}
