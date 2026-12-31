/** Drop-off work: handed over, worked on, collected. Separate from waiting for a turn. */
export type JobStage =
  | 'INTAKE'
  | 'INSPECTION'
  | 'QUOTED'
  | 'APPROVED'
  | 'IN_PROGRESS'
  | 'DELAYED'
  | 'READY'
  | 'COLLECTED'
  | 'CLOSED';
export type JobAction =
  | 'RECEIVE'
  | 'INSPECT'
  | 'QUOTE'
  | 'APPROVE'
  | 'DECLINE'
  | 'START'
  | 'DELAY'
  | 'RESUME'
  | 'READY'
  | 'RETURN'
  | 'COLLECT'
  | 'CLOSE';
export interface JobState {
  /** Null until it has been handed over. */
  stage: JobStage | null;
  /** A price has been agreed and no other price is waiting for an answer. */
  priceAgreed: boolean;
}
interface Rule {
  from: readonly (JobStage | null)[];
  to: JobStage;
  /** Work may only go on at a price the customer agreed to. */
  needsPrice?: boolean;
}
export const JOB_RULES: Readonly<Record<JobAction, Rule>> = {
  RECEIVE: { from: [null], to: 'INTAKE' },
  INSPECT: { from: ['INTAKE'], to: 'INSPECTION' },
  // Extra work found half-way needs a new price, and stops until the customer answers.
  QUOTE: { from: ['INTAKE', 'INSPECTION', 'QUOTED', 'APPROVED', 'IN_PROGRESS', 'DELAYED'], to: 'QUOTED' },
  APPROVE: { from: ['QUOTED'], to: 'APPROVED' },
  DECLINE: { from: ['QUOTED'], to: 'INSPECTION' },
  START: { from: ['INTAKE', 'INSPECTION', 'APPROVED'], to: 'IN_PROGRESS', needsPrice: true },
  DELAY: { from: ['IN_PROGRESS', 'DELAYED'], to: 'DELAYED' },
  RESUME: { from: ['DELAYED'], to: 'IN_PROGRESS', needsPrice: true },
  READY: { from: ['IN_PROGRESS', 'DELAYED'], to: 'READY', needsPrice: true },
  RETURN: { from: ['INTAKE', 'INSPECTION', 'QUOTED', 'APPROVED'], to: 'READY' },
  COLLECT: { from: ['READY'], to: 'COLLECTED' },
  CLOSE: { from: ['COLLECTED'], to: 'CLOSED' },
};
export type JobResult =
  { ok: true; next: JobStage } | { ok: false; code: 'INVALID_TRANSITION' | 'PRICE_NOT_AGREED' };
export function jobStep(s: JobState, action: JobAction): JobResult {
  const rule = JOB_RULES[action];
  if (!rule.from.includes(s.stage)) return { ok: false, code: 'INVALID_TRANSITION' };
  if (rule.needsPrice && !s.priceAgreed) return { ok: false, code: 'PRICE_NOT_AGREED' };
  return { ok: true, next: rule.to };
}
const STAFF_ACTIONS: readonly JobAction[] = [
  'RECEIVE',
  'INSPECT',
  'QUOTE',
  'APPROVE',
  'START',
  'DELAY',
  'RESUME',
  'READY',
  'RETURN',
  'COLLECT',
  'CLOSE',
];
/** What staff can do next, in the usual order. */
export const jobActions = (s: JobState) => STAFF_ACTIONS.filter((a) => jobStep(s, a).ok);
