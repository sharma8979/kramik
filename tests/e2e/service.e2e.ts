import { expect, type Page } from '@playwright/test';
import { arrivalCode, loadConfig } from '@kramik/server';
import { addMember, dropOffCategory, type Shop } from '../integration/shop';
import { as, checkLayout, newPhone, setHindi, test } from './helpers';
import { confirm, db, join, openShop, pick, press, verify, visitor } from './shop-pages';

test.afterAll(() => db.$disconnect());
/** Where every test shop is. */
const AT_SHOP = { permissions: ['geolocation'], geolocation: { latitude: 28.6, longitude: 77.2 } };
const scan = (shop: Shop) => arrivalCode(loadConfig(), shop.branchId, new Date()).path;
const turnOf = (page: Page) => page.getByRole('region', { name: 'Your token' });
const pinOf = async (page: Page) => (await page.getByTestId('pin').innerText()).trim();
const other = (pin: string) => (pin === '111111' ? '222222' : '111111');
/** Called and arrived, so the PIN shows. */
async function bringIn(owner: Page, page: Page, token = 1) {
  await press(owner, `Call token ${token}`);
  await press(owner, `Arrived: Token ${token}`);
  await expect(page.getByTestId('pin')).toBeVisible();
}

test('a visit from arriving to finished, on both screens', async ({ browser }) => {
  test.setTimeout(150_000);
  const { shop, owner } = await openShop(browser);
  const page = await join(browser, shop, 'cut', AT_SHOP);
  await expect(page.getByTestId('pin')).toHaveCount(0);
  await press(page, 'I am here');
  await expect(turnOf(page)).toContainText('The shop knows you are here.');
  await expect(owner.getByRole('article')).toContainText('Arrived');
  // Arriving does not call anyone, so there is still no PIN.
  await expect(page.getByTestId('pin')).toHaveCount(0);
  await press(owner, 'Call token 1');
  const pin = await pinOf(page);
  expect(pin).toMatch(/^\d{6}$/);
  await expect(owner.locator('body')).not.toContainText(pin);

  await press(owner, 'Start: Token 1');
  const dialog = owner.getByRole('dialog');
  await dialog.getByLabel('6-digit PIN').fill(other(pin));
  await press(owner, 'Start');
  await expect(dialog.getByText('This PIN is not right. Check the digits with the customer.')).toBeVisible();
  await dialog.getByLabel('6-digit PIN').fill(pin);
  await press(owner, 'Start');
  await expect(dialog).toHaveCount(0);
  await expect(turnOf(page)).toContainText(/Started at/);
  await expect(page.getByTestId('pin')).toHaveCount(0);

  await press(owner, 'Finish: Token 1');
  await expect(owner.getByRole('dialog').getByLabel(/Final price/)).toHaveValue('150');
  await press(owner, 'Finish');
  // Taking the money is offered at once, and can wait.
  await expect(owner.getByRole('dialog', { name: 'Payment for token 1' })).toBeVisible();
  await press(owner, 'Later');
  await expect(owner.getByText('1 completed, 0 cancelled, 0 missed')).toBeVisible();
  await expect(turnOf(page)).toContainText(/Finished at/);
  await expect(page.getByText('Final price')).toBeVisible();
  await expect(owner.getByRole('region', { name: 'Latest activity' })).toContainText('Service completed');

  // Everything that happened is in the inbox, and the bell counts it down.
  await page.getByRole('link', { name: /^Messages, \d unread$/ }).click();
  await expect(page.getByRole('article').first()).toContainText('All done');
  await expect(page.getByRole('article').filter({ hasText: 'It is your turn' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(pin);
  await press(page, 'Mark all as read');
  await expect(page.getByRole('link', { name: 'Messages', exact: true })).toBeVisible();
});

test('scanning the code in the shop checks in the right booking, or offers the queue', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser);
  await press(owner, 'Arrival code');
  await expect(owner.getByRole('dialog').getByRole('img', { name: 'Arrival code' })).toBeVisible();
  await press(owner, 'Close');
  const page = await join(browser, shop);
  await page.goto(scan(shop));
  await press(page, 'I am here: token 1');
  await expect(page.getByRole('heading', { name: 'You are checked in' })).toBeVisible();
  await expect(owner.getByRole('article')).toContainText('Arrived');
  // A photo of an old code does not work, and says what to do.
  const late = await join(browser, shop);
  await late.goto(`/check-in/${shop.branchId}?c=aaaaaaaaaaaaaaaa`);
  await press(late, 'I am here: token 2');
  await expect(late.getByText('This code has changed. Please scan the one on the screen now.')).toBeVisible();
  // Someone without a booking first says who they are, then can join.
  const walker = await visitor(browser);
  await walker.goto(scan(shop));
  await verify(walker, newPhone());
  await expect(walker.getByText('You have no booking here today that needs a check-in.')).toBeVisible();
  await walker.getByRole('link', { name: 'Join the queue here' }).click();
  await expect(walker.getByRole('checkbox', { name: /cut/ })).toBeVisible();
});

test('starting without the PIN needs a reason, and the customer is told', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser);
  const page = await join(browser, shop);
  await bringIn(owner, page);
  await press(owner, 'Start: Token 1');
  await press(owner, 'Start without PIN');
  await expect(owner.getByRole('button', { name: 'Start', exact: true })).toBeDisabled();
  await pick(owner, 'Their phone or page is not working');
  await owner.getByLabel(/What happened/).fill('Battery is empty');
  await press(owner, 'Start');
  await expect(owner.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(/started without your PIN: phone or page is not working/)).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Battery');
});

test('a professional starts and finishes their own customer', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser);
  const { phone } = await db.user.findUniqueOrThrow({
    where: { id: await addMember(db, shop, 'professional', 0) },
  });
  const page = await join(browser, shop);
  await bringIn(owner, page);
  const pro = await as(browser, phone!.replace('+91', ''), `/provider/branches/${shop.branchId}/queue`);
  await press(pro, 'Start: Token 1');
  await pro.getByLabel('6-digit PIN').fill(await pinOf(page));
  await press(pro, 'Start');
  await press(pro, 'Finish: Token 1');
  await press(pro, 'Finish');
  await expect(turnOf(page)).toContainText(/Finished at/);
});

test('messages reach a device that asked for them, and stop when it is turned off', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser);
  const page = await join(browser, shop);
  const live = page.url();
  await page.goto('/notifications');
  await pick(page, 'At the times I choose');
  await page.getByRole('checkbox', { name: '30 minutes before' }).check();
  await expect(page.getByRole('checkbox', { name: '15 minutes before' })).toBeChecked();
  await press(page, 'Turn on for this device');
  await expect(page.getByText('On for this device', { exact: true })).toBeVisible();
  await press(owner, 'Call token 1');
  const box = await visitor(browser);
  await box.goto('/dev/messages');
  await expect(box.getByRole('listitem').filter({ hasText: 'It is your turn' }).first()).toBeVisible();
  await expect(page.getByRole('article').first()).toContainText('Also sent to your device');
  await press(page, 'Turn off for this device');
  await expect(page.getByRole('button', { name: 'Turn on for this device' })).toBeVisible();
  await page.goto(live);
  await expect(turnOf(page)).toContainText('It is your turn');
});

test('the screen in the shop follows the queue and never says who it is', async ({ browser }) => {
  test.setTimeout(120_000);
  const { shop, owner } = await openShop(browser);
  await owner.goto(`/provider/branches/${shop.branchId}/poster`);
  await press(owner, 'Make a link');
  const url = await owner.getByLabel('Link').inputValue();
  const tv = await visitor(browser, { viewport: { width: 1920, height: 1080 } });
  await tv.goto(url);
  await expect(tv.getByText('Nobody is waiting.')).toBeVisible();
  const page = await join(browser, shop);
  await expect(tv.getByRole('region', { name: 'Next' })).toContainText('1');
  await owner.goto(`/provider/branches/${shop.branchId}/queue`);
  await press(owner, 'Call token 1');
  const now = tv.getByRole('region', { name: 'Now serving' });
  await expect(now).toContainText('Please come in');
  await expect(now).toContainText('Pro 1');
  await expect(tv.getByRole('img', { name: 'Arrival code' })).toBeVisible();
  await expect(tv.locator('body')).not.toContainText(/••••|cut/);
  await expect(tv.getByRole('banner').getByRole('link')).toHaveCount(0);
  await owner.goto(`/provider/branches/${shop.branchId}/poster`);
  await press(owner, 'Turn the screen off');
  await expect(tv.getByRole('heading', { name: 'This screen is turned off' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(turnOf(page)).toBeVisible();
});

test('something left for work: booked, priced, agreed, finished and collected', async ({ browser }) => {
  test.setTimeout(180_000);
  const { shop, owner } = await openShop(browser, {
    categoryId: await dropOffCategory(db),
    rules: { bookingModes: ['LIVE_QUEUE', 'FIXED', 'DROP_OFF'] },
    versions: { cut: { pricingMode: 'QUOTE', priceMinor: 0 } },
  });
  const page = await visitor(browser);
  await page.goto(`/book/${shop.branchId}?services=${shop.services.cut}&step=time`);
  await pick(page, /Drop it off/);
  await pick(page, /^Today/);
  await press(page, 'Continue');
  await verify(page, newPhone());
  await confirm(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your drop-off is booked');
  await page.getByRole('link', { name: 'Follow your turn' }).click();
  const mine = page.locator('main');
  await expect(mine).toContainText('Bring it to the shop.');

  await owner.getByRole('link', { name: 'Drop-offs' }).click();
  const act = async (name: string, fill?: () => Promise<void>) => {
    await press(owner, `${name}: Job 1`);
    await fill?.();
    await owner.getByRole('dialog').getByRole('button', { name, exact: true }).click();
  };
  const step = async (name: string, fill?: () => Promise<void>) => {
    await act(name, fill);
    await expect(owner.getByRole('dialog')).toHaveCount(0);
  };
  await step('Received');
  await expect(mine).toContainText('Received');
  await step('Send a price', async () => {
    await owner.getByLabel('Full price in rupees').fill('950');
    await owner.getByLabel('What it covers').fill('Brake pads and labour');
  });
  await expect(owner.getByRole('button', { name: /^Start work/ })).toHaveCount(0);
  await expect(mine).toContainText('Brake pads and labour');
  await press(page, 'Agree to ₹950');
  await expect(owner.getByText('Price agreed')).toBeVisible();
  await step('Start work');
  await step('Ready');
  await expect(mine).toContainText('Ready to collect');
  const pin = await pinOf(page);
  await act('Hand over', () => owner.getByLabel('6-digit PIN').fill(pin));
  await expect(owner.getByRole('dialog', { name: 'Payment for token 1' })).toContainText('₹950');
  await press(owner, 'Later');
  await expect(mine).toContainText('Collected');
  await expect(mine.getByText('Final price')).toBeVisible();
  await owner.getByRole('radio', { name: 'Finished' }).check();
  await expect(owner.getByRole('article')).toContainText('₹950');
});

for (const lang of ['en', 'hi'])
  test(`layout and accessibility, arrival to finish, ${lang}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const { shop, owner } = await openShop(browser, {
      staff: [['cut'], ['cut']],
      categoryId: await dropOffCategory(db),
      rules: { bookingModes: ['LIVE_QUEUE', 'FIXED', 'DROP_OFF'] },
    });
    const page = await join(browser, shop);
    await bringIn(owner, page);
    await press(owner, 'Add a walk-in');
    await owner.getByRole('dialog').getByRole('checkbox', { name: /cut/ }).check();
    await pick(owner, 'Leave it here for work');
    await press(owner, 'Add');
    await press(owner, 'Done');
    await owner.goto(`/provider/branches/${shop.branchId}/poster`);
    await press(owner, 'Make a link');
    const screen = new URL(await owner.getByLabel('Link').inputValue()).pathname;
    const guest = await visitor(browser);
    if (lang === 'hi') for (const p of [owner, page, guest]) await setHindi(p);
    await Promise.all([
      (async () => {
        await checkLayout(page, lang, 'visit', {
          pin: new URL(page.url()).pathname,
          messages: '/notifications',
          'check-in': scan(shop),
          'drop-off': `/book/${shop.branchId}?services=${shop.services.cut}&step=time&mode=DROP_OFF`,
        });
        await checkLayout(guest, lang, 'visit', { screen, 'dev-messages': '/dev/messages' });
      })(),
      checkLayout(owner, lang, 'shop', {
        serving: `/provider/branches/${shop.branchId}/queue`,
        jobs: `/provider/branches/${shop.branchId}/jobs`,
        screen: `/provider/branches/${shop.branchId}/poster`,
      }),
    ]);
  });
