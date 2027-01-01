import { expect, type Page } from '@playwright/test';
import { seedId } from '../../prisma/seed';
import {
  ADMIN,
  as,
  checkLayout,
  CUSTOMER,
  newPhone,
  noOverflow,
  OWNER,
  setHindi,
  signIn,
  test,
} from './helpers';

const NEEM = `/businesses/${seedId('biz:neem')}`;
const phoneSize = { width: 390, height: 800 };
const card = (page: Page, name: string) =>
  page.locator('main').getByRole('article').filter({ hasText: name });
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

test('search, filter, open a business and come back', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Service, business or area').fill('shave');
  await press(page, 'Find services');
  await expect(page).toHaveURL('/explore?q=shave');
  await expect(card(page, 'Kanghi & Co. Barbers')).toBeVisible();
  await expect(card(page, 'Neem Street Salon')).toHaveCount(0);

  // Other tests add shops of their own elsewhere; by name of the area, only the demo ones are left.
  await page.goto('/explore?q=Dwarka');
  await expect(card(page, 'Aarogya Family Clinic')).toBeVisible();
  await page.getByLabel('Category').selectOption('salons');
  await expect(card(page, 'Aarogya Family Clinic')).toHaveCount(0);
  await page.getByLabel('Price up to').selectOption('10000');
  await expect(page).toHaveURL(/category=salons&maxPriceMinor=10000/);
  await card(page, 'Neem Street Salon').getByRole('link', { name: 'Neem Street Salon', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neem Street Salon');
  await expect(page.getByText('This is a fictional demo business. It does not exist.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Book', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Services and prices' }).getByText('₹150')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Team' }).getByText('Farah')).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Price up to')).toHaveValue('10000');

  await page.goto('/explore?q=zzzz');
  await expect(page.getByText('No business matches these filters')).toBeVisible();
  await page.goto('/businesses/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('We could not find that page');
});

test('choose an area, then sort by distance', async ({ page }) => {
  await page.goto('/explore');
  await expect(page.getByLabel('Sort by').locator('option[value=nearest]')).toBeDisabled();
  await page.getByRole('button', { name: /Choose a location/ }).click();
  await page.getByLabel('Area, city or PIN code').fill('sector 20');
  await page.getByRole('button', { name: 'Dwarka Sector 20' }).click();
  await page.getByLabel('Sort by').selectOption('nearest');
  await expect(page.locator('main').getByRole('article').first()).toContainText('Pahiya Auto Care');
  await page.reload();
  await expect(page.getByRole('button', { name: /Choose a location/ })).toContainText('Dwarka Sector 20');
  // The position stays on the device; it is not put in a shareable address.
  expect(page.url()).not.toMatch(/lat|lng/);
});

test('current location is asked for only on request and refusal has a way forward', async ({ browser }) => {
  const near = await browser.newContext({
    permissions: ['geolocation'],
    geolocation: { latitude: 28.5983, longitude: 77.0587 },
  });
  const page = await near.newPage();
  await page.goto('/explore');
  await page.getByRole('button', { name: /Choose a location/ }).click();
  await press(page, 'Use my current location');
  await page.getByLabel('Sort by').selectOption('nearest');
  await expect(page.locator('main').getByRole('article').first()).toContainText('Mithu Pet Studio');

  const refused = await (await browser.newContext({ permissions: [] })).newPage();
  await refused.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_ok, fail) => fail?.({ code: 1 } as GeolocationPositionError);
  });
  await refused.goto('/explore');
  await refused.getByRole('button', { name: /Choose a location/ }).click();
  await press(refused, 'Use my current location');
  await expect(refused.getByText('We could not get your location. Choose an area instead.')).toBeVisible();
});

test('a saved business stays on the account', async ({ page }) => {
  await page.goto(NEEM);
  await page.getByRole('link', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/auth\?next=/);
  await signIn(page, newPhone(), NEEM);
  await expect(page).toHaveURL(NEEM);
  await press(page, 'Save');
  await expect(page.getByRole('button', { name: 'Saved' })).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/account');
  await expect(card(page, 'Neem Street Salon')).toBeVisible();
  await page.goto(NEEM);
  await press(page, 'Saved');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await page.goto('/account');
  await expect(page.getByText('Businesses you save will appear here.')).toBeVisible();
});

test('the chosen language is remembered by the account', async ({ browser }) => {
  const phone = newPhone();
  const first = await as(browser, phone);
  const stored = first.waitForResponse(
    (r) => r.url().endsWith('/api/v1/me') && r.request().method() === 'PATCH',
  );
  await first.getByLabel('Language').selectOption('hi');
  expect((await stored).ok()).toBe(true);
  await expect(first.locator('html')).toHaveAttribute('lang', 'hi');
});

test('a business goes from registration on a phone to approval, listing and suspension', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const name = `Browser Test Salon ${Date.now().toString().slice(-6)}`;
  const o = await as(browser, newPhone(), '/provider');
  await o.setViewportSize(phoneSize);
  await o.getByRole('link', { name: 'Register your business' }).click();
  await o.getByLabel('Business name').fill(name);
  await o.getByLabel('Category').selectOption('salons');
  await o.getByLabel('Description').fill('A salon made by an automated test.');
  await o.getByLabel('Address').fill('1 Test Road');
  await o.getByLabel('Area').fill('Adyar');
  await o.getByLabel('City').fill('Chennai');
  await o.getByLabel('PIN code').fill('12');
  await o.getByLabel('Latitude').fill('13.0012');
  await o.getByLabel('Longitude').fill('80.2565');
  await press(o, 'Save and continue');
  await expect(o.getByText('Enter a 6-digit PIN code')).toBeVisible();
  await o.getByLabel('PIN code').fill('600020');
  await noOverflow(o, 'registration');
  await press(o, 'Save and continue');

  await expect(o).toHaveURL(/\/provider\/branches\/[^/]+\/hours/);
  await o.getByRole('checkbox', { name: 'Monday' }).check();
  await press(o, 'Copy Monday to every day');
  await press(o, 'Save changes');
  await expect(o.getByText('Changes saved')).toBeVisible();
  await noOverflow(o, 'hours');

  await o.getByRole('link', { name: 'Services', exact: true }).click();
  await press(o, 'Add a service');
  await noOverflow(o, 'service form');
  await o.getByLabel('Service name').fill('Head massage');
  await o.getByLabel('Price (₹)').fill('250.50');
  await press(o, 'Add a service');
  await expect(o.getByText('₹250.50 · 30 min')).toBeVisible();

  await o.getByRole('link', { name: 'Team', exact: true }).click();
  await press(o, 'Add a team member');
  await o.getByLabel('Name customers see').fill('Asha');
  await press(o, 'Add a team member');
  await expect(o.getByText('No working hours set')).toBeVisible();
  await press(o, 'Set hours: Asha');
  await noOverflow(o, 'schedule form');
  await press(o, 'Save changes');
  await expect(o.getByText(/Scheduled until/)).toBeVisible();

  await o.getByRole('link', { name }).click();
  await expect(o.getByRole('button', { name: 'Submit for review' })).toBeDisabled();
  for (const kind of ['IDENTITY', 'BUSINESS_PROOF']) {
    const form = o.getByRole('region', { name: 'Documents' });
    await form.getByLabel('Document type').selectOption(kind);
    await form.getByLabel('File').setInputFiles({
      name: 'test.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n% fictional test document\n'),
    });
    await form.getByRole('button', { name: 'Upload' }).click();
    await expect(form.getByRole('button', { name: 'Download' })).toHaveCount(kind === 'IDENTITY' ? 1 : 2);
  }
  await noOverflow(o, 'business page');
  await press(o, 'Submit for review');
  await expect(o.getByText(/We are reviewing your business/)).toBeVisible();

  const guest = await (await browser.newContext()).newPage();
  const search = `/explore?q=${encodeURIComponent(name)}`;
  await guest.goto(search);
  await expect(guest.getByText('No business matches these filters')).toBeVisible();

  // The reviewer asks for a change first, then approves.
  const a = await as(browser, ADMIN, '/admin');
  await expect(a).toHaveURL('/admin/overview');
  await a.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'Verification' }).click();
  await expect(a).toHaveURL('/admin/verification');
  await a.getByRole('link', { name }).click();
  await a.getByRole('combobox', { name: 'Decision' }).selectOption('REQUEST_INFO');
  await a.getByLabel(/Reason/).fill('Please describe your services in more detail.');
  await press(a, 'Record decision');
  await expect(a.getByText(/Reason: Please describe/)).toBeVisible();
  await o.reload();
  await expect(o.getByText('Please describe your services in more detail.')).toBeVisible();
  await o.getByLabel('Description').fill('Head massage and haircuts, by an automated test.');
  await press(o, 'Save changes');
  await expect(o.getByText('Changes saved')).toBeVisible();
  await press(o, 'Submit for review');
  await expect(o.getByText(/We are reviewing your business/)).toBeVisible();

  await a.goto('/admin/verification');
  await a.getByRole('link', { name }).click();
  const file = a.waitForEvent('download');
  await press(a, 'Download: Identity document');
  expect((await file).suggestedFilename()).toBe('identity.pdf');
  await a.getByLabel('The identity document matches the owner').check();
  await a.getByLabel('The address and map position are correct').check();
  await press(a, 'Record decision');
  await expect(a.getByRole('heading', { level: 1 })).toContainText('Verified');

  await guest.goto(search);
  await card(guest, name).getByRole('link', { name, exact: true }).click();
  await expect(guest.getByRole('region', { name: 'Services and prices' })).toContainText('₹250.50');
  const url = guest.url();

  await a.goto('/admin/businesses');
  await a.getByLabel('Business name').fill(name);
  await press(a, 'Search');
  await press(a, `Suspend: ${name}`);
  await a.getByLabel(/Reason/).fill('Automated test of suspension.');
  await press(a, 'Confirm');
  await expect(a.getByRole('button', { name: `Reactivate: ${name}` })).toBeVisible();
  await guest.goto(url);
  await expect(guest.getByRole('heading', { level: 1 })).toHaveText('We could not find that page');
});

test('an invited receptionist accepts and gets only their role', async ({ browser }) => {
  const phone = newPhone();
  const o = await as(browser, OWNER, `/provider/branches/${seedId('branch:neem')}/people`);
  await o.getByLabel('Mobile number').fill(phone);
  await press(o, 'Invite');
  await expect(o.getByText('Invited').first()).toBeVisible();
  const r = await as(browser, phone);
  await expect(r.getByText('Neem Street Salon invited you as Receptionist')).toBeVisible();
  await press(r, 'Accept');
  // Leaving the page at once would cancel the request.
  await expect(r.getByText('Neem Street Salon invited you as Receptionist')).toHaveCount(0);
  await r.goto('/provider');
  await expect(r.getByText('Neem Street Salon')).toBeVisible();
  await expect(r.getByRole('link', { name: /Set up/ })).toHaveCount(0);
  await r.goto(`/provider/branches/${seedId('branch:neem')}`);
  await expect(r.getByText('Your role does not include this page.')).toBeVisible();
});

test('an admin changes category rules as a new version', async ({ browser }) => {
  const a = await as(browser, ADMIN, '/admin/categories');
  const pets = a.getByRole('listitem').filter({ hasText: 'Pet care' });
  const before = Number(/version (\d+)/.exec(await pets.innerText())![1]);
  await press(a, 'Edit rules: Pet care');
  await a.getByLabel('Gap between customers (min)').fill('7');
  await a.getByLabel(/Reason/).fill('Automated test of a rule change.');
  await press(a, 'Save changes');
  await expect(pets).toContainText(`Rules version ${before + 1}`);
});

for (const lang of ['en', 'hi']) {
  const branch = `/provider/branches/${seedId('branch:neem')}`;
  const groups: [string, string | null, Record<string, string>][] = [
    ['guest', null, { explore: '/explore', category: '/categories/salons', business: NEEM }],
    ['customer', CUSTOMER, { register: '/provider/new' }],
    [
      'owner',
      OWNER,
      {
        business: `/provider/businesses/${seedId('biz:neem')}`,
        details: `${branch}/details`,
        hours: `${branch}/hours`,
        services: `${branch}/services`,
      },
    ],
    ['owner', OWNER, { team: `${branch}/team`, rules: `${branch}/rules`, people: `${branch}/people` }],
    [
      'admin',
      ADMIN,
      { queue: '/admin/verification', businesses: '/admin/businesses', categories: '/admin/categories' },
    ],
  ];
  for (const [who, phone, paths] of groups)
    test(`layout and accessibility, ${who} ${Object.keys(paths).join(' ')}, ${lang}`, async ({ browser }) => {
      test.setTimeout(150_000);
      const page = phone
        ? await as(browser, phone, '/account')
        : await (await browser.newContext()).newPage();
      if (lang === 'hi') await setHindi(page);
      await checkLayout(page, lang, who, paths);
    });
}
