import '../env';
import { createDb } from '@kramik/server';
import { expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { makeShop, type Shop } from '../integration/shop';
import { as, newPhone } from './helpers';

export const db = createDb(process.env.DATABASE_URL!);
const phoneSize = { width: 390, height: 800 };
export const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' }).click();
export const pick = (page: Page, name: string | RegExp) => page.getByRole('radio', { name }).check();

/** Each test has its own shop, so tests running side by side never share a queue. */
export async function openShop(browser: Browser, o: Parameters<typeof makeShop>[1] = {}) {
  const shop = await makeShop(db, o);
  const { phone } = await db.user.findUniqueOrThrow({ where: { id: shop.ownerId } });
  const owner = await as(browser, phone!.replace('+91', ''), queue(shop));
  await expect(owner.getByRole('heading', { name: 'Today' })).toBeVisible();
  return { shop, owner };
}
export const queue = (s: Shop) => `/provider/branches/${s.branchId}/queue`;
export const visitor = async (browser: Browser, o: BrowserContextOptions = {}) =>
  (await browser.newContext({ viewport: phoneSize, ...o })).newPage();
export async function verify(page: Page, phone: string) {
  await page.getByLabel('Mobile number').fill(phone);
  await press(page, 'Send code');
  await page.getByLabel('6-digit code').fill(await page.getByTestId('dev-code').innerText());
  await press(page, 'Verify and continue');
}
export const reviewing = (page: Page) =>
  expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible();
export async function confirm(page: Page) {
  await reviewing(page);
  await press(page, 'Confirm booking');
  await page.waitForURL(/\/confirmation$/);
}
/** Joins the live queue as someone new, and ends on the live page. */
export async function join(browser: Browser, shop: Shop, service = 'cut', o: BrowserContextOptions = {}) {
  const page = await visitor(browser, o);
  await page.goto(`/book/${shop.branchId}?services=${shop.services[service]}&step=time`);
  await pick(page, /Join the queue now/);
  await press(page, 'Continue');
  await verify(page, newPhone());
  await confirm(page);
  await page.getByRole('link', { name: 'Follow your turn' }).click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  return page;
}
