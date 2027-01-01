import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Browser, type Page } from '@playwright/test';

/** Closes every page a test opened. Left open, they keep polling and fill the memory of a small computer. */
export const test = base.extend<{ tidy: void }>({
  tidy: [
    async ({ browser }, use) => {
      await use();
      await Promise.all(browser.contexts().map((c) => c.close()));
    },
    { auto: true },
  ],
});

export const OWNER = '9000000002';
export const CUSTOMER = '9000000001';
export const ADMIN = '9000000005';
/** A new number each time, so runs never depend on each other. */
export const newPhone = () => `98${Date.now().toString().slice(-6)}${Math.floor(10 + Math.random() * 89)}`;

/**
 * Two tests may sign the same demo person in at the same moment. Only one code a second is sent, and a newer code ends
 * the older one, so whoever is refused starts again. Any other fault still fails the test.
 */
export async function signIn(page: Page, phone: string, next = '') {
  const code = page.getByTestId('dev-code');
  const refused = page.locator('main').getByRole('alert');
  const left = () => new URL(page.url()).pathname !== '/auth';
  for (let tries = 1; tries <= 5; tries++) {
    if (tries > 1) await page.waitForTimeout(1_200);
    await page.goto(`/auth${next && `?next=${encodeURIComponent(next)}`}`);
    await page.getByLabel('Mobile number').fill(phone);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(code.or(refused)).toBeVisible({ timeout: 15_000 });
    if (await refused.isVisible()) continue;
    await page.getByLabel('6-digit code').fill(await code.innerText());
    await page.getByRole('button', { name: 'Verify and continue' }).click();
    await expect.poll(async () => left() || (await refused.isVisible()), { timeout: 30_000 }).toBe(true);
    if (left()) return;
  }
  throw new Error(`Could not sign in ${phone}: ${await refused.innerText()}`);
}
export const as = async (browser: Browser, phone: string, next = '') => {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, phone, next);
  return page;
};
export const setHindi = (page: Page) =>
  page.context().addCookies([{ name: 'kramik_lang', value: 'hi', url: 'http://localhost:3100' }]);

export const noOverflow = async (page: Page, at: string) =>
  expect
    .soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${at} overflow`)
    .toBeLessThanOrEqual(0);

const WIDTHS = [1440, 1280, 768, 390, 360];
/** Loads each page once and resizes it: overflow, accessibility and a screenshot at every width. Lists every fault. */
export async function checkLayout(page: Page, lang: string, who: string, paths: Record<string, string>) {
  for (const [name, path] of Object.entries(paths)) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    // A busy computer can pause for so long before the first question to the API that the page still says “loading”.
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 700 ? 800 : 900 });
      const at = `${path} ${lang} ${width}px`;
      await noOverflow(page, at);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect.soft(violations.map((v) => `${at} ${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
      await page.screenshot({
        path: `test-results/screens/${who}-${name}-${lang}-${width}.png`,
        fullPage: true,
      });
    }
  }
}
