import { test, expect, Page, Request } from '@playwright/test';

/**
 * E2E tests for Issue #61 — third-party geo services are reached only from the server.
 *
 * Acceptance proof:
 *   1. No client-side fetch to api.open-meteo.com, cyberjapandata2.gsi.go.jp,
 *      or api.opentopodata.org (privacy guarantee).
 *   2. /privacy renders the redesigned policy: visible in light mode, no
 *      horizontal overflow at 320px, card clears the fixed header (#156).
 *      (AccountDropdown link coverage lives in the component test —
 *      src/components/features/Header/__tests__/AccountDropdown.test.tsx.)
 *   3. NewMintModal displays the privacy disclosure with a link to /privacy.
 */

const FORBIDDEN_HOSTS = [
  /api\.open-meteo\.com/,
  /cyberjapandata2\.gsi\.go\.jp/,
  /api\.opentopodata\.org/,
] as const;

function collectRequests(page: Page): { urls: string[]; stop: () => void } {
  const urls: string[] = [];
  const listener = (req: Request) => {
    urls.push(req.url());
  };
  page.on('request', listener);
  return {
    urls,
    stop: () => page.off('request', listener),
  };
}

async function expectNoForbiddenHosts(urls: string[]): Promise<void> {
  for (const url of urls) {
    for (const pattern of FORBIDDEN_HOSTS) {
      expect(url, `Found a direct request to a forbidden third-party host: ${url}`).not.toMatch(
        pattern,
      );
    }
  }
}

test.describe('Elevation proxy — no direct fetch to third-party hosts', () => {
  test('homepage does not contact Open-Meteo / GSI directly', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 35.6584, longitude: 139.7454 });

    const { urls } = collectRequests(page);

    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    // Give any debounced slice dispatches time to settle.
    await page.waitForTimeout(3000);

    // Negative assertion only: the browser never asks for elevation — mint-time
    // elevation is computed server-side inside `/api/signature`. Even if a
    // regression re-exposed a third-party host, this catches it.
    await expectNoForbiddenHosts(urls);
  });

  test('AR route does not contact Open-Meteo / GSI directly', async ({ page, context }) => {
    await context.grantPermissions(['geolocation', 'camera']);
    await context.setGeolocation({ latitude: 35.6584, longitude: 139.7454 });

    const { urls } = collectRequests(page);

    await page.goto('/ar');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(3000);

    // Negative assertion only (the Issue #61 privacy boundary): whatever the
    // AR route loads — with the engine flag unset it renders the inert
    // placeholder; with it set, the 8th Wall engine boots — it must never
    // contact the third-party geo hosts directly. (The old ONNX /ar variant
    // of this test and its fetchElevationForAR rationale left with that
    // subsystem — see the `onnx-skyseg-final` git tag.)
    await expectNoForbiddenHosts(urls);
  });
});

test.describe('Privacy page reachability', () => {
  test('direct navigation to /privacy renders the policy', async ({ page }) => {
    await page.goto('/privacy');
    await expect(page.locator('h1', { hasText: /Privacy Policy/i })).toBeVisible();
    // Spot-check that the third-party section names both services NOROSI proxies.
    await expect(page.getByText(/Open-Meteo/i).first()).toBeVisible();
    await expect(page.getByText(/GSI/i).first()).toBeVisible();
  });

  test('policy is legible in light mode (dark text on a light card) — #156', async ({ page }) => {
    // The pre-#156 page styled text for dark mode only, rendering
    // white-on-white under `prefers-color-scheme: light`. Assert actual
    // computed colors, normalized to numeric RGBA via a 1×1 canvas so the
    // check is independent of how the browser serializes oklch/rgb values.
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/privacy');
    const h1 = page.locator('h1', { hasText: /Privacy Policy/i });
    await expect(h1).toBeVisible();

    const { card, heading } = await page.evaluate(() => {
      const toRgba = (color: string) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        return { r, g, b, a };
      };
      const article = document.querySelector('article')!;
      const h1El = document.querySelector('h1')!;
      return {
        card: toRgba(getComputedStyle(article).backgroundColor),
        heading: toRgba(getComputedStyle(h1El).color),
      };
    });

    // Card: opaque, light (bg-white). Heading: dark (stone-800).
    expect(card.a).toBe(255);
    expect(Math.min(card.r, card.g, card.b)).toBeGreaterThan(230);
    expect(heading.a).toBe(255);
    expect(Math.max(heading.r, heading.g, heading.b)).toBeLessThan(100);
  });

  test('no horizontal overflow at 320px width — #156', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/privacy');
    await expect(page.locator('h1', { hasText: /Privacy Policy/i })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, '320px viewport must not scroll horizontally').toBeLessThanOrEqual(0);
  });

  test('policy card clears the fixed header — #156', async ({ page }) => {
    await page.goto('/privacy');
    const card = page.locator('article');
    await expect(card).toBeVisible();
    const box = await card.boundingBox();
    expect(box).not.toBeNull();
    // getLayoutPadding() reserves the fixed 64px header; the card must start
    // below it (i.e. not render underneath the header).
    expect(box!.y).toBeGreaterThanOrEqual(64);
  });
});

test.describe('Mint disclosure', () => {
  test('NewMintModal shows the privacy disclosure with a /privacy link', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 35.6584, longitude: 139.7454 });

    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    // Open the mint modal. The Bar button is icon-only with the label in
    // its aria-label, so we match by accessible name rather than text
    // content. The label varies by wallet connection state — `Mint` when
    // connected, `Light` otherwise, `Relay` when an in-range parent is
    // selected.
    const mintTrigger = page
      .getByRole('button', { name: /^(Mint|Light|Relay|New Mint)$/i })
      .first();
    await mintTrigger.waitFor({ state: 'visible', timeout: 15000 });
    await mintTrigger.click();

    const disclosure = page.getByTestId('mint-privacy-disclosure');
    await expect(disclosure).toBeVisible();
    // Wording is conditional on wallet-connected state — either on-chain (Mint)
    // or off-chain temporary beacon (Light) phrasing is acceptable. Both
    // variants disclose the coordinates and the message (no longer as one
    // contiguous phrase — the #156 copy words them separately; exact literals
    // are pinned by MintDialogContent.a11y.test.tsx).
    await expect(disclosure).toContainText(/coordinates/i);
    await expect(disclosure).toContainText(/message/i);
    // The /privacy link was restored by Issue #156 once the redesigned page
    // shipped (this assertion previously guarded its temporary ABSENCE).
    const privacyLink = disclosure.locator('a[href="/privacy"]');
    await expect(privacyLink).toHaveCount(1);
    await expect(privacyLink).toHaveAccessibleName('Read the Privacy Policy');

    // Following the link must CLOSE the dialog before the soft navigation:
    // modal state lives in the persistent root ClientLayout, so without the
    // explicit close the dialog would stay mounted on top of /privacy and
    // hide the policy (Codex review on PR #321).
    await privacyLink.click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.locator('h1', { hasText: /Privacy Policy/i })).toBeVisible();
    await expect(disclosure).toHaveCount(0);
  });
});
