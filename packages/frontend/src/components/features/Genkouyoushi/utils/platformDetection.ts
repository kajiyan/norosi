/**
 * プラットフォーム検出ユーティリティ
 *
 * Android Chrome では beforeinput の preventDefault() が IME 入力時に
 * 効かないため、プラットフォームを検出して処理を分岐する
 *
 * @see https://github.com/w3c/input-events/issues/92
 * @see https://github.com/ianstormtaylor/slate/pull/4988
 */
import { GENKOUYOUSHI_IOS } from '../constants';

/**
 * Android デバイスかどうかを判定
 */
export const isAndroid = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent);
};

/**
 * Android Chrome ブラウザかどうかを判定
 *
 * Samsung Internet や WebView を除外するために、より厳密に判定
 * - Samsung Internet: UA に "SamsungBrowser" が含まれる
 * - WebView: UA に "wv" が含まれる
 * - Edge: UA に "EdgA" が含まれる（Android 版 Edge）
 *
 * @see https://developer.chrome.com/docs/multidevice/user-agent/
 */
export const isAndroidChrome = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;

  // Android + Chrome が必須
  const isAndroidWithChrome = /Android/i.test(ua) && /Chrome/i.test(ua);
  if (!isAndroidWithChrome) return false;

  // Samsung Internet を除外（UA に SamsungBrowser が含まれる）
  if (/SamsungBrowser/i.test(ua)) return false;

  // WebView を除外（UA に wv が含まれる）
  if (/\bwv\b/i.test(ua)) return false;

  // Android 版 Edge を除外（UA に EdgA が含まれる）
  if (/EdgA/i.test(ua)) return false;

  return true;
};

/**
 * Android WebView かどうかを判定
 */
export const isAndroidWebView = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /Android/i.test(ua) && /wv/i.test(ua);
};

/**
 * iOS（WebKit）かどうかを判定
 *
 * iOS 上のブラウザは全て WebKit（iOS Chrome/Edge 含む）で IME パイプラインを共有する
 * ため、ブラウザ名ではなく OS で判定する。iPadOS 13+ は UA が MacIntel を名乗るため
 * maxTouchPoints で識別する（Norosi2D/utils/platformPerf.ts の isIOSWebKit と同ロジック。
 * 機能の独立性のため import はせず複製）。
 */
export const isIOS = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
  );
};

/**
 * beforeinput の preventDefault() が信頼できるかどうか
 *
 * Android Chrome/WebView では IME 入力時に insertCompositionText が
 * non-cancelable であるため、preventDefault() が効かない
 */
export const isBeforeInputReliable = (): boolean => {
  // Android Chrome/WebView では信頼できない
  return !isAndroidChrome() && !isAndroidWebView();
};

/**
 * キャッシュされたプラットフォーム情報
 * 毎回 UserAgent をパースするのを避けるため
 */
let cachedPlatformInfo: {
  isAndroid: boolean;
  isAndroidChrome: boolean;
  isAndroidWebView: boolean;
  isBeforeInputReliable: boolean;
  isIOS: boolean;
} | null = null;

/**
 * プラットフォーム情報を取得（キャッシュ付き）
 *
 * 注意: 呼び出しはイベントハンドラ / effect 内に限定すること（SSR で最初に呼ぶと
 * navigator 不在の all-false がキャッシュされる。既存 Android 分岐と同じ規約）。
 */
export const getPlatformInfo = () => {
  if (cachedPlatformInfo) {
    return cachedPlatformInfo;
  }

  cachedPlatformInfo = {
    isAndroid: isAndroid(),
    isAndroidChrome: isAndroidChrome(),
    isAndroidWebView: isAndroidWebView(),
    isBeforeInputReliable: isBeforeInputReliable(),
    isIOS: isIOS(),
  };

  return cachedPlatformInfo;
};

/**
 * iOS composition-safe mode（Route B）が有効かどうか。
 * `GENKOUYOUSHI_IOS.enabled = false` で不活性になるのは iOS composition-safe mode
 * （coordinator の DOM 不可侵・quiescence reconcile・prepareSubmit の blur 誘発・
 * draft 通知・native 削除委譲・focus シード）のみ。全プラットフォーム仕様
 * （書記素セル結合・UTF-16 編集写像・maxLength 除去 + JS 上限・submit epoch ガード）
 * はこの flag の対象外で、戻すにはコミットの revert が必要。
 */
export const isIOSCompositionModeEnabled = (): boolean => {
  // 循環 import 回避のため動的 require はせず、constants は同 feature 内なので直接参照する
  return GENKOUYOUSHI_IOS.enabled && getPlatformInfo().isIOS;
};

/**
 * テスト用: キャッシュをクリア
 */
export const clearPlatformCache = (): void => {
  cachedPlatformInfo = null;
};
