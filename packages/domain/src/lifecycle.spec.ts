import { TERMINAL, TRANSITIONS, transition, type BookingAction, type BookingState } from './lifecycle';

const now = new Date('2027-01-01T10:00:00Z');
const past = new Date('2027-01-01T09:59:00Z');
const future = new Date('2027-01-01T10:05:00Z');
const b = (over: Partial<BookingState> = {}): BookingState => ({
  status: 'WAITING',
  checkedInAt: null,
  calledAt: null,
  graceDeadline: null,
  ...over,
});
const called = (over: Partial<BookingState> = {}) =>
  b({ status: 'CALLED', calledAt: past, graceDeadline: past, ...over });
const staff = { actor: 'STAFF' as const, now };

describe('booking lifecycle', () => {
  it('walks the happy path', () => {
    expect(transition(b(), 'CALL', { ...staff, eligible: true })).toEqual({ ok: true, next: 'CALLED' });
    expect(transition(called({ checkedInAt: now }), 'START', { ...staff, verification: 'PIN' })).toEqual({
      ok: true,
      next: 'IN_SERVICE',
    });
    expect(transition(b({ status: 'IN_SERVICE' }), 'COMPLETE', staff)).toEqual({
      ok: true,
      next: 'COMPLETED',
    });
  });

  it('early check-in records arrival but does not permit a start', () => {
    expect(transition(b(), 'CHECK_IN', { actor: 'CUSTOMER', now })).toEqual({ ok: true, next: 'WAITING' });
    expect(transition(b({ checkedInAt: now }), 'START', { ...staff, verification: 'PIN' })).toEqual({
      ok: false,
      code: 'INVALID_TRANSITION',
    });
  });

  it('start needs arrival and verification; call needs eligibility', () => {
    expect(transition(called(), 'START', { ...staff, verification: 'PIN' })).toMatchObject({
      code: 'NOT_CHECKED_IN',
    });
    expect(transition(called({ checkedInAt: now }), 'START', staff)).toMatchObject({
      code: 'VERIFICATION_REQUIRED',
    });
    expect(transition(b(), 'CALL', staff)).toMatchObject({ code: 'NOT_ELIGIBLE' });
  });

  it('no-show only when called, communicated, absent and past grace', () => {
    const ctx = { ...staff, callCommunicated: true };
    expect(transition(called(), 'NO_SHOW', ctx)).toEqual({ ok: true, next: 'NO_SHOW' });
    expect(transition(called({ graceDeadline: future }), 'NO_SHOW', ctx)).toMatchObject({
      code: 'GRACE_NOT_EXPIRED',
    });
    expect(transition(called({ checkedInAt: past }), 'NO_SHOW', ctx)).toMatchObject({
      code: 'CUSTOMER_PRESENT',
    });
    expect(transition(called(), 'NO_SHOW', staff)).toMatchObject({ code: 'CALL_NOT_COMMUNICATED' });
    for (const status of ['WAITING', 'SCHEDULED', 'IN_SERVICE', 'COMPLETED'] as const)
      expect(transition(b({ status }), 'NO_SHOW', ctx)).toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('customers cannot operate the queue', () => {
    for (const a of ['CALL', 'START', 'COMPLETE', 'NO_SHOW'] as const)
      expect(transition(called(), a, { actor: 'CUSTOMER', now })).toMatchObject({
        code: 'ACTOR_NOT_ALLOWED',
      });
  });

  it('terminal states accept no action at all', () => {
    for (const status of TERMINAL)
      for (const action of Object.keys(TRANSITIONS) as BookingAction[])
        expect(
          transition(b({ status, checkedInAt: past }), action, {
            ...staff,
            eligible: true,
            verification: 'PIN',
            callCommunicated: true,
          }).ok,
        ).toBe(false);
  });
});
