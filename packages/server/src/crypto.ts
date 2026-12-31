import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

export const randomToken = () => randomBytes(32).toString('base64url');
export const sixDigitCode = () => randomInt(0, 1_000_000).toString().padStart(6, '0');
/** Keyed digest: a leaked database alone cannot be used to brute-force short codes or forge tokens. */
export const keyedDigest = (secret: string, ...parts: string[]) =>
  createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The encryption key is derived, so the same setting never serves two purposes with one key. */
const sealKey = (secret: string) => createHmac('sha256', secret).update('kramik:seal:v1').digest();
/** Encrypts something its owner must be able to see again. `bound` ties it to one row, so it cannot be moved. */
export function seal(secret: string, text: string, bound: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey(secret), iv).setAAD(Buffer.from(bound));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
export function unseal(secret: string, sealed: string, bound: string): string {
  const b = Buffer.from(sealed, 'base64url');
  const d = createDecipheriv('aes-256-gcm', sealKey(secret), b.subarray(0, 12)).setAAD(Buffer.from(bound));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
