import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual } from './crypto';

/** Codes from an authenticator app (RFC 6238: SHA-1, 30 seconds, six digits), which every common app understands. */
const STEP_SECONDS = 30;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const newTotpSecret = () => toBase32(randomBytes(20));
export function toBase32(b: Buffer): string {
  let bits = '';
  for (const byte of b) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((x) => LETTERS[parseInt(x.padEnd(5, '0'), 2)]).join('');
}
export function fromBase32(s: string): Buffer {
  const bits = [...s].map((c) => LETTERS.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((x) => parseInt(x, 2)));
}
export const totpStep = (at = Date.now()) => Math.floor(at / 1000 / STEP_SECONDS);
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const from = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(from) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/**
 * The step a code belongs to, or null. Clocks may differ by one step. A step that was already used, or an older one,
 * is refused, so a code seen over someone's shoulder is worth nothing.
 */
export function totpMatch(secret: string, code: string, lastStep: number, at = Date.now()): number | null {
  const now = totpStep(at);
  for (const step of [now, now - 1, now + 1])
    if (step > lastStep && safeEqual(totpAt(secret, step), code)) return step;
  return null;
}
/** What the QR code holds. */
export const totpUri = (secret: string, account: string) =>
  `otpauth://totp/Kramik:${encodeURIComponent(account)}?secret=${secret}&issuer=Kramik&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
