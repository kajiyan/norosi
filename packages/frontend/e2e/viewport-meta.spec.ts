import { test, expect } from '@playwright/test';

test.describe('viewport meta tags', () => {
  test('map route enables viewport-fit=cover and disables zoom', async ({ page }) => {
    await page.goto('/');
    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).toContain('viewport-fit=cover');
    expect(viewport).toContain('maximum-scale=1');
    expect(viewport).toContain('user-scalable=no');
    await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
  });

  test('ar route enables viewport-fit=cover and disables zoom', async ({ page }) => {
    await page.goto('/ar');
    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).toContain('viewport-fit=cover');
    expect(viewport).toContain('maximum-scale=1');
    expect(viewport).toContain('user-scalable=no');
  });

  test('collection route uses default viewport-fit and keeps pinch zoom enabled', async ({
    page,
  }) => {
    await page.goto('/collection/0x0000000000000000000000000000000000000000');
    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    // Non-Map/AR routes inherit the root viewport, which intentionally omits
    // `viewport-fit=cover`. Text-centric containers (px-8 fixed) would clip
    // into landscape iPhone notch otherwise. See layout.tsx note.
    expect(viewport).not.toContain('viewport-fit=cover');
    expect(viewport).not.toContain('user-scalable=no');
    expect(viewport).not.toContain('maximum-scale=1');
  });
});
