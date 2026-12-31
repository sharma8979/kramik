import { indianMobile } from './contracts';
import { PERMISSIONS, ROLE_DEFINITIONS } from './permissions';

describe('indianMobile', () => {
  it.each(['9876543210', '+91 98765 43210', '09876543210', '919876543210', '98765-43210'])(
    'normalises %s',
    (v) => expect(indianMobile.parse(v)).toBe('+919876543210'),
  );
  it.each(['1234567890', '98765', '+1 4155552671', '', '98765432101'])('rejects %s', (v) =>
    expect(indianMobile.safeParse(v).success).toBe(false),
  );
  it('does not mistake a number starting 91 for a country code', () =>
    expect(indianMobile.parse('9198765432')).toBe('+919198765432'));
});
it('keeps platform and business permissions apart', () => {
  for (const r of Object.values(ROLE_DEFINITIONS))
    for (const p of r.permissions) {
      expect(PERMISSIONS).toContain(p);
      expect(p.startsWith('platform.')).toBe(r.scope === 'PLATFORM');
    }
});
