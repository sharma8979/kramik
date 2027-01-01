import { expect, type Browser, type Page } from '@playwright/test';
import type { Shop } from '../integration/shop';
import { ADMIN, as, checkLayout, newPhone, setHindi, test } from './helpers';
import { db, join, openShop, pick, press, verify, visitor } from './shop-pages';

test.afterAll(() => db.$disconnect());
const SUPPORT = '9000000007';
const FINANCE = '9000000008';
const dialog = (page: Page) => page.getByRole('dialog');
const at = (shop: Shop, page: string) => `/provider/branches/${shop.branchId}/${page}`;
const idOf = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

/** A finished visit with the customer still on their page. The counter's payment window is open on the owner's. */
async function visited(browser: Browser, o: Parameters<typeof openShop>[1] = {}) {
  const { shop, owner } = await openShop(browser, o);
  const page = await join(browser, shop);
  await press(owner, 'Call token 1');
  await press(owner, 'Arrived: Token 1');
  const pin = (await page.getByTestId('pin').innerText()).trim();
  await press(owner, 'Start: Token 1');
  await dialog(owner).getByLabel('6-digit PIN').fill(pin);
  await press(owner, 'Start');
  await press(owner, 'Finish: Token 1');
  await press(owner, 'Finish');
  await expect(dialog(owner).getByRole('heading', { name: 'Payment for token 1' })).toBeVisible();
  return { shop, owner, page, bookingId: idOf(page) };
}
/** Four weeks of finished, cancelled and missed visits, so that reports have something to show. */
async function past(shop: Shop, bookingId: string) {
  const {
    id: _,
    queueEntry,
    bookingItems,
    ...b
  } = await db.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { queueEntry: true, bookingItems: true },
  });
  let n = 0;
  for (let day = 1; day <= 27; day++)
    for (let i = 0; i < (day * 5) % 8; i++) {
      n++;
      const start = new Date(Date.now() - day * 86_400_000 + ((i * 97) % 420) * 60_000 - 60 * 60_000);
      const later = (min: number) => new Date(start.getTime() + min * 60_000);
      const status = n % 11 === 0 ? 'NO_SHOW' : n % 9 === 0 ? 'CANCELLED' : 'COMPLETED';
      const done = status === 'COMPLETED';
      await db.booking.create({
        data: {
          ...b,
          holdId: null,
          reference: `P${shop.branchId.slice(0, 7)}${n}`.toUpperCase(),
          status,
          source: n % 4 === 0 ? 'WALK_IN' : n % 7 === 0 ? 'QR' : 'ONLINE',
          createdAt: later(-40),
          checkedInAt: done ? later(-5) : null,
          startedAt: done ? start : null,
          startMethod: done ? 'PIN' : null,
          completedAt: done ? later(17 + (n % 9)) : null,
          cancelledAt: status === 'CANCELLED' ? later(-20) : null,
          outcome: done ? 'DONE' : null,
          finalAmountMinor: done ? b.totalAmountMinor : null,
          bookingItems: { create: bookingItems.map(({ id: _id, bookingId: _b, ...item }) => item) },
          queueEntry: {
            create: {
              branchId: shop.branchId,
              queueDate: new Date(start.toISOString().slice(0, 10)),
              tokenNumber: 100 + n,
              orderKey: BigInt(n),
              firstLow: later(-6),
              firstHigh: later(n % 5 === 0 ? -1 : 9),
            },
          },
        } as never,
      });
    }
  void queueEntry;
}

test('money at the counter: taken, partly given back, and on the receipt', async ({ browser }) => {
  test.setTimeout(180_000);
  const { owner, page, shop } = await visited(browser);
  const money = page.getByRole('region', { name: 'Payment' });
  await expect(money).toContainText('Not paid yet');
  // Nothing is chosen in advance, so cash is never recorded for a UPI payment by accident.
  await press(owner, 'Record payment');
  await expect(dialog(owner)).toContainText('Choose how it was paid.');
  await pick(owner, 'Cash');
  await expect(dialog(owner).getByLabel('Amount received (₹)')).toHaveValue('150');
  await press(owner, 'Record payment');
  await expect(dialog(owner).getByText('Paid', { exact: true }).first()).toBeVisible();
  await expect(money).toContainText('recorded by the shop', { timeout: 30_000 });

  await press(owner, 'Give money back');
  await dialog(owner).getByLabel('Amount to give back (₹)').fill('200');
  await dialog(owner)
    .getByLabel(/^Reason/)
    .fill('Waited too long');
  // The page itself does not allow more than was paid. The server refuses it as well, which has its own test.
  expect(
    await dialog(owner)
      .getByLabel('Amount to give back (₹)')
      .evaluate((e: HTMLInputElement) => e.validity.rangeOverflow),
  ).toBe(true);
  await dialog(owner).getByLabel('Amount to give back (₹)').fill('50');
  await press(owner, 'Give back');
  await press(owner, '₹50 handed back');
  await expect(dialog(owner)).toContainText('Handed back at the shop');

  await page.getByRole('link', { name: 'Receipt' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Receipt' })).toBeVisible();
  await expect(page.locator('article')).toContainText('Test Salon');
  await expect(page.locator('article')).toContainText('− ₹50');
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible();

  await owner.goto(at(shop, 'payments'));
  await expect(owner.getByRole('region', { name: 'Payments received' })).toContainText('Cash');
  await expect(owner.getByRole('region', { name: 'Refunds' })).toContainText('Given back by the shop');
  const [file] = await Promise.all([owner.waitForEvent('download'), press(owner, 'Download CSV')]);
  expect(file.suggestedFilename()).toMatch(/^kramik-payments-.*\.csv$/);
});

test('an administrator allows online payment, and a customer pays, cancels and gets it back', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const admin = await as(browser, ADMIN, '/admin/settings');
  const turnOn = admin.getByRole('button', { name: 'Turn on: Online payment' });
  await expect(turnOn.or(admin.getByRole('button', { name: 'Turn off: Online payment' }))).toBeVisible();
  if (await turnOn.isVisible()) {
    await turnOn.click();
    await admin.getByLabel(/^Reason/).fill('Simulated payments for a test');
    await press(admin, 'Turn on');
  }
  await expect(admin.getByRole('button', { name: 'Turn off: Online payment' })).toBeVisible();
  await expect(admin.getByText('Payments are simulated.')).toBeVisible();

  const { shop, owner } = await openShop(browser, {
    rules: { payment: { online: 'REQUIRED', advancePercent: 100 } },
  });
  const page = await visitor(browser);
  await page.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
  await pick(page, /Join the queue now/);
  await press(page, 'Continue');
  await verify(page, newPhone());
  await expect(page.getByRole('radio', { name: /Pay ₹150 online now/ })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Confirm booking' })).toHaveCount(0);
  await press(page, 'Go to payment');
  await expect(page.getByRole('heading', { name: 'Pay ₹150' })).toBeVisible();
  // Until the money is confirmed there is no booking, whatever this page is told.
  await expect(owner.getByRole('article')).toHaveCount(0);
  await press(page, 'Payment fails');
  await expect(page.getByText('The last payment did not go through.')).toBeVisible();
  await press(page, 'Payment succeeds');
  await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible();
  await expect(owner.getByRole('article')).toHaveCount(1);
  await page.getByRole('link', { name: 'See booking' }).click();
  const money = page.getByRole('region', { name: 'Payment' });
  await expect(money).toContainText('confirmed by the payment service');
  await expect(money).toContainText('no real money');
  await press(page, 'Cancel booking');
  await dialog(page)
    .getByRole('button', { name: /^(Yes, )?[Cc]ancel/ })
    .first()
    .click();
  await expect(money).toContainText('Booking cancelled');
  await expect(money.getByText('Refunded', { exact: true }).first()).toBeVisible({ timeout: 60_000 });

  const finance = await as(browser, FINANCE, '/admin');
  await expect(finance.getByRole('navigation', { name: 'Admin' })).not.toContainText('Settings');
  await finance.goto('/admin/finance');
  await expect(finance.getByText(/^Payments are simulated/)).toBeVisible();
  await expect(finance.getByRole('region', { name: 'Refunds' })).toContainText('Test Salon');
});

test('a review is public, answered, reported, and stays when no rule is broken', async ({ browser }) => {
  test.setTimeout(240_000);
  const { shop, owner, page } = await visited(browser);
  const mine = page.getByRole('region', { name: 'Your review' });
  await mine.getByRole('radio', { name: '2 of 5' }).check({ force: true });
  await mine.getByLabel('What was it like?').fill('Long wait, but a good cut.');
  await press(page, 'Publish review');
  await expect(mine.getByRole('img', { name: '2 of 5' })).toBeVisible();

  await owner.goto(at(shop, 'reviews'));
  await press(owner, 'Answer');
  await owner.getByLabel('Answer').fill('Sorry about that. We have added a chair.');
  await press(owner, 'Publish answer');
  await expect(owner.getByText('Answer from the shop')).toBeVisible();
  await press(owner, 'Report review');
  await pick(owner, 'Not about this visit');
  await press(owner, 'Send report');
  await expect(owner.getByText('Reported', { exact: true })).toBeVisible();

  const support = await as(browser, SUPPORT, '/admin/reviews');
  const row = support.getByRole('listitem').filter({ hasText: 'Long wait, but a good cut.' }).first();
  await expect(row).toContainText('Not about this visit');
  await row.getByRole('button', { name: /^Decide/ }).click();
  await pick(support, 'Show it: no rule is broken');
  await row.getByLabel(/^Reason/).fill('It describes the visit');
  await row.getByRole('button', { name: 'Confirm' }).click();
  await expect(support.getByText('Long wait, but a good cut.')).toHaveCount(0);

  const guest = await visitor(browser);
  await guest.goto(`/businesses/${shop.businessId}`);
  const reviews = guest.getByRole('region', { name: 'Reviews' });
  await expect(reviews).toContainText('Long wait, but a good cut.');
  await expect(reviews).toContainText('We have added a chair.');
  await expect(guest.getByRole('region', { name: 'Reliability' })).toContainText('Not enough visits yet');
});

test('a complaint goes to the shop, to support, is solved, and gets a second look', async ({ browser }) => {
  test.setTimeout(240_000);
  const { shop, owner, page, bookingId } = await visited(browser);
  await page.getByRole('region', { name: 'Payment' }).getByRole('link', { name: 'Get help' }).click();
  await expect(page.getByLabel('Which booking?')).toHaveValue(bookingId);
  await expect(page.getByText('The shop can read this, so it can answer.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('The cut was not finished properly.');
  await press(page, 'Send');
  await page.waitForURL(/\/support\/[0-9a-f-]{36}$/);
  const caseId = idOf(page);

  await owner.goto(at(shop, 'cases'));
  await owner.getByRole('link', { name: /The service itself/ }).click();
  await expect(owner.locator('main')).toContainText('The cut was not finished properly.');
  await owner.getByRole('textbox', { name: 'Message' }).fill('They may come back today for free.');
  await press(owner, 'Send');
  await expect(owner.locator('main')).toContainText('come back today');

  const support = await as(browser, SUPPORT, `/admin/cases/${caseId}`);
  await press(support, 'Take this case');
  await pick(support, /Write a note/);
  await support.getByRole('textbox', { name: 'Note' }).fill('Second case about this shop.');
  await press(support, 'Write a note');
  await expect(support.locator('main')).toContainText('internal note');
  await pick(support, /Mark as solved/);
  await support.getByRole('textbox', { name: 'Message' }).fill('The shop will finish it today for free.');
  await press(support, 'Mark as solved');
  // The form closes once it is saved.
  await expect(support.getByRole('button', { name: 'Mark as solved' })).toHaveCount(0);

  await page.reload();
  const main = page.locator('main');
  await expect(main.getByText('Solved', { exact: true })).toBeVisible();
  await expect(main).toContainText('come back today');
  await expect(main).not.toContainText('Second case about this shop.');
  await expect(page.getByRole('heading', { name: 'Not solved? Ask for a second look' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('They refused when I went back.');
  await press(page, 'Send');
  await expect(main.getByText('Second look asked for', { exact: true })).toBeVisible();
  await page.goto('/notifications');
  await page
    .getByRole('link', { name: /Your request has a decision/ })
    .first()
    .click();
  await page.waitForURL(`/support/${caseId}`);
});

test('someone takes their data, then deletes the account', async ({ browser }) => {
  test.setTimeout(120_000);
  const phone = newPhone();
  const page = await as(browser, phone, '/account');
  await page.getByLabel('Name').fill('Leaving Soon');
  await press(page, 'Save changes');
  await expect(page.getByText('Changes saved')).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent('download'), press(page, 'Download a copy')]);
  expect(file.suggestedFilename()).toBe('kramik-my-data.json');
  await press(page, 'Delete account');
  await dialog(page).getByLabel('Type DELETE to confirm').fill('DELETE');
  await press(page, 'Delete for good');
  await expect(page.getByRole('heading', { name: 'Your account has been deleted' })).toBeVisible();
  await page.goto('/account');
  await expect(page.locator('main').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect(await db.user.count({ where: { phone: `+91${phone}` } })).toBe(0);
});

for (const lang of ['en', 'hi']) {
  test(`layout and accessibility, money and trust, ${lang}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const { shop, owner, page, bookingId } = await visited(browser);
    await pick(owner, 'UPI');
    await press(owner, 'Record payment');
    await expect(dialog(owner).getByText('Paid', { exact: true }).first()).toBeVisible();
    await press(owner, 'Close');
    await past(shop, bookingId);
    const mine = page.getByRole('region', { name: 'Your review' });
    await mine.getByRole('radio', { name: '4 of 5' }).check({ force: true });
    await mine.getByLabel('What was it like?').fill('Quick and friendly.');
    await press(page, 'Publish review');
    await expect(mine.getByRole('img', { name: '4 of 5' })).toBeVisible();
    await page.goto(`/support/new?booking=${bookingId}`);
    await page.getByRole('textbox', { name: 'Message' }).fill('I was asked for a different price.');
    await press(page, 'Send');
    await page.waitForURL(/\/support\/[0-9a-f-]{36}$/);
    const caseId = idOf(page);
    if (lang === 'hi') for (const p of [owner, page]) await setHindi(p);
    await Promise.all([
      checkLayout(page, lang, 'money', {
        booking: `/bookings/${bookingId}`,
        receipt: `/bookings/${bookingId}/receipt`,
        support: '/support',
        'support-new': '/support/new',
        case: `/support/${caseId}`,
        business: `/businesses/${shop.businessId}`,
      }),
      checkLayout(owner, lang, 'shop', {
        payments: at(shop, 'payments'),
        reports: at(shop, 'reports'),
        reviews: at(shop, 'reviews'),
        cases: at(shop, 'cases'),
        case: at(shop, `cases/${caseId}`),
        policy: at(shop, 'rules'),
      }),
    ]);
  });
  test(`layout and accessibility, running Kramik, ${lang}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const complaint = await db.complaint.findFirst({ orderBy: { createdAt: 'desc' } });
    const [one, two, three] = await Promise.all([
      as(browser, ADMIN, '/admin'),
      as(browser, SUPPORT, '/admin'),
      as(browser, FINANCE, '/admin'),
    ]);
    if (lang === 'hi') for (const p of [one, two, three]) await setHindi(p);
    await Promise.all([
      checkLayout(one, lang, 'admin', {
        overview: '/admin/overview',
        bookings: '/admin/bookings',
        health: '/admin/health',
        'no-access': '/admin/finance',
        settings: '/admin/settings',
      }),
      checkLayout(two, lang, 'support', {
        customers: '/admin/customers',
        cases: '/admin/cases',
        reviews: '/admin/reviews?scope=all',
        ...(complaint ? { case: `/admin/cases/${complaint.id}` } : {}),
      }),
    ]);
    await checkLayout(three, lang, 'finance', { money: '/admin/finance' });
  });
}
