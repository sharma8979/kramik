import { dueReminder } from './reminder';

const due = (minutesLeft: number, wanted: number[], sent: number[] = []) =>
  dueReminder({ minutesLeft, wanted, sent });

it('waits until the chosen moment, then reminds once', () => {
  expect(due(16, [15])).toBeNull();
  expect(due(15, [15])).toBe(15);
  expect(due(10, [15], [15])).toBeNull();
});
it('sends only the closest reminder when the estimate jumps', () => {
  expect(due(4, [30, 15, 5])).toBe(5);
  expect(due(4, [30, 15, 5], [5])).toBeNull();
  // The later ones it overtook are not caught up on.
  expect(due(14, [30, 15, 5], [30])).toBe(15);
});
it('is silent for people who want none, and after the start', () => {
  expect(due(3, [])).toBeNull();
  expect(due(0, [15])).toBeNull();
});
