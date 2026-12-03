import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

/**
 * Norosi2D WebGL/CSS レンダラのパリティ検証（Issue #290）
 *
 * 同一シード・静止フレームの煙を CSS 参照フィルタと WebGL パイプラインの
 * 両方でレンダリングし、pixel-diff で見た目の一致を検証する。
 *
 * 決定性の担保:
 * - Math.random をシード付き LCG に差し替え（波形の amp/freq/phase を固定）
 * - reducedMotion: 'reduce' エミュレーション（静止フレーム = 位相固定）
 *
 * Chromium は CSS 参照フィルタを GPU 実行するため、この比較は
 * 「仕様どおりの CSS フィルタ」対「WebGL 移植」の照合として機能する。
 */

/** 差分許容率: AA・ブラー解像度差による境界画素のゆらぎを許容 */
const MAX_DIFF_RATIO = 0.02;
/** pixelmatch の per-pixel 色差しきい値 (0-1) */
const PIXEL_THRESHOLD = 0.1;

// このパリティ契約は「Chromium が GPU 実行する CSS 参照フィルタ」を基準に
// エンコードされている。playwright.config.ts 側で非 Chromium プロジェクトは
// このスペックを testIgnore 済み。将来プロジェクトが増えた場合の保険:
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'CSS-vs-WebGL parity contract is encoded for Chromium/ANGLE only',
);

// SwiftShader（headless 既定のソフトウェア GL）には canvas 下端 ~40px の
// プレゼンテーション欠けアーティファクトがあるため実 GPU で実行する
// （実ユーザー環境 = iOS Metal / デスクトップ GPU では発生しない。
// ANGLE Metal 検証済み: バッファ内容は SwiftShader でも正しい）
test.use({
  launchOptions: {
    args: process.platform === 'darwin' ? ['--use-angle=metal'] : ['--use-gl=angle'],
  },
});

/**
 * ソフトウェア GL (SwiftShader / llvmpipe) 検出
 *
 * `--use-angle` はバックエンドを要求するだけでハードウェア選択を保証しない
 * （GPU の無い Linux CI では ANGLE 要求でも SwiftShader に落ちる）。
 * 実測レンダラ文字列: SwiftShader → "ANGLE (Google, Vulkan ... SwiftShader ...)",
 * Metal → "ANGLE (Apple, ANGLE Metal Renderer: ...)"
 */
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

async function seedAndFreeze(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    let seed = 0x9e3779b9 >>> 0;
    Math.random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  });
}

async function captureStage(page: Page, mode: 'css' | 'webgl'): Promise<PNG> {
  await page.goto(`/dev/norosi-parity?smoke=${mode}`);
  const stage = page.getByTestId('parity-stage');
  const canvases = stage.locator('canvas');
  // webgl モードでは canvas が2枚（隠しソース + 出力）、css では1枚。
  // 枚数を必須にする: WebGL2 不可や実行時フォールバックで ?smoke=webgl が
  // css に silent-downgrade すると「CSS 対 CSS」の自明比較で偽合格するため
  if (mode === 'webgl') {
    await expect(canvases).toHaveCount(2);
    await expect(canvases.first()).toBeHidden(); // 隠し Paper.js ソース
  } else {
    await expect(canvases).toHaveCount(1);
  }
  await expect(canvases.last()).toBeVisible();
  // Paper.js がソース canvas に実際に描くまで待つ（2D なので直接読める。
  // dev サーバーの初回コンパイル遅延にも頑健）
  await page.waitForFunction(
    () => {
      const canvas = document.getElementById('norosi-parity-canvas') as HTMLCanvasElement | null;
      if (!canvas || canvas.width === 0) return false;
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      const { data } = ctx.getImageData(0, 0, canvas.width, Math.min(canvas.height, 400));
      for (let i = 0; i < data.length; i += 397 * 4) {
        // 白背景でも透明でもない画素 = 波が描かれた
        if (data[i + 3] > 0 && (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250)) {
          return true;
        }
      }
      return false;
    },
    undefined,
    { timeout: 30000 },
  );
  // (webgl) パイプラインの後続フレーム + CSS フィルタの適用安定を待つ
  await page.waitForTimeout(500);
  // 撮影直前の再確認: 待機中に GL コンテキスト喪失 → css フォールバックが
  // 起きていればここで検知される
  await expect(canvases).toHaveCount(mode === 'webgl' ? 2 : 1);
  return PNG.sync.read(await stage.screenshot());
}

// dev サーバーの初回コンパイルを並列 worker で奪い合わないよう直列実行
test.describe.configure({ mode: 'serial' });

test.describe('Norosi2D smoke renderer parity', () => {
  test.beforeEach(async ({ page }) => {
    // --use-angle はハードウェア選択を保証しない（GPU 無し環境では SwiftShader に
    // フォールバック）。既知アーティファクトによる偽失敗を避けるため skip する
    test.skip(
      await isSoftwareGL(page),
      'software GL (SwiftShader) has a known canvas presentation artifact — parity needs a hardware-backed renderer',
    );
  });

  test('webgl output matches the css reference filter', async ({ page }) => {
    await seedAndFreeze(page);

    const cssShot = await captureStage(page, 'css');
    const webglShot = await captureStage(page, 'webgl');

    expect(webglShot.width).toBe(cssShot.width);
    expect(webglShot.height).toBe(cssShot.height);

    const diff = new PNG({ width: cssShot.width, height: cssShot.height });
    const diffPixels = pixelmatch(
      cssShot.data,
      webglShot.data,
      diff.data,
      cssShot.width,
      cssShot.height,
      { threshold: PIXEL_THRESHOLD },
    );
    const diffRatio = diffPixels / (cssShot.width * cssShot.height);
    console.log(`[parity] diffPixels=${diffPixels} ratio=${(diffRatio * 100).toFixed(3)}%`);
    fs.writeFileSync('test-results/parity-css.png', PNG.sync.write(cssShot));
    fs.writeFileSync('test-results/parity-webgl.png', PNG.sync.write(webglShot));
    fs.writeFileSync('test-results/parity-diff.png', PNG.sync.write(diff));

    if (diffRatio >= MAX_DIFF_RATIO) {
      await test.info().attach('css', { body: PNG.sync.write(cssShot), contentType: 'image/png' });
      await test
        .info()
        .attach('webgl', { body: PNG.sync.write(webglShot), contentType: 'image/png' });
      await test.info().attach('diff', { body: PNG.sync.write(diff), contentType: 'image/png' });
    }

    expect(diffRatio).toBeLessThan(MAX_DIFF_RATIO);
  });

  test('webgl mode renders non-blank output', async ({ page }) => {
    await seedAndFreeze(page);
    const webglShot = await captureStage(page, 'webgl');

    // 全白（何も描かれていない）でないことを確認 — dirty-flag 競合の回帰検知
    let nonWhite = 0;
    for (let i = 0; i < webglShot.data.length; i += 4) {
      if (webglShot.data[i] < 250 || webglShot.data[i + 1] < 250 || webglShot.data[i + 2] < 250) {
        nonWhite++;
      }
    }
    expect(nonWhite / (webglShot.width * webglShot.height)).toBeGreaterThan(0.05);
  });
});
