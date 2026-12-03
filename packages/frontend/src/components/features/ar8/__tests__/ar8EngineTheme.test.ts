/**
 * ar8EngineTheme の単体テスト — NOROSI テーマ <style> をランタイム注入し、
 * エンジンが後から head にスタイルを注入しても常に「head の最後」を維持して
 * ソース順のタイに勝ち続けるモジュール（vendorCssNeutralizer と同パターン）。
 */
import { AR8_ENGINE_THEME_CSS, attachAr8EngineTheme } from '../ar8EngineTheme';

const STYLE_ID = 'norosi-ar8-engine-theme';

const flushObserver = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('ar8EngineTheme', () => {
  afterEach(() => {
    document.getElementById(STYLE_ID)?.remove();
    document.querySelectorAll('style[data-test-engine]').forEach((el) => el.remove());
  });

  it('injects the theme style as the LAST head element', () => {
    const cleanup = attachAr8EngineTheme();
    const style = document.getElementById(STYLE_ID);
    expect(style).not.toBeNull();
    expect(document.head.lastElementChild).toBe(style);
    cleanup();
  });

  it('re-appends itself to the end when an engine style lands later', async () => {
    const cleanup = attachAr8EngineTheme();
    const engineStyle = document.createElement('style');
    engineStyle.setAttribute('data-test-engine', '');
    engineStyle.textContent = '.prompt-box-8w { background-color: purple; }';
    document.head.appendChild(engineStyle); // engine wins the tie… for a microtask
    await flushObserver();
    expect(document.head.lastElementChild).toBe(document.getElementById(STYLE_ID));
    cleanup();
  });

  it('is idempotent across remounts (one element, by id)', () => {
    const cleanupA = attachAr8EngineTheme();
    cleanupA();
    const cleanupB = attachAr8EngineTheme();
    expect(document.querySelectorAll(`#${STYLE_ID}`)).toHaveLength(1);
    cleanupB();
  });

  it('cleanup removes the style and stops observing', async () => {
    const cleanup = attachAr8EngineTheme();
    cleanup();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    const engineStyle = document.createElement('style');
    engineStyle.setAttribute('data-test-engine', '');
    document.head.appendChild(engineStyle);
    await flushObserver();
    expect(document.getElementById(STYLE_ID)).toBeNull(); // not resurrected
  });

  it('the CSS covers the engine surfaces and hides the powered-by badges', () => {
    // 意匠の要点をピン留め: 白カード/Inter 化されたプロンプト、ui/Button 忠実の
    // 二重枠ボタン（2px solid 外枠＋Button.css と同一の 1px/1px gradient 破線）、
    // 本文 gray-500、powered-by 非表示（ライセンス検証済み）、紫 #7611B7 の残存なし。
    expect(AR8_ENGINE_THEME_CSS).toContain('.prompt-box-8w');
    expect(AR8_ENGINE_THEME_CSS).toContain('.button-primary-8w');
    expect(AR8_ENGINE_THEME_CSS).toContain('border: 2px solid #57534e');
    // Button.css の 1px dash / 1px gap を gradient で忠実再現（native dashed 禁止）
    expect(AR8_ENGINE_THEME_CSS).toMatch(
      /repeating-linear-gradient\(90deg, rgb\(87, 83, 78\) 0, rgb\(87, 83, 78\) 1px, transparent 1px, transparent 2px\)/,
    );
    expect(AR8_ENGINE_THEME_CSS).toMatch(
      /repeating-linear-gradient\(90deg, white 0, white 1px, transparent 1px, transparent 2px\)/,
    );
    expect(AR8_ENGINE_THEME_CSS).not.toMatch(/border:\s*1px dashed/);
    // 破線の位置 = solid 枠の内側から 4px（本家: L1 pad 2 + L2 border 1 + L2 pad 1）。
    // absolute の基準は padding box（border は除外済み）なので inset は 4px。
    // 6px にすると実 Button より隙間が 2px 広く見える（#278 ユーザー指摘）。
    expect(AR8_ENGINE_THEME_CSS).toMatch(/top: 4px;\s*right: 4px;\s*bottom: 4px;\s*left: 4px;/);
    expect(AR8_ENGINE_THEME_CSS).not.toMatch(/top: 6px;/);
    // モーダル本文 = アプリの text-gray-500（MintDialogContent と同一トーン）
    expect(AR8_ENGINE_THEME_CSS).toContain('#6a7282');
    // スピナー = MapControls と同じ回転（1s linear）へ再タイミング。
    // from の明示は必須: 省略すると 0% が下地の translate(-50%,-50%) から
    // 合成され、translate→rotate の行列補間でドリフトする（codex #277 P2）。
    expect(AR8_ENGINE_THEME_CSS).toContain('#loadImage');
    expect(AR8_ENGINE_THEME_CSS).toContain('norosi-ar8-spin 1s linear infinite');
    expect(AR8_ENGINE_THEME_CSS).toMatch(/from\s*\{\s*transform: rotate\(0deg\);/);
    // デスクトップ landing の書体上書き
    expect(AR8_ENGINE_THEME_CSS).toContain('.landing8-container *');
    expect(AR8_ENGINE_THEME_CSS).toContain('#requestingCameraPermissions');
    expect(AR8_ENGINE_THEME_CSS).toContain('#runtimeErrorContainer');
    expect(AR8_ENGINE_THEME_CSS).toMatch(
      /\.poweredby-img,\s*\.poweredby-img-8w,\s*\.landing8-attribution-logo\s*\{\s*display: none !important/,
    );
    expect(AR8_ENGINE_THEME_CSS).not.toContain('#7611B7');
    expect(AR8_ENGINE_THEME_CSS).not.toContain('Nunito');
  });
});
