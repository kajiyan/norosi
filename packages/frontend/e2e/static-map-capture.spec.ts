import { test, expect, type Locator } from '@playwright/test';

/**
 * Verifies the static map renders REAL (non-transparent) pixels on the ItemDetail and
 * Collection pages — the regression the raster-capture migration fixes on iOS Safari.
 * Runs against a dev server pointed at the Polygon subgraph (real token data).
 *
 * Requires (set when invoking): NEXT_PUBLIC_NETWORK=polygon,
 * NEXT_PUBLIC_POLYGON_SUBGRAPH_URL=<The Graph gateway URL with your own API key — see
 * .env.example; the version-pinned Studio endpoint no longer answers>,
 * NEXT_PUBLIC_CONTRACT_ADDRESS.
 */

const ITEM_URL = '/item/polygon/0x9041a95B7257597eF046E9e9a9fE81CB00F07452/351899220136904816';

/** Count roughly-opaque sampled pixels of a rendered map <img> (data-URL PNG, untainted). */
async function opaquePixelCount(img: Locator): Promise<number> {
  return img.evaluate((el: HTMLImageElement) => {
    const canvas = document.createElement('canvas');
    canvas.width = el.naturalWidth;
    canvas.height = el.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return -1;
    ctx.drawImage(el, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4000 /* ~every 1000th pixel */) {
      if (data[i] !== 0) opaque++;
    }
    return opaque;
  });
}

test('ItemDetail static map decodes to non-transparent pixels', async ({ page }) => {
  await page.goto(ITEM_URL, { waitUntil: 'domcontentloaded' });

  const mapImg = page.locator('img[src^="data:image/png"]').first();
  await mapImg.waitFor({ state: 'visible', timeout: 45_000 });
  await expect(mapImg).toHaveJSProperty('complete', true);

  const naturalWidth = await mapImg.evaluate((el: HTMLImageElement) => el.naturalWidth);
  expect(naturalWidth).toBeGreaterThan(0);

  const opaque = await opaquePixelCount(mapImg);
  expect(opaque).toBeGreaterThan(0); // NOT a fully transparent PNG (the iOS bug)

  await page.screenshot({ path: `test-results/item-detail-map-${test.info().project.name}.png` });
});

test('Collection page renders multiple distinct non-transparent maps', async ({ page }) => {
  const collectionPath = process.env.E2E_COLLECTION_PATH || '/collection';
  await page.goto(collectionPath, { waitUntil: 'domcontentloaded' });

  // Data precondition, checked SEPARATELY from map rendering: only a genuinely empty
  // collection (no token cards at all) may skip. If cards exist, missing maps below
  // is an implementation failure — never a skip.
  const cards = page.locator('[role="listitem"]');
  let cardCount = 0;
  try {
    await expect
      .poll(async () => (cardCount = await cards.count()), { timeout: 30_000 })
      .toBeGreaterThan(0);
  } catch {
    test.skip(true, 'No collection data in this environment (empty subgraph/landing).');
  }
  const expected = Math.min(cardCount, 3);

  // StaticMap lazy-loads via IntersectionObserver, so scroll through the grid until the
  // expected number of maps enter the viewport (required on the narrow Mobile Safari
  // viewport where <3 cards fit without scrolling).
  const maps = page.locator('img[src^="data:image/png"]');
  await expect
    .poll(
      async () => {
        const count = await maps.count();
        if (count < expected) await page.evaluate(() => window.scrollBy(0, 500));
        return count;
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(expected); // cards present but maps missing = FAIL (not skip)

  const srcs = new Set<string>();
  for (let i = 0; i < expected; i++) {
    const img = maps.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect(img).toHaveJSProperty('complete', true);
    expect(await opaquePixelCount(img)).toBeGreaterThan(0);
    srcs.add(await img.evaluate((el: HTMLImageElement) => el.src));
  }
  if (expected > 1) {
    expect(srcs.size).toBeGreaterThan(1); // distinct maps, not one image reused
  }

  await page.screenshot({ path: `test-results/collection-maps-${test.info().project.name}.png` });
});
