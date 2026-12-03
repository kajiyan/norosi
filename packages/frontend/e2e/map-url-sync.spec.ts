import { test, expect, type Page } from '@playwright/test';

/**
 * The map mirrors its position into the URL like Google Maps (`/@lat,lng,zoomz`,
 * useMapNavigation): a pan rewrites the URL in place (no history entry, no page_view),
 * and the Map ⇄ AR toggle (Issue #386 client-side navigation), the browser Back and a
 * reload all come back to that position, opening right there. A selected NFT is
 * `?select=<tokenId>` instead: the item / collection pages' links (`/@…?select=`) fly
 * in from the Japan overview; the map's own `/?select=<tokenId>` (the id encodes the
 * position) opens right at the token. Selecting a real token needs subgraph data and
 * is covered by the hook tests.
 *
 * Same harness as view-toggle-softnav.spec.ts: chromium only, motion sensors faked
 * so the AR toggle shows, the 8th Wall engine blocked.
 */

type DataLayerEntry = Record<string, unknown>;

const START = '/en/@35.6,139.7,16z';
const COORDS_URL = /\/en\/(?:@|%40)(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,\d+(?:\.\d+)?z)$/;

const pageViews = (page: Page) =>
  page.evaluate(
    () =>
      ((window as unknown as { dataLayer?: DataLayerEntry[] }).dataLayer ?? []).filter(
        (e) => e.event === 'page_view',
      ).length,
  );

const coordsOf = (url: string) => decodeURIComponent(new URL(url).pathname).split('/').at(-1);

/** Zoom levels of the map tiles requested since the call: a fly-in from the Japan
 *  overview (zoom 5) asks for low-zoom tiles first; opening at zoom 16 does not. */
function recordTileZooms(page: Page): number[] {
  const zooms: number[] = [];
  page.on('request', (r) => {
    const m = r.url().match(/\/(\d{1,2})\/\d+\/\d+(?:@2x)?\.(?:png|pbf|mvt|webp|jpg)/);
    if (m) zooms.push(Number(m[1]));
  });
  return zooms;
}

test.describe('Map position ⇄ URL', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Chrome-shaped motion-sensor fake');

    await page.route('**/vendor/8thwall/**', (route) => route.abort());
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      const doe = (w.DeviceOrientationEvent ?? class DeviceOrientationEvent extends Event {}) as {
        requestPermission?: () => Promise<string>;
      };
      doe.requestPermission = async () => 'granted';
      w.DeviceOrientationEvent = doe;
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    });
  });

  test('a pan rewrites the URL; AR toggle, Back and reload keep that position', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    const tileZooms = recordTileZooms(page);

    await page.goto(START, { waitUntil: 'domcontentloaded' });
    const canvas = page.locator('canvas.maplibregl-canvas');
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => pageViews(page)).toBe(1);
    const historyLength = await page.evaluate(() => history.length);

    // Opened in place: no fly-in (no low-zoom tiles), the URL is exactly what was opened.
    await page.waitForTimeout(2_000);
    expect(coordsOf(page.url())).toBe('@35.6,139.7,16z');
    expect(Math.min(...tileZooms), 'opened right there, not flown in').toBeGreaterThanOrEqual(13);

    // Pan.
    const box = (await canvas.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 200, cy - 120, { steps: 10 });
    await page.mouse.up();

    await expect(page).not.toHaveURL(/@35\.6,139\.7,16z$/);
    await expect(page).toHaveURL(COORDS_URL);
    expect(await page.evaluate(() => history.length), 'a pan must not add history').toBe(
      historyLength,
    );
    expect(await pageViews(page), 'a pan is not a page_view').toBe(1);

    // Zooming (wheel) rewrites the zoom too.
    const zoomOf = () => Number(coordsOf(page.url())!.split(',')[2].replace('z', ''));
    const zoomBefore = zoomOf();
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, 600);
    await expect.poll(zoomOf).toBeLessThan(zoomBefore);
    const panned = coordsOf(page.url())!;

    // Map → AR carries the panned position.
    await page.getByRole('button', { name: 'Switch to AR view' }).click();
    await expect(page).toHaveURL(
      new RegExp(`/en/ar/(?:@|%40)${panned.slice(1).replace(/\./g, '\\.')}$`),
    );

    // Browser Back lands on the panned URL and the map stays there.
    await page.goBack();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    expect(coordsOf(page.url())).toBe(panned);

    // AR → Map via the toggle, too.
    await page.getByRole('button', { name: 'Switch to AR view' }).click();
    await page.getByRole('button', { name: 'Switch to Map view' }).click();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    expect(coordsOf(page.url())).toBe(panned);

    // Reload opens right there.
    tileZooms.length = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    expect(coordsOf(page.url())).toBe(panned);
    expect(Math.min(...tileZooms), 'a reload opens right there').toBeGreaterThanOrEqual(13);

    expect(pageErrors, `Uncaught errors:\n${pageErrors.join('\n')}`).toEqual([]);
  });

  // tokenId = quadrant·10^20 + |lat|·10^10 + |lon| (millionths): 35.6, 139.7 (no token
  // there, so nothing gets selected)
  const TOKEN_ID = '356000000139700000';

  test('an item / collection link (/@…?select=) flies in from the Japan overview', async ({
    page,
  }) => {
    const tileZooms = recordTileZooms(page);
    await page.goto(`${START}?select=${TOKEN_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible({ timeout: 30_000 });

    // Flown in: low-zoom tiles first, then the destination's. The fly-in's own moveend
    // rewrites the position, keeping the link's `?select=` until its token loads and gets
    // selected (it never does here: nothing lives at 35.6,139.7).
    await expect(page).toHaveURL(
      /\/en\/(?:@|%40)35\.600000,139\.700000,16z\?select=356000000139700000$/,
      {
        timeout: 15_000,
      },
    );
    expect(Math.min(...tileZooms), 'flown in from the Japan overview').toBeLessThanOrEqual(7);
  });

  test("the map's own /?select= opens right at the token and keeps the selection URL", async ({
    page,
  }) => {
    const tileZooms = recordTileZooms(page);
    await page.goto(`/en?select=${TOKEN_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible({ timeout: 30_000 });

    await page.waitForTimeout(2_000);
    expect(Math.min(...tileZooms), 'opened right there, not flown in').toBeGreaterThanOrEqual(13);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
      `/en?select=${TOKEN_ID}`,
    );
  });
});
