import { expect, type Page } from '@playwright/test';
import { totpAt, totpStep } from '@kramik/server';
import { seedId } from '../../prisma/seed';
import { testPhone } from '../integration/helpers';
import { as, checkLayout, newPhone, setHindi, signIn, test } from './helpers';
import { confirm, db, openShop, pick, press, visitor } from './shop-pages';

const offlineReady = (page: Page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const kept = async () =>
      (await caches.keys()).some((k) => k.startsWith('kramik-')) && !!(await caches.match('/offline'));
    while (!(await kept()) || !navigator.serviceWorker.controller)
      await new Promise((r) => setTimeout(r, 100));
  });
const stored = (page: Page) => page.evaluate(() => localStorage.getItem('kramik-last-known'));

test.describe('on a phone without a connection', () => {
  test.use({ serviceWorkers: 'allow' });

  test('says so, shows the last known turn, and goes back by itself', async ({ browser }) => {
    test.setTimeout(180_000);
    const { shop } = await openShop(browser);
    const page = await as(
      browser,
      newPhone(),
      `/book/${shop.branchId}?services=${shop.services.cut}&step=time`,
    );
    await pick(page, /Join the queue now/);
    await press(page, 'Continue');
    await confirm(page);
    await page.getByRole('link', { name: 'Follow your turn' }).click();
    await expect(page.getByText('Live', { exact: true })).toBeVisible();
    await offlineReady(page);
    const address = page.url();

    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'No connection' })).toBeVisible();
    const last = page.getByRole('region', { name: 'Last known on this phone' });
    await expect(last).toContainText('Test Salon');
    await expect(last).toContainText('This is not live.');
    // What was booked, and by whom, is not kept on the device.
    const kept = (await stored(page))!;
    expect(kept).not.toMatch(/cut|name|phone|pin/i);
    const caches = await page.evaluate(async () => {
      const names = [];
      for (const k of await window.caches.keys())
        for (const r of await (await window.caches.open(k)).keys()) names.push(new URL(r.url).pathname);
      return names;
    });
    expect(caches.filter((p) => p.startsWith('/api/') || p.startsWith('/bookings'))).toEqual([]);

    await page.context().setOffline(false);
    await page.waitForURL(address);
    await expect(page.getByText('Live', { exact: true })).toBeVisible();

    await page.goto('/account');
    await press(page, 'Sign out');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect.poll(() => stored(page)).toBeNull();
  });

  test('keeps the offline page in the chosen language', async ({ page }) => {
    await page.goto('/');
    await offlineReady(page);
    await page.getByLabel('Language').selectOption('hi');
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect
      .poll(() =>
        page.evaluate(async () => (await (await caches.match('/offline'))!.text()).includes('lang="hi"')),
      )
      .toBe(true);
    await page.context().setOffline(true);
    await page.goto('/explore');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('कनेक्शन नहीं है');
  });
});

test('can be installed, and offers it only where that works', async ({ page, request }) => {
  const manifest = (await (await request.get('/manifest.webmanifest')).json()) as {
    icons: { src: string; sizes: string; purpose?: string }[];
    start_url: string;
    display: string;
  };
  expect(manifest).toMatchObject({ start_url: '/', display: 'standalone' });
  expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  for (const i of manifest.icons) expect((await request.get(i.src)).status()).toBe(200);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Places to explore' })).toBeVisible();
  const note = page.getByRole('region', { name: 'Keep Kramik on your phone' });
  await page.evaluate(() => {
    const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => void ((window as unknown as { asked: boolean }).asked = true),
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    window.dispatchEvent(e);
  });
  await note.getByRole('button', { name: 'Install' }).click();
  expect(await page.evaluate(() => (window as unknown as { asked?: boolean }).asked)).toBe(true);
});

test('results on the map, a place chosen on the map, and a free day', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/explore');
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await expect(page).toHaveURL(/view=map/);
  const map = page.getByRole('group', { name: 'Map of the results' });
  await expect(map.getByRole('link').first()).toBeVisible();
  // The same numbers stand in the list, so nobody needs the picture.
  const first = await page.locator('main').getByRole('article').first().getByRole('heading').innerText();
  await expect(map.getByRole('link', { name: first.replace(/\s+/g, ' '), exact: true })).toHaveCount(1);

  await page.getByRole('button', { name: /Choose a location/ }).click();
  await press(page, 'Choose on the map');
  const picker = page.getByRole('application', { name: 'Choose on the map' });
  await expect(page.getByRole('button', { name: 'Search from here' })).toBeDisabled();
  await picker.focus();
  await page.keyboard.press('ArrowUp');
  await press(page, 'Search from here');
  await expect(page.getByRole('button', { name: /Choose a location/ })).toContainText('Place on the map');
  await page.getByLabel('Sort by').selectOption('earliest');
  await expect(page).toHaveURL(/sort=earliest/);
  const day = new Date(Date.now() + 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10);
  await page.getByLabel('Appointment free on').fill(day);
  await page.getByLabel('Time of day').selectOption('AFTERNOON');
  await expect(page).toHaveURL(new RegExp(`date=${day}&part=AFTERNOON`));
  await expect(page.locator('main').getByRole('article').first()).toContainText(
    /First free appointment: .*pm/,
  );
});

test('an administrator sets up the second step and needs it at the next sign-in', async ({ browser }) => {
  test.setTimeout(120_000);
  const phone = testPhone();
  const user = await db.user.create({ data: { phone, name: 'Second Step' } });
  await db.membership.create({ data: { userId: user.id, roleId: seedId('role:platform_admin') } });
  const page = await as(browser, phone.slice(3), '/account');
  await press(page, 'Set up an authenticator app');
  const secret = (await page.getByText(/^[A-Z2-7]{32}$/).innerText()).trim();
  const step = totpStep();
  await page.getByLabel('6-digit code from the app').fill(totpAt(secret, step));
  await press(page, 'Finish set-up');
  await expect(page.getByText('On. We ask for a code')).toBeVisible();

  const later = await visitor(browser);
  await signIn(later, phone.slice(3), '/admin/overview');
  await expect(later.getByRole('heading', { name: 'Second sign-in step' })).toBeVisible();
  await later.getByLabel('6-digit code from the app').fill(totpAt(secret, step + 1));
  await press(later, 'Continue');
  await expect(later.getByRole('heading', { name: 'Overview' })).toBeVisible();
});

for (const lang of ['en', 'hi'])
  test(`layout and accessibility, information pages and map, ${lang}`, async ({ page }) => {
    test.setTimeout(300_000);
    if (lang === 'hi') await setHindi(page);
    await checkLayout(page, lang, 'info', {
      about: '/about',
      'for-businesses': '/for-businesses',
      terms: '/terms',
      privacy: '/privacy',
      offline: '/offline',
      map: '/explore?view=map',
    });
  });
