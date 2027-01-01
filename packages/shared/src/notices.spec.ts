import { NOTICE_TYPES, noticeText } from './notices';

const data = {
  shop: 'Aarogya Family Clinic',
  discreet: 1,
  reference: 'KR-7F3K',
  token: 12,
  time: '2026-08-03T05:30:00Z',
  until: '2026-08-03T05:40:00Z',
  minutes: 15,
  amountMinor: 123_450,
  timezone: 'Asia/Kolkata',
};

it('has complete words for every message in both languages', () => {
  for (const type of NOTICE_TYPES)
    for (const lang of ['en', 'hi'] as const) {
      const { title, body } = noticeText(type, lang, data);
      expect(title + body).not.toMatch(/[{}]|undefined|null|NaN|Invalid/);
      expect(/[\u0900-\u097f]/.test(title)).toBe(lang === 'hi');
    }
});
it('does not name a health service on a lock screen or in an SMS', () => {
  for (const type of NOTICE_TYPES) {
    const outside = noticeText(type, 'en', data, true);
    expect(outside.title + outside.body).not.toContain('Aarogya');
    // About the account itself: no shop and no booking.
    if (type === 'NUMBER_CHANGED') continue;
    // A support request is named by its number everywhere.
    if (!type.startsWith('CASE_')) expect(noticeText(type, 'en', data).body).toContain('Aarogya');
    expect(outside.body).toContain('KR-7F3K');
  }
  expect(noticeText('CANCELLED', 'en', { ...data, discreet: null }, true).body).toContain('Aarogya');
});
it('shows times at the shop and money in rupees', () => {
  expect(noticeText('YOUR_TURN', 'en', data).body).toMatch(/11:00/);
  expect(noticeText('JOB_QUOTE', 'en', data).body).toContain('₹1,234.50');
});
