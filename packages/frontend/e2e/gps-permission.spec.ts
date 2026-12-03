import { test, expect, Page, BrowserContext } from '@playwright/test';

/**
 * E2E Tests for GPS Permission Handling (Light flow)
 *
 * With no wallet connected (Playwright has none), the bottom-bar centre button
 * and the dialog submit button both read "Light" — the exact flow reported broken
 * on iOS Safari with OS-level location denial (Issue: silent disabled button).
 *
 * Permission simulation:
 * - granted: context.grantPermissions(['geolocation']) + setGeolocation
 * - denied:  no grant → Playwright auto-dismisses the permission prompt, so
 *   getCurrentPosition fails with code 1. Both engines then report
 *   permissions.query state 'prompt', so the app's code-1 refinement yields
 *   'permission-retryable' on Chromium, while WebKit (untrustworthy query) is
 *   classified 'permission-ambiguous' — the iOS OS-level denial shape this PR
 *   targets. Assertions branch per engine/project and each branch covers one
 *   real production path (Mobile Safari sees the iOS-Safari guidance, desktop
 *   webkit the macOS-Safari guidance).
 *
 * NOTE: Playwright's Mobile Safari is not real iOS Safari; the native
 * permission alert itself is deliberately NOT asserted. These tests verify the
 * in-app status display and the recovery path instead.
 */

const ORIGIN = 'https://localhost:3443';
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };

const grantGeolocation = async (context: BrowserContext) => {
  await context.grantPermissions(['geolocation'], { origin: ORIGIN });
  await context.setGeolocation(TOKYO);
};

/**
 * Wait for hydration: the bottom-bar "Light" button appears once React is up.
 * BarItem is icon-only with an aria-label, so match by accessible name and
 * scope to the navigation bar (the dialog submit button is also named
 * "Light").
 */
const waitForBarLightButton = async (page: Page) => {
  const barButton = page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Light', exact: true });
  await barButton.waitFor({ state: 'visible', timeout: 15000 });
  return barButton;
};

const openLightDialog = async (page: Page) => {
  const barButton = await waitForBarLightButton(page);
  await barButton.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 10000 });
  return dialog;
};

const dialogTextarea = (page: Page) => page.locator('.genkouyoushi__textarea');

const dialogSubmitButton = (page: Page) =>
  page.getByRole('dialog').getByRole('button', { name: 'Light', exact: true });

test.describe('GPS permission — Light flow', () => {
  test('granted: location status becomes ready and Light enables with text', async ({
    page,
    context,
  }) => {
    await grantGeolocation(context);
    await page.goto('/');
    await openLightDialog(page);

    // Ready → the same persistent live-region node stays (WCAG ARIA22) but
    // switches to the sr-only "ready" state, and the paper (textarea) activates
    await expect(page.getByTestId('location-status')).toHaveAttribute('data-ready', 'true', {
      timeout: 15000,
    });
    await expect(dialogTextarea(page)).toBeEnabled();

    await dialogTextarea(page).fill('e2e');
    await expect(dialogSubmitButton(page)).toBeEnabled({ timeout: 10000 });
    // Submission is intentionally not exercised (backend dependency).
  });

  test('denied: Light stays disabled with reason, recovery path and Retry shown', async ({
    page,
    context,
    browserName,
  }) => {
    await context.clearPermissions(); // explicit: no geolocation grant → auto-denied

    await page.goto('/');
    await openLightDialog(page);

    const status = page.getByTestId('location-status');
    if (browserName === 'webkit') {
      // Apple engine → 'permission-ambiguous': retry-first + settings paths
      await expect(status).toContainText("Location access wasn't granted.", { timeout: 15000 });
      await expect(status).toContainText('If no prompt appears, check:');
      if (test.info().project.name === 'Mobile Safari') {
        // iPhone UA → iOS Safari guidance (per-site + OS Location Services). Safari 27 drops
        // the More step; the UA's Safari version picks the path.
        await expect(status).toContainText(/Page menu > (?:More > )?Website Settings/);
        await expect(status).toContainText(
          'Settings > Privacy & Security > Location Services > Safari Websites',
        );
      } else {
        // Desktop UA → macOS Safari guidance
        await expect(status).toContainText('Safari > Settings > Websites > Location');
      }
    } else {
      // Chromium: query reports 'prompt' → 'permission-retryable'
      await expect(status).toContainText("Location access wasn't granted.", { timeout: 15000 });
      await expect(status).toContainText('Tap Retry, then choose Allow if the prompt appears.');
    }
    await expect(page.getByTestId('location-retry')).toBeVisible();

    // The paper is overlaid + the textarea disabled, so a message can't even
    // be entered while location is unavailable; Light stays disabled
    await expect(dialogTextarea(page)).toBeDisabled();
    await expect(dialogSubmitButton(page)).toBeDisabled();
  });

  test('denied: map GPS button surfaces the failure reason as a toast', async ({
    page,
    context,
    browserName,
  }) => {
    await context.clearPermissions();

    await page.goto('/');
    await waitForBarLightButton(page);

    const gpsButton = page.getByRole('button', { name: 'Get current GPS location' });
    await gpsButton.waitFor({ state: 'visible', timeout: 15000 });
    await gpsButton.click();

    const toast = page.getByRole('alert').filter({ hasText: "Location access wasn't granted" });
    await expect(toast).toBeVisible({ timeout: 15000 });

    // The compass-only flow (the original report) must reach a CONCRETE
    // settings destination without opening the mint modal
    if (browserName === 'webkit') {
      if (test.info().project.name === 'Mobile Safari') {
        await expect(toast).toContainText('Safari Websites in iPhone Location Services');
      } else {
        await expect(toast).toContainText('Safari > Settings > Websites > Location');
      }
    } else {
      await expect(toast).toContainText("enable location in your browser's site settings");
    }

    // Layout boundary: the long guidance must not hug the viewport edges
    // (regression: left=0 on narrow screens before the container got a left
    // inset). Poll instead of a one-shot read: the value only settles after
    // the 300ms slide-in AND (on a cold dev server) after the CSS chunk
    // finishes compiling — a premature read sees the unstyled layout.
    // 1px tolerance for sub-pixel rounding.
    const viewport = page.viewportSize();
    if (viewport) {
      await expect
        .poll(async () => (await toast.boundingBox())?.x ?? -1, { timeout: 5000 })
        .toBeGreaterThanOrEqual(15);
      await expect
        .poll(
          async () => {
            const b = await toast.boundingBox();
            return b ? b.x + b.width : Number.MAX_SAFE_INTEGER;
          },
          { timeout: 5000 },
        )
        .toBeLessThanOrEqual(viewport.width - 15);
    }
  });

  test('landscape/mid-width: toast keeps side clearance and stays right-anchored', async ({
    page,
    context,
  }) => {
    await context.clearPermissions();
    // 416–639px band: the container is wider than the toast's max-w-sm, so a
    // block child without ml-auto used to sit on the LEFT edge (regression)
    await page.setViewportSize({ width: 568, height: 320 });

    await page.goto('/');
    await waitForBarLightButton(page);

    const gpsButton = page.getByRole('button', { name: 'Get current GPS location' });
    await gpsButton.waitFor({ state: 'visible', timeout: 15000 });
    await gpsButton.click();

    const toast = page.getByRole('alert').filter({ hasText: "Location access wasn't granted" });
    await expect(toast).toBeVisible({ timeout: 15000 });

    // Poll (slide-in animation + possible late CSS on a cold dev server):
    // during the slide-in the toast is translated fully right, so the ONLY
    // condition that proves settling is the right edge coming back INSIDE
    // the inset. Poll that first, then assert the anchored position.
    await expect
      .poll(
        async () => {
          const b = await toast.boundingBox();
          return b ? b.x + b.width : Number.MAX_SAFE_INTEGER;
        },
        { timeout: 5000 },
      )
      .toBeLessThanOrEqual(568 - 15);
    const settled = await toast.boundingBox();
    expect(settled?.x).toBeGreaterThanOrEqual(15);
    // Right-anchored: the right edge hugs the 16px inset instead of the
    // toast sitting on the container's left edge (416–639px regression)
    expect(settled && settled.x + settled.width).toBeGreaterThanOrEqual(568 - 17);
  });

  test('recovery: after re-grant, Retry unlocks the input and Light enables', async ({
    page,
    context,
    browserName,
  }) => {
    // WebKit (webkit / Mobile Safari projects) caches the auto-denied decision
    // for the lifetime of the page, so a mid-session grantPermissions never
    // reaches the running page — verified: Retry keeps failing with code 1.
    // The recovery path is covered on Chromium here and manually on real iOS.
    test.fixme(
      browserName === 'webkit',
      'WebKit does not propagate mid-session geolocation grants to a loaded page',
    );

    await context.clearPermissions();

    await page.goto('/');
    await openLightDialog(page);

    // Locked while denied: overlay up, paper disabled, nothing typeable
    await expect(page.getByTestId('location-retry')).toBeVisible({ timeout: 15000 });
    await expect(dialogTextarea(page)).toBeDisabled();

    // Settings round-trip analog: grant mid-session, then Retry
    await grantGeolocation(context);
    await page.getByTestId('location-retry').click();

    // Overlay switches to ready → paper active → message can be entered → Light
    await expect(page.getByTestId('location-status')).toHaveAttribute('data-ready', 'true', {
      timeout: 15000,
    });
    await expect(dialogTextarea(page)).toBeEnabled();
    await dialogTextarea(page).fill('e2e');
    await expect(dialogSubmitButton(page)).toBeEnabled({ timeout: 10000 });
  });
});
