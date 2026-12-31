import AxeBuilder from '@axe-core/playwright';
import { expect, type Browser, type Page } from '@playwright/test';

export const OWNER = '9000000002';
export const CUSTOMER = '9000000001';
export const ADMIN = '9000000005';
/** A new number each time, so runs never depend on each other. */
export const newPhone = () => `98${Date.now().toString().slice(-6)}${Math.floor(10 + Math.random() * 89)}`;

export async function signIn(page: Page, phone: string, next = '') {
  await page.goto(`/auth${next && `?next=${encodeURIComponent(next)}`}`);
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code').fill(await page.getByTestId('dev-code').innerText());
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await page.waitForURL((u) => u.pathname !== '/auth');
}
export const as = async (browser: Browser, phone: string, next = '') => {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, phone, next);
  return page;
};
export const setHindi = (page: Page) =>
  page.context().addCookies([{ name: 'kramik_lang', value: 'hi', url: 'http://localhost:3100' }]);

export const noOverflow = async (page: Page, at: string) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    `${at} overflow`,
  ).toBeLessThanOrEqual(0);

const WIDTHS = [1440, 1280, 768, 390, 360];
/** Loads each page once and resizes it: overflow, accessibility and a screenshot at every width. */
export async function checkLayout(page: Page, lang: string, who: string, paths: Record<string, string>) {
  for (const [name, path] of Object.entries(paths)) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 700 ? 800 : 900 });
      const at = `${path} ${lang} ${width}px`;
      await noOverflow(page, at);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${at} ${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
      await page.screenshot({
        path: `test-results/screens/${who}-${name}-${lang}-${width}.png`,
        fullPage: true,
      });
    }
  }
}
