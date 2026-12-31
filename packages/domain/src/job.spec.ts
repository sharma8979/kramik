import { JOB_RULES, jobActions, jobStep, type JobAction, type JobStage } from './job';

const at = (stage: JobStage | null, priceAgreed = true) => ({ stage, priceAgreed });

it('follows the usual way from handing over to closing', () => {
  let stage: JobStage | null = null;
  for (const a of [
    'RECEIVE',
    'INSPECT',
    'QUOTE',
    'APPROVE',
    'START',
    'DELAY',
    'RESUME',
    'READY',
    'COLLECT',
    'CLOSE',
  ] as const) {
    const r = jobStep(at(stage), a);
    expect(r.ok).toBe(true);
    if (r.ok) stage = r.next;
  }
  expect(stage).toBe('CLOSED');
});
it('never works or finishes at a price that was not agreed', () => {
  for (const [stage, action] of [
    ['INTAKE', 'START'],
    ['DELAYED', 'RESUME'],
    ['IN_PROGRESS', 'READY'],
  ] as const)
    expect(jobStep(at(stage, false), action)).toEqual({ ok: false, code: 'PRICE_NOT_AGREED' });
  // Giving it back untouched needs no price.
  expect(jobStep(at('QUOTED', false), 'RETURN')).toEqual({ ok: true, next: 'READY' });
});
it('cannot be collected before it is ready, or changed after it is closed', () => {
  for (const s of [null, 'INTAKE', 'QUOTED', 'IN_PROGRESS', 'DELAYED', 'COLLECTED'] as const)
    expect(jobStep(at(s), 'COLLECT').ok).toBe(false);
  for (const a of Object.keys(JOB_RULES) as JobAction[]) expect(jobStep(at('CLOSED'), a).ok).toBe(false);
});
it('offers staff only what can be done now, and never the customer’s own refusal', () => {
  expect(jobActions(at(null))).toEqual(['RECEIVE']);
  expect(jobActions(at('QUOTED', false))).toEqual(['QUOTE', 'APPROVE', 'RETURN']);
  expect(jobActions(at('READY'))).toEqual(['COLLECT']);
});
