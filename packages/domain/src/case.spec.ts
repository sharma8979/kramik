import { appealUntil, caseNext, mayRead, sharedWithShop, type CaseStatus, type CaseStep } from './case';

const now = new Date('2027-01-10T10:00:00Z');
const at = (status: CaseStatus, step: CaseStep, o: Partial<Parameters<typeof caseNext>[2]> = {}) =>
  caseNext(status, step, { assigned: true, resolvedAt: null, appealed: false, now, ...o });

test('a case moves from open to resolved, and only its agent can answer', () => {
  expect(at('OPEN', 'REPLY', { assigned: false })).toBeNull();
  expect(at('OPEN', 'TAKE', { assigned: false })).toBe('ASSIGNED');
  expect(at('ASSIGNED', 'ASK_CUSTOMER')).toBe('AWAITING_CUSTOMER');
  expect(at('AWAITING_CUSTOMER', 'CUSTOMER_WRITES')).toBe('ASSIGNED');
  expect(at('OPEN', 'CUSTOMER_WRITES', { assigned: false })).toBe('OPEN');
  expect(at('ASSIGNED', 'RESOLVE')).toBe('RESOLVED');
  expect(at('RESOLVED', 'REPLY')).toBeNull();
  expect(at('CLOSED', 'CUSTOMER_WRITES')).toBeNull();
  expect(at('CLOSED', 'NOTE')).toBe('CLOSED');
});
test('one appeal, within 14 days', () => {
  const resolvedAt = new Date('2027-01-01T10:00:00Z');
  expect(at('RESOLVED', 'APPEAL', { resolvedAt })).toBe('APPEALED');
  expect(at('RESOLVED', 'APPEAL', { resolvedAt, appealed: true })).toBeNull();
  expect(at('RESOLVED', 'APPEAL', { resolvedAt, now: appealUntil(resolvedAt) })).toBeNull();
  expect(at('ASSIGNED', 'APPEAL')).toBeNull();
});
test('the shop reads complaints about a visit, but never notes or private reports', () => {
  expect(sharedWithShop('SERVICE', true)).toBe(true);
  expect(sharedWithShop('SERVICE', false)).toBe(false);
  expect(sharedWithShop('PRIVACY', true)).toBe(false);
  const said = { type: 'MESSAGE', by: 'CUSTOMER', internal: false } as const;
  const note = { type: 'NOTE', by: 'PLATFORM', internal: true } as const;
  const asked = { type: 'ASK_SHOP', by: 'PLATFORM', internal: false } as const;
  const answer = { type: 'MESSAGE', by: 'BUSINESS', internal: false } as const;
  expect(mayRead('BUSINESS', true, said)).toBe(true);
  expect(mayRead('BUSINESS', false, said)).toBe(false);
  expect(mayRead('BUSINESS', false, asked)).toBe(true);
  expect(mayRead('CUSTOMER', false, asked)).toBe(false);
  expect(mayRead('CUSTOMER', false, answer)).toBe(false);
  expect(mayRead('CUSTOMER', true, answer)).toBe(true);
  for (const v of ['CUSTOMER', 'BUSINESS'] as const) expect(mayRead(v, true, note)).toBe(false);
  expect(mayRead('PLATFORM', false, note)).toBe(true);
});
