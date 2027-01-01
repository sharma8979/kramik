import { expect } from '@playwright/test';
import { ADMIN, as, checkLayout, CUSTOMER, newPhone, OWNER, setHindi, signIn, test } from './helpers';

test('home lists categories from the database', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Less waiting. More living.');
  await expect(page.getByRole('region', { name: 'Service categories' }).getByRole('listitem')).toHaveCount(5);
  await expect(page.getByText('Example, not a live queue')).toBeVisible();
});

test('sign-in, profile save that survives reload, sign-out', async ({ page }) => {
  await signIn(page, newPhone());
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
  const owner = await as(browser, OWNER, '/provider');
  await expect(owner.locator('main').getByRole('listitem').first()).toBeVisible();
  await owner.goto('/admin');
  await expect(owner.getByText('Your role does not include this page.')).toBeVisible();

  const customer = await as(browser, CUSTOMER, '/provider');
  await expect(customer.getByText('Register your business to list its services on Kramik.')).toBeVisible();

  const admin = await as(browser, ADMIN, '/admin/audit');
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

for (const lang of ['en', 'hi']) {
  test(`layout and accessibility, signed out, ${lang}`, async ({ page }) => {
    test.setTimeout(150_000);
    if (lang === 'hi') await setHindi(page);
    await checkLayout(page, lang, 'guest', {
      home: '/',
      auth: '/auth',
      account: '/account',
      turns: '/live',
      missing: '/missing-page',
    });
  });
  test(`layout and accessibility, signed in, ${lang}`, async ({ browser }) => {
    test.setTimeout(150_000);
    for (const [who, phone, path] of [
      ['owner', OWNER, '/provider'],
      ['admin', ADMIN, '/admin/audit'],
      ['customer', CUSTOMER, '/account'],
    ] as const) {
      const page = await as(browser, phone, path);
      if (lang === 'hi') await setHindi(page);
      await checkLayout(page, lang, who, { [path.split('/').at(-1)!]: path });
      await page.context().close();
    }
  });
}
