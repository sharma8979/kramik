import { fromBase32, toBase32, totpAt, totpMatch, totpStep, totpUri } from './totp';

// The published test key of RFC 6238, appendix B.
const KEY = toBase32(Buffer.from('12345678901234567890'));
describe('codes from an authenticator app', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches the published value at %i seconds', (at, code) => {
    expect(totpAt(KEY, totpStep(at * 1000))).toBe(code);
  });
  it('reads back what it writes', () => {
    const b = Buffer.from([0, 255, 17, 34, 51, 68, 85, 102, 119, 136]);
    expect(fromBase32(toBase32(b)).equals(b)).toBe(true);
  });
  it('allows a clock that is one step off, but no code twice', () => {
    const at = 1_800_000_000_000;
    const step = totpStep(at);
    const code = totpAt(KEY, step);
    expect(totpMatch(KEY, code, 0, at)).toBe(step);
    expect(totpMatch(KEY, code, 0, at + 30_000)).toBe(step);
    expect(totpMatch(KEY, code, 0, at + 90_000)).toBeNull();
    expect(totpMatch(KEY, code, step, at)).toBeNull();
    // Nor an older one, once a newer one was used.
    expect(totpMatch(KEY, totpAt(KEY, step - 1), step, at)).toBeNull();
    expect(totpMatch(KEY, '000000', 0, at)).toBeNull();
  });
  it('names the account for the app', () => {
    expect(totpUri('ABC', '+919000000005')).toBe(
      'otpauth://totp/Kramik:%2B919000000005?secret=ABC&issuer=Kramik&algorithm=SHA1&digits=6&period=30',
    );
  });
});
