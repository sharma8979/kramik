import { planQueue, type PlannerRequest, type PlannerResource } from './planner';

const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h! * 60 + m!) * 60_000;
};
const min = (n: number) => n * 60_000;
const barber = (
  id: string,
  busy: [string, string][] = [],
  over: Partial<PlannerResource> = {},
): PlannerResource => ({
  id,
  type: 'STAFF',
  serviceIds: ['cut'],
  windows: [{ start: at('09:00'), end: at('18:00') }],
  busy: busy.map(([s, e]) => ({ start: at(s), end: at(e) })),
  ...over,
});
const req = (
  id: string,
  orderKey: number,
  d: number,
  over: Partial<PlannerRequest> = {},
): PlannerRequest => ({
  id,
  orderKey,
  serviceIds: ['cut'],
  durationMs: min(d),
  durationLowMs: min(d),
  durationHighMs: min(d),
  requiredTypes: ['STAFF'],
  ...over,
});
const plan = (resources: PlannerResource[], requests: PlannerRequest[], bufferMs = 0) =>
  Object.fromEntries(planQueue({ now: at('10:00'), bufferMs, resources, requests }).map((a) => [a.id, a]));

describe('planQueue', () => {
  it('reproduces the specified two-barber example without breaking the 10:30 appointment', () => {
    const r = plan(
      [
        barber('A', [
          ['09:50', '10:10'],
          ['10:30', '10:50'],
        ]),
        barber('B', [['09:50', '10:05']]),
      ],
      [req('c1', 1, 15), req('c2', 2, 15), req('c3', 3, 20)],
    );
    expect(r.c1).toMatchObject({ resourceIds: ['B'], start: at('10:05'), end: at('10:20') });
    expect(r.c2).toMatchObject({ resourceIds: ['A'], start: at('10:10'), end: at('10:25') });
    expect(r.c3).toMatchObject({ resourceIds: ['B'], start: at('10:20'), end: at('10:40') });
  });

  it('matches the single-lane formula: remaining 10 + 2 x 20 = 50 minutes', () => {
    const r = plan([barber('A', [['09:50', '10:10']])], [req('a', 1, 20), req('b', 2, 20), req('c', 3, 20)]);
    expect(r.c).toMatchObject({ start: at('10:50'), position: 3 });
  });

  it('lets a short job fill a gap without delaying anyone ahead', () => {
    const lane = [barber('A', [['10:15', '10:45']])];
    const before = plan(lane, [req('long', 1, 30)]);
    const after = plan(lane, [req('long', 1, 30), req('short', 2, 15)]);
    expect(after.short).toMatchObject({ start: at('10:00') });
    expect(after.long).toEqual(before.long);
  });

  it('is independent of input order and breaks ties stably', () => {
    const rs = [barber('A'), barber('B')];
    const q = [req('x', 5, 15), req('y', 5, 15), req('z', 1, 25)];
    expect(plan(rs, q)).toEqual(plan(rs, [...q].reverse()));
  });

  it('never moves a customer off their preferred professional', () => {
    const rs = [barber('A', [['10:00', '11:00']]), barber('B')];
    expect(plan(rs, [req('p', 1, 15, { preferredResourceId: 'A' })]).p).toMatchObject({
      resourceIds: ['A'],
      start: at('11:00'),
    });
    expect(plan(rs, [req('p', 1, 15, { preferredResourceId: 'gone' })]).p).toMatchObject({ feasible: false });
  });

  it('requires a barber and a chair to be free simultaneously', () => {
    const chair: PlannerResource = {
      ...barber('chair', [['10:00', '10:20']]),
      type: 'CHAIR',
      serviceIds: null,
    };
    const r = plan(
      [barber('A', [['10:25', '10:40']]), chair],
      [req('m', 1, 15, { requiredTypes: ['STAFF', 'CHAIR'] })],
    );
    expect(r.m).toMatchObject({ start: at('10:40'), resourceIds: ['A', 'chair'] });
  });

  it('applies buffers on both sides of commitments', () => {
    const r = plan(
      [
        barber('A', [
          ['09:50', '10:10'],
          ['10:30', '10:50'],
        ]),
      ],
      [req('b', 1, 15)],
      min(5),
    );
    expect(r.b).toMatchObject({ start: at('10:55') }); // 10:15-10:30 would leave no buffer
  });

  it('never makes up a wait: unskilled or closed yields an explicit reason', () => {
    expect(plan([barber('A')], [req('s', 1, 15, { serviceIds: ['spa'] })]).s).toEqual({
      id: 's',
      feasible: false,
      reason: 'NO_QUALIFIED_RESOURCE',
    });
    const closing = barber('A', [], { windows: [{ start: at('09:00'), end: at('10:10') }] });
    expect(plan([closing], [req('s', 1, 15)]).s).toMatchObject({ reason: 'NO_FEASIBLE_SLOT' });
  });

  it('widens the range with duration spread and active-service uncertainty', () => {
    const a = barber('A');
    const busy = [{ start: at('09:50'), end: at('10:10'), endLow: at('10:05'), endHigh: at('10:20') }];
    const r = plan(
      [{ ...a, busy }],
      [req('one', 1, 20, { durationLowMs: min(15), durationHighMs: min(30) }), req('two', 2, 20)],
    );
    expect(r.two).toMatchObject({ start: at('10:30'), startLow: at('10:20'), startHigh: at('10:50') });
  });

  it('never double-allocates across randomised scenarios', () => {
    let seed = 42;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 200; i++) {
      const rs = ['A', 'B', 'C'].slice(0, 1 + rnd(3)).map((id) => {
        const s = at('10:00') + min(rnd(90));
        return { ...barber(id), busy: [{ start: s, end: s + min(5 + rnd(40)) }] };
      });
      const out = planQueue({
        now: at('10:00'),
        bufferMs: 0,
        resources: rs,
        requests: Array.from({ length: 8 }, (_, k) => req(`r${k}`, k, 5 + rnd(40))),
      });
      for (const r of rs) {
        const used = [
          ...r.busy,
          ...out.flatMap((o) =>
            o.feasible && o.resourceIds.includes(r.id) ? [{ start: o.start, end: o.end }] : [],
          ),
        ].sort((x, y) => x.start - y.start);
        used.slice(1).forEach((u, k) => expect(u.start).toBeGreaterThanOrEqual(used[k]!.end));
      }
    }
  });
});
