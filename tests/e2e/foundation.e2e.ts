import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const OWNER = '9000000002';
const CUSTOMER = '9000000001';
const ADMIN = '9000000005';

async function signIn(page: Page, phone: string, next = '') {
  await page.goto(`/auth${next && `?next=${encodeURIComponent(next)}`}`);
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code').fill(await page.getByTestId('dev-code').innerText());
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await page.waitForURL((u) => u.pathname !== '/auth');
}
const setHindi = (page: Page) =>
  page.context().addCookies([{ name: 'kramik_lang', value: 'hi', url: 'http://localhost:3100' }]);

test('home lists categories from the database', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Less waiting. More living.');
  await expect(page.getByRole('region', { name: 'Services' }).getByRole('listitem')).toHaveCount(5);
  await expect(page.getByText('Example, not a live queue')).toBeVisible();
});

test('sign-in, profile save that survives reload, sign-out', async ({ page }) => {
  await signIn(page, `98${Date.now().toString().slice(-8)}`);
  await expect(page).toHaveURL('/account');
  await page.getByLabel('Name').fill('Asha Test');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Name')).toHaveValue('Asha Test');
  await expect(page.getByText('This device')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/');
  await page.goto('/account');
  await expect(page.getByText('Sign in to see this page')).toBeVisible();
});

test('invalid number and wrong code are explained', async ({ page }) => {
  await page.goto('/auth');
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('Mobile number')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Mobile number').fill('9811111111');
  await page.getByRole('button', { name: 'Send code' }).click();
  const real = await page.getByTestId('dev-code').innerText();
  await page.getByLabel('6-digit code').fill(real === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await expect(page.locator('main').getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/auth/);
});

test('roles only reach their own pages', async ({ browser }) => {
  const owner = await (await browser.newContext()).newPage();
  await signIn(owner, OWNER, '/provider');
  await expect(owner.locator('main').getByRole('listitem').first()).toBeVisible();
  await owner.goto('/admin');
  await expect(owner.getByText('Your role does not include this page.')).toBeVisible();

  const customer = await (await browser.newContext()).newPage();
  await signIn(customer, CUSTOMER, '/provider');
  await expect(customer.getByText('You are not a member of any business yet.')).toBeVisible();

  const admin = await (await browser.newContext()).newPage();
  await signIn(admin, ADMIN, '/admin');
  await expect(admin.getByRole('row').nth(1)).toBeVisible();
});

test('sign-in never redirects to another site', async ({ page }) => {
  await signIn(page, '9822222222', '//evil.example');
  await expect(page).toHaveURL('http://localhost:3100/account');
});

test('an unreachable API shows a retry, not a signed-out page', async ({ page }) => {
  await page.route('**/api/v1/**', (r) => r.abort());
  await page.goto('/account');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Sign in to see this page')).toHaveCount(0);
});

const WIDTHS = [1440, 1280, 768, 390, 360];
/** Loads each page once and resizes it: overflow, accessibility and a screenshot at every width. */
async function checkLayout(page: Page, lang: string, who: string, paths: string[]) {
  for (const path of paths) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 700 ? 800 : 900 });
      const at = `${path} ${lang} ${width}px`;
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        `${at} overflow`,
      ).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${at} ${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
      await page.screenshot({
        path: `test-results/screens/${who}${path.replace('/', '-')}-${lang}-${width}.png`,
        fullPage: true,
      });
    }
  }
}
for (const lang of ['en', 'hi']) {
  test(`layout and accessibility, signed out, ${lang}`, async ({ page }) => {
    test.setTimeout(150_000);
    if (lang === 'hi') await setHindi(page);
    await checkLayout(page, lang, 'guest', ['/', '/auth', '/account', '/missing-page']);
  });
  test(`layout and accessibility, signed in, ${lang}`, async ({ browser }) => {
    test.setTimeout(150_000);
    for (const [who, phone, path] of [
      ['owner', OWNER, '/provider'],
      ['admin', ADMIN, '/admin'],
      ['customer', CUSTOMER, '/account'],
    ] as const) {
      const page = await (await browser.newContext()).newPage();
      await signIn(page, phone, path);
      if (lang === 'hi') await setHindi(page);
      await checkLayout(page, lang, who, [path]);
      await page.context().close();
    }
  });
}
