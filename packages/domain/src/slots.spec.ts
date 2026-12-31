import { planQueue, type PlannerRequest, type PlannerResource } from './planner';
import { cancellationFee, confidence, deferredKey, occupancy } from './rules';
import { freeSlots, intersect, subtract } from './slots';

const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h! * 60 + m!) * 60_000;
};
const min = (n: number) => n * 60_000;
const span = (s: string, e: string) => ({ start: at(s), end: at(e) });
const staff = (id: string, over: Partial<PlannerResource> = {}): PlannerResource => ({
  id,
  type: 'STAFF',
  serviceIds: ['cut'],
  windows: [span('09:00', '12:00')],
  busy: [],
  ...over,
});
const req = (id: string, over: Partial<PlannerRequest> = {}): PlannerRequest => ({
  id,
  orderKey: 0,
  serviceIds: ['cut'],
  durationMs: min(20),
  durationLowMs: min(20),
  durationHighMs: min(20),
  requiredTypes: ['STAFF'],
  ...over,
});
const slots = (resources: PlannerResource[], request = req('x'), bufferMs = 0, from = '09:00') =>
  freeSlots({ resources, request, bufferMs, from: at(from), to: at('24:00'), stepMs: min(15) });
const plan = (
  resources: PlannerResource[],
  requests: PlannerRequest[],
  now = '10:00',
  probes: PlannerRequest[] = [],
) =>
  Object.fromEntries(
    planQueue({ now: at(now), bufferMs: 0, resources, requests, probes }).map((a) => [a.id, a]),
  );

describe('windows', () => {
  it('intersects and subtracts', () => {
    expect(intersect([span('09:00', '12:00')], [span('08:00', '10:00'), span('11:00', '13:00')])).toEqual([
      span('09:00', '10:00'),
      span('11:00', '12:00'),
    ]);
    expect(subtract([span('09:00', '12:00')], [span('10:00', '10:30'), span('11:45', '13:00')])).toEqual([
      span('09:00', '10:00'),
      span('10:30', '11:45'),
    ]);
    expect(subtract([span('09:00', '10:00')], [span('08:00', '11:00')])).toEqual([]);
  });
});

describe('freeSlots', () => {
  it('offers only starts where the whole job and its buffer fit', () => {
    const r = staff('A', { windows: [span('09:00', '11:00')], busy: [span('09:30', '10:00')] });
    expect(slots([r]).map((s) => s.start)).toEqual(['09:00', '10:00', '10:15', '10:30'].map(at));
    expect(slots([r], req('x'), min(10)).map((s) => s.start)).toEqual(['09:00', '10:15', '10:30'].map(at));
  });
  it('starts on the grid and proposes whoever has less work', () => {
    const rs = [staff('A', { busy: [span('11:00', '11:30')] }), staff('B')];
    const s = slots(rs, req('x'), 0, '09:07');
    expect(s[0]).toMatchObject({ start: at('09:15'), resourceIds: ['B'] });
    expect(slots(rs, req('x', { preferredResourceId: 'A' }))[0]).toMatchObject({ resourceIds: ['A'] });
  });
  it('takes nothing new on a paused resource', () => {
    expect(slots([staff('A', { accepting: false })])).toEqual([]);
  });
});

describe('planning around accepted appointments', () => {
  const appointment = (over: Partial<PlannerRequest> = {}) =>
    req('fixed', { pinned: ['A'], notBefore: at('10:30'), ...over });

  it('keeps the appointment and lets flexible work use only real gaps', () => {
    const r = plan([staff('A')], [req('one', { orderKey: 1 }), req('two', { orderKey: 2 }), appointment()]);
    expect(r.fixed).toMatchObject({ start: at('10:30'), position: 2 });
    expect(r.one).toMatchObject({ start: at('10:00'), position: 1 });
    expect(r.two).toMatchObject({ start: at('10:50'), position: 3 });
  });
  it('moves the forecast, not the promise, when the previous job overruns', () => {
    const busy = [{ ...span('10:00', '10:40'), endLow: at('10:35'), endHigh: at('10:55') }];
    expect(plan([staff('A', { busy })], [appointment()]).fixed).toMatchObject({
      start: at('10:40'),
      startLow: at('10:35'),
      startHigh: at('10:55'),
    });
  });
  it('serves an overdue appointment first', () => {
    const r = plan([staff('A')], [req('early', { orderKey: 1 }), appointment()], '10:45');
    expect(r.fixed).toMatchObject({ start: at('10:45') });
    expect(r.early).toMatchObject({ start: at('11:05') });
  });
  it('honours accepted appointments on a paused resource but plans nobody new there', () => {
    const r = plan([staff('A', { accepting: false })], [appointment(), req('new')]);
    expect(r.fixed).toMatchObject({ feasible: true });
    expect(r.new).toMatchObject({ feasible: false, reason: 'NO_QUALIFIED_RESOURCE' });
  });
  it('answers "what if I joined now" without moving anyone', () => {
    const queue = [req('one', { orderKey: 1 }), appointment()];
    const r = plan([staff('A')], queue, '10:00', [req('p', { orderKey: 9 }), req('q', { orderKey: 9 })]);
    expect(r.p).toMatchObject({ start: at('10:50'), position: 3 });
    expect(r.q).toMatchObject({ start: at('10:50') });
    expect(r.one).toEqual(plan([staff('A')], queue).one);
  });
  it('does not count someone waiting for a busy favourite as ahead of a customer served sooner', () => {
    const rs = [staff('A', { busy: [span('10:00', '11:00')] }), staff('B')];
    const r = plan(rs, [req('fan', { orderKey: 1, preferredResourceId: 'A' }), req('any', { orderKey: 2 })]);
    expect(r.any).toMatchObject({ start: at('10:00'), position: 1 });
  });
});

describe('rules', () => {
  it('trusts an estimate only while staff run the queue', () => {
    const c = (age: number | null, disrupted = false) =>
      confidence({
        now: at('10:00'),
        heartbeat: age === null ? null : at('10:00') - min(age),
        staleAfterMs: min(15),
        disrupted,
      });
    expect([c(1), c(6), c(16), c(null), c(1, true)]).toEqual([
      'LIVE',
      'LIMITED',
      'STALE',
      'STALE',
      'LIMITED',
    ]);
  });
  it('keeps a resource busy through grace and overruns', () => {
    const d = { durationMs: min(20), durationLowMs: min(15), durationHighMs: min(30) };
    const now = at('10:00');
    expect(occupancy({ now, startedAt: null, graceDeadline: at('10:07'), ...d })).toEqual({
      start: now,
      end: at('10:20'),
      endLow: at('10:15'),
      endHigh: at('10:37'),
    });
    expect(occupancy({ now, startedAt: at('09:30'), graceDeadline: null, ...d })).toMatchObject({
      end: at('10:05'),
      endHigh: at('10:10'),
    });
  });
  it('charges only for a late cancellation of a reserved time', () => {
    const fee = (now: string, scheduledStart: number | null) =>
      cancellationFee({
        now: at(now),
        scheduledStart,
        totalMinor: 15_050,
        freeUntilMinutesBefore: 60,
        lateFeePercent: 25,
      });
    expect([fee('09:00', at('10:00')), fee('09:01', at('10:00')), fee('09:59', null)]).toEqual([0, 3763, 0]);
  });
  it('sends someone who needs more time behind those served meanwhile, never ahead', () => {
    const others = [
      { orderKey: 5, start: at('10:00') },
      { orderKey: 7, start: at('10:20') },
      { orderKey: 9, start: null },
    ];
    expect(deferredKey(1, at('10:20'), others)).toBe(6);
    expect(deferredKey(8, at('10:30'), others)).toBe(8);
  });
  it('leaves people behind exactly where they were when someone ahead defers', () => {
    const rs = [staff('A')];
    const [x, y] = [req('x', { orderKey: 2 }), req('y', { orderKey: 3 })];
    const before = plan(rs, [req('me', { orderKey: 1 }), x, y]);
    const alone = plan(rs, [x, y]);
    const key = deferredKey(
      1,
      at('10:20'),
      [x, y].map((o) => ({ orderKey: o.orderKey, start: (alone[o.id] as { start: number }).start })),
    );
    const after = plan(rs, [req('me', { orderKey: key, notBefore: at('10:20') }), x, y]);
    expect(after.me).toMatchObject({ start: at('10:20') });
    expect(after.x).toMatchObject({ start: at('10:00') });
    expect((after.y as { start: number }).start).toBeLessThanOrEqual((before.y as { start: number }).start);
  });
});
