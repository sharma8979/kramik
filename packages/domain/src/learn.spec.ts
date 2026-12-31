import { typicalDuration } from './learn';

const times = (n: number, minutes: number) => Array.from({ length: n }, () => minutes);

it('says nothing until there are enough visits', () => {
  expect(typicalDuration(times(9, 25), 20)).toBeNull();
  expect(typicalDuration(times(10, 25), 20)).toEqual({ samples: 10, typical: 25, low: 25, high: 25 });
});
it('leaves out visits that were started or finished at the wrong moment', () => {
  expect(typicalDuration([...times(9, 25), 1, 300], 20)).toBeNull();
  expect(typicalDuration([...times(12, 25), 1, 300], 20)).toMatchObject({ samples: 12, typical: 25 });
});
it('gives a range that covers most visits and always contains the typical one', () => {
  const r = typicalDuration([12, 14, 15, 16, 18, 20, 22, 24, 30, 40], 20)!;
  expect(r.low).toBeLessThanOrEqual(r.typical);
  expect(r.high).toBeGreaterThanOrEqual(r.typical);
  expect(r).toMatchObject({ low: 15, high: 24 });
});
it('uses the latest visits only', () => {
  expect(typicalDuration([...times(30, 15), ...times(100, 40)], 20)).toMatchObject({
    samples: 30,
    typical: 15,
  });
});
