import { advance, balance, splitRefund, type Money } from './money';

const m = (o: Partial<Money>): Money => ({
  owedMinor: 10_000,
  collectedMinor: 0,
  refundedMinor: 0,
  refundPendingMinor: 0,
  paying: false,
  failed: false,
  ...o,
});

it.each([
  ['nothing paid yet', {}, 10_000, 0, 'UNPAID'],
  ['an online payment is open', { paying: true }, 10_000, 0, 'PENDING'],
  ['the last try failed', { failed: true }, 10_000, 0, 'FAILED'],
  ['a deposit was paid', { collectedMinor: 3_000 }, 7_000, 0, 'PART_PAID'],
  ['all of it was paid', { collectedMinor: 10_000 }, 0, 0, 'PAID'],
  ['paid twice', { collectedMinor: 20_000 }, 0, 10_000, 'REFUND_PENDING'],
  [
    'the second payment is on its way back',
    { collectedMinor: 20_000, refundedMinor: 10_000, refundPendingMinor: 10_000 },
    0,
    0,
    'REFUND_PENDING',
  ],
  [
    'the second payment came back',
    { collectedMinor: 20_000, refundedMinor: 10_000 },
    0,
    0,
    'PARTIALLY_REFUNDED',
  ],
  ['cancelled for free after paying', { owedMinor: 0, collectedMinor: 10_000 }, 0, 10_000, 'REFUND_PENDING'],
  [
    'and all of it returned',
    { owedMinor: 0, collectedMinor: 10_000, refundedMinor: 10_000 },
    0,
    0,
    'REFUNDED',
  ],
  ['cancelled for free without paying', { owedMinor: 0 }, 0, 0, 'NOT_REQUIRED'],
  [
    'cancelled late with a fee, the rest returned',
    { owedMinor: 2_500, collectedMinor: 10_000, refundedMinor: 7_500 },
    0,
    0,
    'PARTIALLY_REFUNDED',
  ],
])('%s', (_name, o, dueMinor, overMinor, state) => {
  expect(balance(m(o as Partial<Money>))).toEqual({ dueMinor, overMinor, state });
});

it('asks for whole rupees in advance, and never for more than the price', () => {
  expect(advance(15_000, 100)).toBe(15_000);
  expect(advance(15_000, 25)).toBe(3_800);
  expect(advance(99, 100)).toBe(99);
  expect(advance(0, 50)).toBe(0);
});

it('returns online money first, and from no payment more than it brought in', () => {
  const pays = [
    { id: 'shop', leftMinor: 4_000, online: false },
    { id: 'net', leftMinor: 3_000, online: true },
  ];
  expect(splitRefund(pays, 5_000).map((x) => [x.payment.id, x.amountMinor])).toEqual([
    ['net', 3_000],
    ['shop', 2_000],
  ]);
  expect(splitRefund(pays, 99_000).reduce((n, x) => n + x.amountMinor, 0)).toBe(7_000);
  expect(splitRefund(pays, 0)).toEqual([]);
});
