import { test, expect } from '@playwright/test';

/**
 * Phase 1 startup smoke for the experimental `/ar8` 8th Wall Sky Effects PoC.
 *
 * Asserts the isolated route mounts with no uncaught exceptions and no fatal
 * console errors. With the default engine flag (`NEXT_PUBLIC_AR_ENGINE` unset or
 * not `8thwall`), `ARView8` renders its placeholder and performs NO engine fetch,
 * so this exercises: the route + layout, the `dynamic(ssr: false)` boundary, the
 * `ARView8` placeholder path, and the route-scoped Report-Only CSP — without
 * booting the (now vendored) 8th Wall engine. The engine-boot path is build-time
 * gated by the flag; on-device Gate 1 covers it. It does NOT touch `/ar` (ONNX).
 *
 * Gated to the `chromium` project: fake camera args live only there (see
 * playwright.config.ts and ar-startup-console.spec.ts). Without the gate this
 * would also run on `Mobile Chrome` (browserName `chromium`) where the fake
 * camera is unset and the test would be a false positive.
 */
test.describe('AR route startup (8th Wall)', () => {
  test('mounts without uncaught or fatal console errors', async ({
    page,
    context,
    baseURL,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium',
      'fake camera args are only configured in the chromium project (see playwright.config.ts)',
    );
    const origin = new URL(baseURL ?? 'https://localhost:3443').origin;
    await context.grantPermissions(['camera', 'geolocation'], { origin });

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const res = await page.goto('/ar', { waitUntil: 'domcontentloaded' });
    expect(res, 'failed to load /ar8').not.toBeNull();
    expect(res!.status()).toBeLessThan(400);

    // Let the dynamic(ssr:false) chunk mount and the ARView8 effect run.
    await page.waitForTimeout(1500);

    expect(pageErrors, `Uncaught errors on /ar:\n${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Console errors on /ar:\n${consoleErrors.join('\n')}`).toEqual([]);
  });
});
