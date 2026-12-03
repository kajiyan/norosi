import { test, expect, type Page } from '@playwright/test';
import { PNG } from 'pngjs';

/**
 * 3D 煙（norosiShaders.ts のリボンシェーダー）の実ブラウザ検証
 *
 * /dev/norosi-3d を Chromium で描画し、スクリーンショットのピクセルで
 * (a) 既定の見た目が先端まで描かれていること（既定 topAlpha 0.25 = 先端は半透明、
 * オーナーが 2026-11-06 に選んだ値）、(b) topAlpha=1 なら先端まで不透明に描かれること、
 * (c) 芯（coreWidth）を入れると文字帯の背後が埋まること、を検証する。
 *
 * ステージは 420×640、青一色（bg=blue）の上に 2×16 の柱を平行投影で 80×640px
 * （中心 x=210）に描く。青背景の上では b = α·c_b + (1−α)·255 で、煙の色は
 * どれも c_b ≤ 205 なので `b <= 210` なら α ≳ 0.8、`r >= 150` で煙の色が乗っている
 * （背景 r=0、白文字は b=255 で弾かれる）。
 */

const STAGE_CENTER_X = 210;
/** Rows just under the tip (the stroke ends 2σ inside the plane, then blurs). */
const TIP_ROWS = { from: 32, to: 96 };
/** Smoke pixels each tip row must have: the ribbon bundle is ~30 px wide there. */
const MIN_TIP_PIXELS_PER_ROW = 6;
/** The text band (0.76 × 80 px) minus 4 px, over 10–90 % of the height. */
const BAND_X = { from: 184, to: 236 };
const BAND_Y = { from: 64, to: 576 };
const MIN_OPAQUE_RATIO = 0.97;

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'the shader check runs on Chromium only (hardware GL launch flags)',
);

test.use({
  launchOptions: {
    args: process.platform === 'darwin' ? ['--use-angle=metal'] : ['--use-gl=angle'],
  },
});

/** SwiftShader / llvmpipe 検出（norosi-smoke-parity.spec.ts と同じ理由でスキップ） */
async function isSoftwareGL(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(
      ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    return /swiftshader|software|llvmpipe/i.test(renderer);
  });
}

async function captureStage(page: Page, query: string): Promise<PNG> {
  await page.goto(`/dev/norosi-3d?bg=blue&text=&${query}`);
  const stage = page.getByTestId('norosi-3d-stage');
  await expect(stage.locator('canvas')).toBeVisible();
  // a few frames so the first render and the dash animation have run
  await page.waitForTimeout(1500);
  return PNG.sync.read(await stage.screenshot({ scale: 'css' }));
}

function pixel(shot: PNG, x: number, y: number): [number, number, number] {
  const i = (y * shot.width + x) * 4;
  return [shot.data[i], shot.data[i + 1], shot.data[i + 2]];
}

const isSmoke = ([r, , b]: [number, number, number]) => b <= 210 && r >= 150;
const isBackground = ([r, g, b]: [number, number, number]) => b > 200 && r < 40 && g < 40;

function assertDrawn(shot: PNG): void {
  let nonBackground = 0;
  for (let y = 0; y < shot.height; y++) {
    for (let x = 0; x < shot.width; x++) if (!isBackground(pixel(shot, x, y))) nonBackground++;
  }
  expect(nonBackground / (shot.width * shot.height)).toBeGreaterThan(0.02);
}

/** Every row under the tip has at least MIN_TIP_PIXELS_PER_ROW pixels passing `test`. */
function assertTipRows(
  shot: PNG,
  test: (p: [number, number, number]) => boolean,
  what: string,
): void {
  const thinRows: number[] = [];
  for (let y = TIP_ROWS.from; y <= TIP_ROWS.to; y++) {
    let count = 0;
    for (let x = STAGE_CENTER_X - 40; x <= STAGE_CENTER_X + 40; x++) {
      if (test(pixel(shot, x, y))) count++;
    }
    if (count < MIN_TIP_PIXELS_PER_ROW) thinRows.push(y);
  }
  expect(thinRows, `rows under the tip without ${what}: ${thinRows.join(',')}`).toEqual([]);
}

const assertTipDrawn = (shot: PNG) => assertTipRows(shot, (p) => !isBackground(p), 'any smoke');
const assertTipOpaque = (shot: PNG) => assertTipRows(shot, isSmoke, 'opaque smoke');

function assertBandOpaque(shot: PNG): void {
  let total = 0;
  let opaque = 0;
  for (let y = BAND_Y.from; y <= BAND_Y.to; y++) {
    for (let x = BAND_X.from; x <= BAND_X.to; x++) {
      total++;
      if (isSmoke(pixel(shot, x, y))) opaque++;
    }
  }
  console.log(`[norosi-3d] band opaque ratio=${((opaque / total) * 100).toFixed(2)}%`);
  expect(opaque / total).toBeGreaterThanOrEqual(MIN_OPAQUE_RATIO);
}

test.describe.configure({ mode: 'serial' });

test.describe('Norosi 3D ribbon smoke', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(
      await isSoftwareGL(page),
      'software GL (SwiftShader) has a known canvas presentation artifact — needs a hardware-backed renderer',
    );
  });

  test('the default look is drawn up to the tip (high LOD)', async ({ page }) => {
    const shot = await captureStage(page, 'lod=high&color=1');
    assertDrawn(shot);
    assertTipDrawn(shot);
  });

  test('topAlpha=1 keeps the tip opaque (high LOD)', async ({ page }) => {
    assertTipOpaque(await captureStage(page, 'lod=high&color=1&topAlpha=1'));
  });

  test('topAlpha=1 keeps the tip opaque at low LOD with a light token colour', async ({ page }) => {
    const shot = await captureStage(page, 'lod=low&color=3&topAlpha=1');
    assertDrawn(shot);
    assertTipOpaque(shot);
  });

  test('a core strip fills the text band behind the marquee', async ({ page }) => {
    assertBandOpaque(await captureStage(page, 'lod=high&color=1&coreWidth=0.8&topAlpha=1'));
  });
});
