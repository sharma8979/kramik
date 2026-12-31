import '../env';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { createDb } from '@kramik/server';
import { makeShop, RULES, type Shop } from '../integration/shop';
import { as, checkLayout, newPhone, noOverflow, setHindi } from './helpers';

const db = createDb(process.env.DATABASE_URL!);
test.afterAll(() => db.$disconnect());
const phoneSize = { width: 390, height: 800 };
const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' }).click();
const pick = (page: Page, name: string | RegExp) => page.getByRole('radio', { name }).check();

/** Each test has its own shop, so tests running side by side never share a queue. */
async function openShop(browser: Browser, o: Parameters<typeof makeShop>[1] = {}) {
  const shop = await makeShop(db, o);
  const { phone } = await db.user.findUniqueOrThrow({ where: { id: shop.ownerId } });
  const owner = await as(browser, phone!.replace('+91', ''), queue(shop));
  await expect(owner.getByRole('heading', { name: 'Today' })).toBeVisible();
  return { shop, owner };
}
const queue = (s: Shop) => `/provider/branches/${s.branchId}/queue`;
const visitor = async (browser: Browser) => {
  const page = await (await browser.newContext({ viewport: phoneSize })).newPage();
  return page;
};
async function verify(page: Page, phone: string) {
  await page.getByLabel('Mobile number').fill(phone);
  await press(page, 'Send code');
  await page.getByLabel('6-digit code').fill(await page.getByTestId('dev-code').innerText());
  await press(page, 'Verify and continue');
}
const reviewing = (page: Page) =>
  expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible();
async function confirm(page: Page) {
  await reviewing(page);
  await press(page, 'Confirm booking');
  await page.waitForURL(/\/confirmation$/);
}
/** Joins the live queue as someone new, and ends on the live page. */
async function join(browser: Browser, shop: Shop, service = 'cut') {
  const page = await visitor(browser);
  await page.goto(`/book/${shop.branchId}?services=${shop.services[service]}&step=time`);
  await pick(page, /Join the queue now/);
  await press(page, 'Continue');
  await verify(page, newPhone());
  await confirm(page);
  await page.getByRole('link', { name: 'Follow your turn' }).click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  return page;
}
const slots = (page: Page) =>
  page.getByRole('group', { name: /Morning|Afternoon|Evening/ }).getByRole('radio');
/** Books an appointment tomorrow as a signed-in customer. `n` picks a different time. */
async function appointment(page: Page, shop: Shop, n = 0) {
  await page.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
  await pick(page, /Choose a time/);
  await pick(page, 'Tomorrow');
  await slots(page).nth(n).check();
  await press(page, 'Continue');
}

test('a guest joins from a phone, is called live, and the shop sees it', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser, { staff: [['cut', 'beard'], ['cut']] });
  const page = await visitor(browser);
  const sockets: string[] = [];
  page.on('websocket', (w) => w.on('framereceived', () => sockets.push(w.url())));
  await page.goto(`/businesses/${shop.businessId}`);
  await page.getByRole('main').getByRole('link', { name: 'Book', exact: true }).click();

  await page.getByRole('checkbox', { name: /cut/ }).check();
  await page.getByRole('checkbox', { name: /beard/ }).check();
  // Only someone who does both can be chosen.
  await expect(page.getByRole('radio', { name: 'Pro 1' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Pro 2' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: /beard/ }).uncheck();
  await pick(page, 'Pro 2');
  await page.getByRole('checkbox', { name: /beard/ }).check();
  await expect(page.getByText('Pro 2 does not do all of these services. Choose again.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await pick(page, 'Pro 1');
  await noOverflow(page, 'services');
  await press(page, 'Continue');
  await expect(page.getByRole('radio', { name: /Join the queue now.*0 ahead of you/ })).toBeVisible();
  await pick(page, /Join the queue now/);
  await noOverflow(page, 'time');
  await press(page, 'Continue');
  const phone = newPhone();
  await verify(page, phone);
  await reviewing(page);
  await expect(page.getByText(/This price is kept for 2:\d\d/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText('₹230');
  await noOverflow(page, 'review');
  // A reload must not lose the choice or the price.
  await page.reload();
  await confirm(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You are in the queue');
  await page.getByRole('link', { name: 'Follow your turn' }).click();
  const turn = page.getByRole('region', { name: 'Your token' });
  await expect(turn).toContainText('Almost your turn');
  await expect(turn.getByText('Live', { exact: true })).toBeVisible();
  expect(sockets.some((u) => u.includes('/api/v1/realtime'))).toBe(true);

  // The board shows only the end of the number, and one press calls the next customer.
  await expect(owner.getByRole('article')).toContainText(`•••• ${phone.slice(-4)}`);
  await expect(owner.locator('main')).not.toContainText(phone);
  await press(owner, 'Call token 1');
  await expect(turn).toContainText('It is your turn');
  await expect(turn).toContainText(/\d:\d\d left/);
  await expect(page).toHaveTitle(/It is your turn/);
  await expect(owner.getByText(/The customer saw the call/)).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Did not come: Token 1' })).toBeDisabled();
  await press(owner, 'Arrived: Token 1');
  await expect(turn).toContainText('The shop knows you are here.');
  await expect(owner.getByText('Starting and finishing a service come in the next version.')).toBeVisible();

  // No account was made, but the same browser still finds the booking.
  await page.goto('/bookings');
  await expect(page.getByRole('article')).toContainText('Called');
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Your booking' })).toContainText('Token 1');
});

test('an appointment for a family member can be shared, moved and cancelled', async ({ browser }) => {
  test.setTimeout(120_000);
  const shop = await makeShop(db);
  const page = await as(browser, newPhone(), '/account');
  await appointment(page, shop, 2);
  await reviewing(page);
  await expect(page.getByText(/This time is held for you for \d:\d\d/)).toBeVisible();
  await pick(page, 'Someone else');
  await page.getByRole('textbox', { name: 'Their name' }).fill('Meera Devi');
  await page.getByLabel('Relationship').selectOption('PARENT');
  await press(page, 'Confirm booking');
  await expect(page.getByText('Confirm that they agreed')).toBeVisible();
  await page.getByRole('checkbox', { name: /They agreed/ }).check();
  await press(page, 'Confirm booking');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your time is booked');

  const file = page.waitForEvent('download');
  await press(page, 'Add to calendar');
  expect((await file).suggestedFilename()).toMatch(/\.ics$/);
  await page.getByRole('link', { name: 'Follow your turn' }).click();
  await expect(page.getByText('Meera Devi')).toBeVisible();
  const turn = page.getByRole('region', { name: 'Your token' });
  await expect(turn).toContainText('Booked for Tomorrow');

  await press(page, 'Share');
  await press(page, 'Create a link');
  const link = await page.getByLabel('Link').inputValue();
  const friend = await visitor(browser);
  await friend.goto(link);
  await expect(friend.getByRole('region', { name: 'Token' })).toContainText('Booked for Tomorrow');
  await expect(friend.locator('main')).not.toContainText('Meera');
  await expect(friend.locator('main')).not.toContainText('cut');
  await press(page, 'Close');

  const before = await turn.getByText(/Booked for/).innerText();
  await press(page, 'Change time');
  await slots(page).nth(6).check();
  await press(page, /^Move to Tomorrow/);
  await expect(turn).not.toContainText(before);
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Time changed by you');
  // The friend's page follows without a reload.
  await expect(friend.locator('main')).not.toContainText(before);

  await press(page, 'Share');
  await press(page, 'Stop sharing');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await friend.reload();
  await expect(friend.getByRole('heading', { name: 'This link has ended' })).toBeVisible();

  await press(page, 'Cancel booking');
  await expect(page.getByText('There is no charge. You lose your place.')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(turn).toContainText('This booking was cancelled.');
  await page.goto('/bookings');
  await expect(page.getByText('You have no active bookings.')).toBeVisible();
  await page.getByRole('link', { name: 'Past' }).click();
  await page.getByRole('article').getByRole('link').click();
  await page.getByRole('link', { name: 'Book again' }).click();
  await expect(page.getByRole('checkbox', { name: /cut/ })).toBeChecked();
  await page.goto('/account');
  await expect(page.getByRole('region', { name: 'People you book for' })).toContainText('Meera Devi');
  await press(page, 'Remove: Meera Devi');
  await expect(page.getByText('When you book for someone else, you can save them here.')).toBeVisible();
});

test('two people want the same time: the second is told and can choose again', async ({ browser }) => {
  test.setTimeout(120_000);
  const shop = await makeShop(db);
  const [a, b] = await Promise.all([
    as(browser, newPhone(), '/account'),
    as(browser, newPhone(), '/account'),
  ]);
  for (const p of [a, b]) {
    await p.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
    await pick(p, /Choose a time/);
    await pick(p, 'Tomorrow');
    await slots(p).nth(4).check();
  }
  await press(a, 'Continue');
  await reviewing(a);
  await press(b, 'Continue');
  await expect(b.getByText('This time is no longer free. Please choose another.')).toBeVisible();
  await slots(b).nth(12).check();
  await press(b, 'Continue');
  await confirm(b);
  await confirm(a);
});

test('a hold that runs out is explained and can be taken again', async ({ browser }) => {
  const shop = await makeShop(db, { rules: { holdSeconds: 3 } });
  const page = await as(browser, newPhone(), '/account');
  await appointment(page, shop);
  await expect(page.getByRole('heading', { name: 'The reserved time has ended.' })).toBeVisible();
  expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(0);
  // The usual time from here on: a slow computer may need more than 3 seconds to confirm.
  await db.policyVersion.updateMany({ where: { branchId: shop.branchId }, data: { rules: RULES } });
  await press(page, 'Try the same choice again');
  await confirm(page);
});

test('a lost answer never books twice', async ({ browser }) => {
  const shop = await makeShop(db);
  const page = await as(browser, newPhone(), '/account');
  await appointment(page, shop);
  await reviewing(page);
  let lost = true;
  await page.route('**/api/v1/bookings', async (r) => {
    if (!lost) return r.continue();
    lost = false;
    await r.fetch(); // the server books it, then the connection drops
    await r.abort();
  });
  await press(page, 'Confirm booking');
  await expect(page.getByText(/you will not be booked twice/)).toBeVisible();
  await press(page, 'Confirm booking');
  await page.waitForURL(/\/confirmation$/);
  expect(await db.booking.count({ where: { branchId: shop.branchId } })).toBe(1);
});

test('running late: the customer sees the new place first, then moves back', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop } = await openShop(browser);
  await join(browser, shop, 'colour');
  const late = await join(browser, shop, 'beard');
  await join(browser, shop, 'beard');
  const turn = late.getByRole('region', { name: 'Your token' });
  await expect(turn).toContainText(/People ahead1/);
  await press(late, 'I am running late');
  // Ready in 20 minutes is still before their turn, so it is not offered.
  await expect(late.getByRole('radio', { name: /In 90 min.*2 ahead of you/ })).toBeVisible();
  await expect(late.getByRole('radio', { name: /In 20 min/ })).toHaveCount(0);
  await pick(late, /In 90 min/);
  await press(late, 'Move back');
  await expect(turn).toContainText(/People ahead2/);
  await expect(turn).toContainText(/The shop will not call you before/);
});

test('an earlier time is offered live and only moves when accepted', async ({ browser }) => {
  test.setTimeout(120_000);
  const shop = await makeShop(db);
  const [first, second] = await Promise.all([
    as(browser, newPhone(), '/account'),
    as(browser, newPhone(), '/account'),
  ]);
  for (const [p, n] of [
    [first, 0],
    [second, 6],
  ] as const) {
    await p.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
    await pick(p, /Choose a time/);
    await slots(p).nth(n).check();
    await press(p, 'Continue');
    await confirm(p);
    await p.getByRole('link', { name: 'Follow your turn' }).click();
  }
  await press(second, 'Tell me if an earlier time opens today');
  await expect(second.getByText('We are watching for an earlier time today.')).toBeVisible();
  const turn = second.getByRole('region', { name: 'Your token' });
  const mine = await turn.getByText(/Booked for/).innerText();
  await press(first, 'Cancel booking');
  await first.getByRole('dialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(second.getByRole('heading', { name: /An earlier time is free/ })).toBeVisible();
  await expect(turn).toContainText(mine);
  await press(second, /^Take /);
  await expect(turn).not.toContainText(mine);
  await expect(second.getByRole('region', { name: 'History' })).toContainText('Time changed by you');
});

test('a walk-in gets a token and takes it over by scanning', async ({ browser }) => {
  const { owner } = await openShop(browser);
  await press(owner, 'Add a walk-in');
  await owner.getByRole('dialog').getByRole('checkbox', { name: /cut/ }).check();
  await owner.getByLabel(/Name or note/).fill('Red shirt');
  await press(owner, 'Add');
  await expect(owner.getByRole('dialog')).toContainText('Token 1');
  const link = await owner.getByLabel('Link').inputValue();
  await press(owner, 'Done');
  await expect(owner.getByRole('article')).toContainText('Red S.');

  const page = await visitor(browser);
  await page.goto(link);
  await expect(page.getByRole('region', { name: 'Token' })).toContainText('1');
  await verify(page, newPhone());
  await page.waitForURL(/\/bookings\/[^/]+$/);
  await expect(page.getByRole('region', { name: 'Your token' })).toBeVisible();
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Is this your booking?' })).toHaveCount(0);
});

test('the shop pauses, cancels, and marks a missed turn', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser);
  await press(owner, 'Pause new bookings');
  await expect(owner.getByText('New bookings are paused. Current bookings are not affected.')).toBeVisible();
  const page = await visitor(browser);
  await page.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
  await expect(page.getByText('The shop has paused new bookings for now.').first()).toBeVisible();
  await expect(page.getByRole('radio', { name: /Join the queue now/ })).toBeDisabled();
  await press(owner, 'Take new bookings');
  await expect(owner.getByRole('button', { name: 'Pause new bookings' })).toBeVisible();

  const one = await join(browser, shop);
  await expect(owner.getByRole('article')).toHaveCount(1);
  await press(owner, 'More: Token 1');
  await press(owner, 'Cancel booking');
  await owner.getByLabel('Reason').fill('Power cut');
  await press(owner, 'Cancel booking');
  await expect(one.getByText('Reason: Power cut')).toBeVisible();

  const two = await join(browser, shop);
  await press(owner, 'Call token 2');
  await expect(two.getByRole('region', { name: 'Your token' })).toContainText('It is your turn');
  await db.booking.updateMany({
    where: { branchId: shop.branchId, status: 'CALLED' },
    data: { calledAt: new Date(Date.now() - 600_000), graceDeadline: new Date(Date.now() - 1000) },
  });
  // Either the member of staff or the automatic rule may be first; the customer sees one clear result.
  await expect(two.getByText('The shop called you, but you did not arrive in time.')).toBeVisible();
  await expect(owner.getByText('0 completed, 1 cancelled, 1 missed')).toBeVisible();
});

test('losing the connection is shown and recovers', async ({ browser }) => {
  const { shop } = await openShop(browser);
  const page = await join(browser, shop);
  await page.context().setOffline(true);
  await expect(page.getByText(/You are offline/)).toBeVisible();
  await expect(page.getByText('Reconnecting. We check every few seconds.').first()).toBeVisible({
    timeout: 40_000,
  });
  await page.context().setOffline(false);
  await expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 30_000 });
});

test('guest bookings move into the account of the same number', async ({ browser }) => {
  const { shop } = await openShop(browser);
  const phone = newPhone();
  const page = await visitor(browser);
  await page.goto(`/book/${shop.branchId}?services=${shop.services.beard}&step=time`);
  await pick(page, /Join the queue now/);
  await press(page, 'Continue');
  await verify(page, phone);
  await confirm(page);
  const mine = await as(browser, phone, '/bookings');
  await expect(mine.getByText('Bookings made with this number without signing in: 1')).toBeVisible();
  await press(mine, 'Add them to my account');
  await expect(mine.getByRole('article')).toContainText('Test Salon');
});

test('a professional sees only their own customers and cannot run the queue', async ({ browser }) => {
  const { shop, owner } = await openShop(browser, { staff: [['cut'], ['cut']] });
  const user = await db.user.create({ data: { phone: `+91${newPhone()}`, name: 'Second Pro' } });
  const role = await db.role.findUniqueOrThrow({ where: { key: 'professional' } });
  const m = await db.membership.create({
    data: { userId: user.id, roleId: role.id, businessId: shop.businessId, branchId: shop.branchId },
  });
  await db.staff.update({ where: { id: shop.staff[1]!.id }, data: { membershipId: m.id } });
  for (const [i, name] of ['For One', 'For Two'].entries()) {
    await press(owner, 'Add a walk-in');
    await owner.getByRole('dialog').getByRole('checkbox', { name: /cut/ }).check();
    await owner.getByRole('dialog').getByLabel('With').selectOption(shop.staff[i]!.id);
    await owner.getByLabel(/Name or note/).fill(name);
    await press(owner, 'Add');
    await press(owner, 'Done');
  }
  await expect(owner.getByRole('article')).toHaveCount(2);
  const pro = await as(browser, user.phone!.replace('+91', ''), queue(shop));
  await expect(pro.getByRole('article')).toHaveCount(1);
  await expect(pro.getByRole('article')).toContainText('For T.');
  await expect(pro.getByText(/Reception runs the queue/)).toBeVisible();
  await expect(pro.getByRole('button', { name: /Call|More|walk-in/ })).toHaveCount(0);
});

for (const lang of ['en', 'hi']) {
  test(`layout and accessibility, booking pages, ${lang}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const { shop, owner } = await openShop(browser, { staff: [['cut', 'beard'], ['cut']] });
    const page = await join(browser, shop);
    const booking = new URL(page.url()).pathname;
    await press(page, 'Share');
    await press(page, 'Create a link');
    const link = new URL(await page.getByLabel('Link').inputValue()).pathname;
    await press(page, 'Close');
    await page.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
    await pick(page, /Choose a time/);
    await pick(page, 'Tomorrow');
    await slots(page).first().check();
    await press(page, 'Continue');
    await reviewing(page);
    const review = new URL(page.url());
    if (lang === 'hi') {
      await setHindi(page);
      await setHindi(owner);
    }
    const time = `/book/${shop.branchId}?services=${shop.services.cut}&step=time&mode=FIXED`;
    await Promise.all([
      checkLayout(page, lang, 'booking', {
        review: review.pathname + review.search,
        services: `/book/${shop.branchId}?services=${shop.services.cut}`,
        time,
        live: booking,
        confirmation: `${booking}/confirmation`,
        list: '/bookings',
        shared: link,
      }),
      checkLayout(owner, lang, 'shop', {
        queue: queue(shop),
        calendar: `/provider/branches/${shop.branchId}/calendar`,
        poster: `/provider/branches/${shop.branchId}/poster`,
      }),
    ]);
  });
}
