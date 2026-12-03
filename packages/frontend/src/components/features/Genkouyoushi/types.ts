import type React from 'react';
import type { GenkouyoushiSize } from '@/lib/genkouyoushiTokens';

export interface FooterMetricItem {
  icon?: React.ReactNode | 'none';
  label?: string;
}

export interface GenkouyoushiFooterConfig {
  metrics?: FooterMetricItem[];
}

/**
 * iOS composition-safe mode のライフサイクル。
 * idle → (compositionstart) composing → (終了標識) settling → (静穏 reconcile) idle。
 * timedOutPendingEnd は prepareSubmit deadline 到達後の書込禁止 phase（回復遷移あり）。
 */
export type IOSCompositionPhase = 'idle' | 'composing' | 'settling' | 'timedOutPendingEnd';

/**
 * Genkouyoushi の imperative handle（React 19 ref-as-prop で受け取る）。
 *
 * prepareSubmit: 「終了標識（compositionend/blur）後の最終 DOM（イベント静穏）を待って
 * 確定本文を返す。期限超過時は最新 DOM をメモリ内 sanitize して採用」。
 * native IME の確定そのものは保証できない（WebKit #269922）。
 * 非 iOS / flag OFF では現在の確定値を即 resolve する。
 */
export interface GenkouyoushiHandle {
  prepareSubmit: () => Promise<string>;
}

export interface GenkouyoushiProps extends GenkouyoushiFooterConfig {
  size?: GenkouyoushiSize;
  value?: string;
  defaultValue?: string;
  onChange?: (manualText: string) => void;
  className?: string;
  style?: React.CSSProperties;
  textareaProps?: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
  /**
   * Display-only mode: hides the textarea and shows only the text grid.
   * Useful for rendering static text without input capabilities.
   */
  displayOnly?: boolean;
  /** prepareSubmit() を公開する imperative handle（React 19 ref-as-prop） */
  ref?: React.Ref<GenkouyoushiHandle>;
  /**
   * iOS composition-safe mode 専用: 変換中（未確定）テキストの有無を親へ通知する。
   * 空欄から最初の語を変換している間も送信ボタンを有効化できるようにするための契約。
   * 非 iOS / flag OFF では発火しない（挙動不変）。
   */
  onDraftStateChange?: (hasDraft: boolean) => void;
}
