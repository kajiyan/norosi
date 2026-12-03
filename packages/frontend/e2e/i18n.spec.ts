import { test, expect, type Page } from '@playwright/test';

/**
 * Japanese default and English under /en (#50 PR17): language detection in the proxy, the
 * first-visit Information dialog and the language switch, end to end.
 *
 * Run against stg after a deploy:
 *   PLAYWRIGHT_BASE_URL=https://stg.norosi.xyz E2E_BASIC_AUTH=user:pass \
 *     pnpm exec playwright test e2e/i18n.spec.ts --project=chromium
 * (E2E_BASIC_AUTH is read here and never printed.)
 */

const [username, password] = (process.env.E2E_BASIC_AUTH ?? '').split(':');
if (username) test.use({ httpCredentials: { username, password } });

/**
 * Playwright sets navigator.webdriver, which the app treats as automation (no first-visit
 * dialog). Clear it to see what a visitor sees.
 */
async function asVisitor(page: Page) {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }),
  );
}

test.describe('a Japanese browser', () => {
  test.use({ locale: 'ja-JP' });

  test('stays on the unprefixed URL, in Japanese', async ({ page }) => {
    await page.goto('/');
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  });

  test('first visit: the dialog opens; English reopens it under /en and is remembered', async ({
    page,
  }) => {
    await asVisitor(page);
    await page.goto('/');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'あらまし' })).toBeVisible();

    await dialog.getByRole('link', { name: 'English' }).click();
    await page.waitForURL((url) => url.pathname === '/en');
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Overview' })).toBeVisible();

    // The saved choice wins over the Japanese browser on the next visit.
    await page.goto('/');
    expect(new URL(page.url()).pathname).toBe('/en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});

test.describe('an English browser', () => {
  test.use({ locale: 'en-US' });

  test('is sent to /en, query kept', async ({ page }) => {
    await page.goto('/privacy?from=e2e');
    const url = new URL(page.url());
    expect(url.pathname).toBe('/en/privacy');
    expect(url.search).toBe('?from=e2e');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('an /en URL is English and is not redirected', async ({ page }) => {
    await page.goto('/en');
    expect(new URL(page.url()).pathname).toBe('/en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});
