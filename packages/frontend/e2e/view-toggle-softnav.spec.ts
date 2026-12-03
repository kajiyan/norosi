import { test, expect, type Page } from '@playwright/test';

/**
 * Map ⇄ AR is a client-side navigation (Issue #386) — this spec pins the contract
 * from the browser's point of view:
 *   1. The toggle changes the URL (coords preserved) WITHOUT a document reload.
 *   2. Analytics: exactly one `page_view` per hop (usePageViewTracking) and exactly
 *      one `view_mode_changed` per hop, fired inline by the toggle — no replay.
 *   3. No uncaught exceptions across two full round trips.
 *
 * Runs against the local dev server like every spec here (no workflow runs
 * Playwright). Gated to the `chromium` project: the Map page shows the AR toggle
 * only on a device with motion sensors, which the init script fakes the Chrome
 * way (`DeviceOrientationEvent.requestPermission` + a touch screen).
 *
 * The 8th Wall engine is deliberately kept OUT of this test: its vendored scripts
 * are blocked, so ARView8 lands in its "assets" error state on every AR entry
 * (no camera, no fallback navigation) regardless of NEXT_PUBLIC_AR_ENGINE. The
 * engine's own remount behaviour is covered by the ARView8 jsdom test and the
 * on-device gate.
 */

type DataLayerEntry = Record<string, unknown>;

const COORDS = '@35.6,139.7,16z';
const MAP_URL = new RegExp(`/en/(@|%40)35\\.6,139\\.7,16z$`);
const AR_URL = new RegExp(`/en/ar/(@|%40)35\\.6,139\\.7,16z$`);

async function dataLayer(page: Page): Promise<DataLayerEntry[]> {
  return page.evaluate(() =>
    ((window as unknown as { dataLayer?: DataLayerEntry[] }).dataLayer ?? []).slice(),
  );
}

const pageViews = (entries: DataLayerEntry[]) => entries.filter((e) => e.event === 'page_view');
const viewModeChanges = (entries: DataLayerEntry[]) =>
  entries.filter((e) => e.event === 'view_mode_changed');

test.describe('Map ⇄ AR toggle is a client-side navigation (Issue #386)', () => {
  test('two round trips keep the document, fire one page_view + one view_mode_changed per hop', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium',
      'the motion-sensor fake below is Chrome-shaped; one project is enough for a navigation contract',
    );

    // Keep the engine out (see the header): every /vendor/8thwall/* request fails.
    await page.route('**/vendor/8thwall/**', (route) => route.abort());

    await page.addInitScript(() => {
      // The Map page gates its AR toggle on useDeviceOrientationSupport: a
      // `requestPermission` capability plus a touch screen is "a phone".
      const w = window as unknown as Record<string, unknown>;
      const doe = (w.DeviceOrientationEvent ?? class DeviceOrientationEvent extends Event {}) as {
        requestPermission?: () => Promise<string>;
      };
      doe.requestPermission = async () => 'granted';
      w.DeviceOrientationEvent = doe;
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    });

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const res = await page.goto(`/en/ar/${COORDS}`, { waitUntil: 'domcontentloaded' });
    expect(res, 'failed to load /en/ar').not.toBeNull();
    expect(res!.status()).toBeLessThan(400);
    await expect(page).toHaveURL(AR_URL);

    // Set AFTER the load (not in the init script, which runs on every new document):
    // it survives only as long as this document does.
    await page.evaluate(() => {
      (window as unknown as { __norosiDocumentMarker?: number }).__norosiDocumentMarker = 1;
    });
    const sameDocument = () =>
      page.evaluate(
        () => (window as unknown as { __norosiDocumentMarker?: number }).__norosiDocumentMarker,
      );

    await expect.poll(async () => pageViews(await dataLayer(page)).length).toBe(1);

    const toMap = page.getByRole('button', { name: 'Switch to Map view' });
    const toAr = page.getByRole('button', { name: 'Switch to AR view' });

    for (let hop = 1; hop <= 4; hop++) {
      const goingToMap = hop % 2 === 1;
      await (goingToMap ? toMap : toAr).click();
      await expect(page).toHaveURL(goingToMap ? MAP_URL : AR_URL);

      // No reload happened: the marker set on the first document is still there.
      expect(await sameDocument(), `hop ${hop} reloaded the document`).toBe(1);

      // Exactly one page_view per hop, for the new route…
      await expect.poll(async () => pageViews(await dataLayer(page)).length).toBe(1 + hop);
      const lastPageView = pageViews(await dataLayer(page)).at(-1)!;
      expect(String(lastPageView.page_path)).toMatch(goingToMap ? MAP_URL : AR_URL);

      // …and exactly one view_mode_changed per hop, with the right direction.
      const changes = viewModeChanges(await dataLayer(page));
      expect(changes).toHaveLength(hop);
      expect(changes.at(-1)).toMatchObject(
        goingToMap ? { from_mode: 'ar', to_mode: 'map' } : { from_mode: 'map', to_mode: 'ar' },
      );
    }

    // On the AR page again: the toggle back is there, and nothing threw along the way.
    await expect(toMap).toBeVisible();
    expect(pageErrors, `Uncaught errors:\n${pageErrors.join('\n')}`).toEqual([]);
  });
});
