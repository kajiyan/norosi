export const GENKOUYOUSHI_GRID = {
  cols: 9,
  rows: 6,
  totalCells: 54,
} as const;

export const GENKOUYOUSHI_PERFORMANCE = {
  debounceDelay: 16,
  throttleDelay: 100,
} as const;

export const GENKOUYOUSHI_COLORS = {
  border: '#57534e',
  textPrimary: '#0C0A09',
  textSecondary: '#57534e',
  caretPattern: 'rgba(120, 113, 108, 1)',
} as const;

/**
 * Android Chrome 対応設定
 *
 * Android Chrome では beforeinput の preventDefault() が IME 入力時に
 * 効かないため、input イベントでの検証・修正を行う
 */
export const GENKOUYOUSHI_ANDROID = {
  /** Android 対応を有効化（段階的リリース用 Feature Flag） */
  enabled: true,
  /** 検証のみモード（修正は行わない、デバッグ用） */
  validationOnly: false,
} as const;

/**
 * iOS WebKit 対応設定（composition-safe mode / Route B）
 *
 * iOS の IME（日本語変換）は composition 中〜直後に textarea.value /
 * setSelectionRange() を書き換えると変換が中断・キャレットが崩壊するため、
 * composition 境界での DOM 書込を quiescence（静穏）後の reconcile に遅延する。
 * 詳細設計: ~/.claude/plans/ios-mint-android-valiant-scroll.md
 */
export const GENKOUYOUSHI_IOS = {
  /**
   * iOS composition-safe mode の Feature Flag。false で legacy へ戻るのは
   * coordinator 系（DOM 不可侵・reconcile・prepareSubmit・draft 通知・削除委譲・
   * focus シード）のみ。全プラットフォーム仕様（セル結合セグメンテーション・
   * UTF-16 編集写像・maxLength 除去 + JS 上限・submit epoch ガード）は flag 対象外
   * で、戻すにはコミットの revert が必要
   */
  enabled: true,
  /** 最後の関連イベントからの静穏フレーム数（scheduleReconcile の rAF チェーン段数） */
  settleFrames: 2,
  /** prepareSubmit() の deadline（ms）。超過時は最新 DOM をメモリ内 sanitize して採用 */
  prepareSubmitDeadlineMs: 250,
} as const;
