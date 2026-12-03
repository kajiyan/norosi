import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  buildIosWrapMapsUtf16,
  applyCompositionDiff,
  clampManualToGrid,
  isCollapsedDeletionAtAutoBreak,
  type IosBaselineSnapshot,
  type IosWrapMapsUtf16,
} from '@/lib/genkouyoushiIosText';
import { calculateCaretCellIndex } from '@/lib/genkouyoushiText';
import { GENKOUYOUSHI_GRID, GENKOUYOUSHI_IOS } from '../constants';
import { isIOSCompositionModeEnabled } from '../utils/platformDetection';
import { debugLog } from '../debugUtils';
import type { IOSCompositionPhase } from '../types';
import type { GenkouyoushiInputRefs } from './useGenkouyoushiInputRefs';

/**
 * iOS composition-safe mode（Route B）の coordinator。
 *
 * 設計: ~/.claude/plans/ios-mint-android-valiant-scroll.md（改訂9版 + Phase 0 判定）
 *
 * 原則:
 * - composition 中〜静穏までは textarea.value / setSelectionRange を一切書かない。
 *   DOM 書込許可は「endObserved 済み settling reconcile が quiescence を満たした時」
 *   または「activeElement !== textarea」のみ。
 * - manual テキストの復元は列位置ヒューリスティック（strip）ではなく、
 *   baseline snapshot への UTF-16 diff（applyCompositionDiff）で行う。
 * - composition の終了標識は compositionend / blur / disabled / 明確な非 composition
 *   beforeinput のみ。時間経過や inputType 単独では書込を許可しない。
 *
 * 非 iOS / flag OFF では全メソッドが不活性（no-op / false）で、既存経路の
 * observable behavior は変わらない。
 */

/** composition 由来のイベントか（進行中/確定チャンクの別は分類側で扱う） */
const isCompositionRelatedEvent = (native: {
  isComposing?: boolean;
  inputType?: string;
}): boolean =>
  native.isComposing === true ||
  native.inputType === 'insertCompositionText' ||
  native.inputType === 'deleteCompositionText' ||
  native.inputType === 'insertFromComposition';

interface CommittedModel {
  manualText: string;
  maps: IosWrapMapsUtf16;
}

interface ViewModel {
  manualText: string;
  renderedText: string;
  /** 現在 DOM の UTF-16 境界 → view manual の UTF-16 境界 */
  domToManualUtf16: number[];
}

interface PendingSubmit {
  promise: Promise<string>;
  resolve: (text: string) => void;
  deadlineTimer: ReturnType<typeof setTimeout>;
}

interface UseIOSCompositionCoordinatorProps {
  refs: GenkouyoushiInputRefs;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** 現在の確定値（親 value / 内部 state）。外部リセット追従に使う */
  manualText: string;
  setManualText: (text: string) => void;
  setDisplayedText: (text: string) => void;
  setCaretIndex: (index: number | null) => void;
  isFocusedRef: React.RefObject<boolean>;
  onDraftStateChange?: (hasDraft: boolean) => void;
}

const { cols, rows } = GENKOUYOUSHI_GRID;

export const useIOSCompositionCoordinator = ({
  refs,
  textareaRef,
  manualText,
  setManualText,
  setDisplayedText,
  setCaretIndex,
  isFocusedRef,
  onDraftStateChange,
}: UseIOSCompositionCoordinatorProps) => {
  const phaseRef = useRef<IOSCompositionPhase>('idle');
  const sessionRef = useRef({ epoch: 0, endObserved: false });
  const focusEpochRef = useRef(0);
  /** post-end token: 「同一 focusEpoch で終了標識を観測済み・未失効」の証 */
  const postEndTokenRef = useRef<{ focusEpoch: number } | null>(null);
  const pendingNormalizeRef = useRef(false);

  const committedRef = useRef<CommittedModel | null>(null);
  const viewRef = useRef<ViewModel | null>(null);
  const baselineRef = useRef<IosBaselineSnapshot | null>(null);
  const activeSnapshotRef = useRef<IosBaselineSnapshot | null>(null);

  /** 保留中の quiescence rAF チェーンの現段 id（settleFrames 段。cancel は現段のみで足りる） */
  const pendingReconcileRafRef = useRef<number | null>(null);
  const pendingSubmitRef = useRef<PendingSubmit | null>(null);
  const hasDraftRef = useRef(false);

  const manualTextRef = useRef(manualText);
  manualTextRef.current = manualText;
  const onDraftStateChangeRef = useRef(onDraftStateChange);
  onDraftStateChangeRef.current = onDraftStateChange;
  // setManualText（＝親の onChange 経由）は identity が不安定になり得る。
  // dep に取ると coordinator と imperative handle が毎レンダー再生成されるため
  // ref 経由で参照する（coordinator の identity を通常再レンダーで不変に保つ）
  const setManualTextRef = useRef(setManualText);
  setManualTextRef.current = setManualText;

  /** SSR セーフな lazy 判定（イベント/effect 内でのみ評価される） */
  const iosModeRef = useRef<boolean | null>(null);
  const ios = useCallback((): boolean => {
    if (iosModeRef.current === null) {
      iosModeRef.current = isIOSCompositionModeEnabled();
    }
    return iosModeRef.current;
  }, []);

  // ---- 内部モデル -----------------------------------------------------------

  const ensureModels = useCallback((): {
    committed: CommittedModel;
    baseline: IosBaselineSnapshot;
  } => {
    if (!committedRef.current || !baselineRef.current) {
      const maps = buildIosWrapMapsUtf16(manualTextRef.current, cols, rows);
      committedRef.current = { manualText: manualTextRef.current, maps };
      baselineRef.current = {
        domValue: maps.renderedText,
        manualText: manualTextRef.current,
        domToManualUtf16: maps.renderedToManualUtf16,
        isNormalized: true,
      };
    }
    return { committed: committedRef.current, baseline: baselineRef.current };
  }, []);

  const notifyDraft = useCallback((manual: string) => {
    const hasDraft = manual.length > 0;
    if (hasDraftRef.current !== hasDraft) {
      hasDraftRef.current = hasDraft;
      onDraftStateChangeRef.current?.(hasDraft);
    }
  }, []);

  /** 正規化済み commit（DOM === rendered(manual) が成立している/させた時） */
  const commitNormalized = useCallback((manual: string): CommittedModel => {
    const maps = buildIosWrapMapsUtf16(manual, cols, rows);
    committedRef.current = { manualText: manual, maps };
    baselineRef.current = {
      domValue: maps.renderedText,
      manualText: manual,
      domToManualUtf16: maps.renderedToManualUtf16,
      isNormalized: true,
    };
    pendingNormalizeRef.current = false;
    return committedRef.current;
  }, []);

  /** DOM 不書込 rebase（domValue ≠ rendered(manual) のまま baseline を張り直す） */
  const commitUnnormalized = useCallback(
    (domValue: string, manual: string, domToManualUtf16: number[]) => {
      committedRef.current = {
        manualText: manual,
        maps: buildIosWrapMapsUtf16(manual, cols, rows),
      };
      baselineRef.current = { domValue, manualText: manual, domToManualUtf16, isNormalized: false };
      pendingNormalizeRef.current = true;
    },
    [],
  );

  /** state（親 onChange）へ反映。commit 済みモデルが先、onChange は後（契約） */
  const emitManualText = useCallback(
    (manual: string) => {
      if (manual !== manualTextRef.current) {
        refs.skipNextSyncRef.current = true;
        setManualTextRef.current(manual);
      }
    },
    [refs],
  );

  // ---- view（変換中表示）----------------------------------------------------

  /** DOM を読み取り専用で view/表示へ反映（throttle なし直接。DOM には書かない） */
  const pushView = useCallback(
    (el: HTMLTextAreaElement): ViewModel => {
      const { baseline } = ensureModels();
      const snapshot = activeSnapshotRef.current ?? baseline;
      const applied = applyCompositionDiff(snapshot, el.value);
      const maps = buildIosWrapMapsUtf16(applied.manualText, cols, rows);
      const view: ViewModel = {
        manualText: applied.manualText,
        renderedText: maps.renderedText,
        domToManualUtf16: applied.domToManualUtf16,
      };
      viewRef.current = view;
      setDisplayedText(maps.renderedText);
      notifyDraft(applied.manualText);
      return view;
    },
    [ensureModels, notifyDraft, setDisplayedText],
  );

  /** 変換中 caret: 現在 DOM の selection → 合成写像 → 正規化 rendered のセル */
  const updateCaretFromView = useCallback(
    (el: HTMLTextAreaElement, options?: { forceFocused?: boolean }) => {
      const view = viewRef.current ?? pushView(el);
      if (!options?.forceFocused && !isFocusedRef.current) {
        setCaretIndex(null);
        return;
      }
      const selStart = el.selectionStart ?? el.value.length;
      const clamped = Math.min(Math.max(selStart, 0), view.domToManualUtf16.length - 1);
      const manualBoundary = Math.min(
        view.domToManualUtf16[clamped] ?? view.manualText.length,
        view.manualText.length,
      );
      const maps = buildIosWrapMapsUtf16(view.manualText, cols, rows);
      const renderedSel = maps.manualToRenderedUtf16[manualBoundary] ?? maps.renderedText.length;
      setCaretIndex(calculateCaretCellIndex(maps.renderedText, renderedSel, cols, rows));
    },
    [isFocusedRef, pushView, setCaretIndex],
  );

  // ---- quiescence / reconcile ----------------------------------------------

  const cancelReconcile = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (pendingReconcileRafRef.current !== null) {
      window.cancelAnimationFrame(pendingReconcileRafRef.current);
      pendingReconcileRafRef.current = null;
    }
  }, []);

  const resolvePendingSubmit = useCallback((text: string) => {
    const pending = pendingSubmitRef.current;
    if (pending) {
      clearTimeout(pending.deadlineTimer);
      pendingSubmitRef.current = null;
      pending.resolve(text);
    }
  }, []);

  /**
   * 静穏後の reconcile。書込条件（呼出時に保証されていること）:
   * - rAF chain 経由 = 「endObserved 済み settling の quiescence 充足」
   * - または activeElement !== textarea（blur/disabled 経由）
   * allowDomWrite=false は deadline 経路（メモリ内のみ）。
   */
  const reconcile = useCallback(
    (writeSelection: boolean, allowDomWrite: boolean) => {
      if (phaseRef.current !== 'settling') return;
      cancelReconcile();
      const el = textareaRef.current;
      const { committed, baseline } = ensureModels();
      if (!el) {
        phaseRef.current = 'idle';
        activeSnapshotRef.current = null;
        resolvePendingSubmit(committed.manualText);
        return;
      }

      const domValue = el.value;
      const selStart = el.selectionStart ?? domValue.length;
      const snapshot = activeSnapshotRef.current ?? baseline;
      const applied = applyCompositionDiff(snapshot, domValue);
      const manual = clampManualToGrid(applied.manualText, cols, rows);
      const maps = buildIosWrapMapsUtf16(manual, cols, rows);
      const needsDomWrite = domValue !== maps.renderedText;

      const clampedSel = Math.min(Math.max(selStart, 0), applied.domToManualUtf16.length - 1);
      const manualCaret = Math.min(
        applied.domToManualUtf16[clampedSel] ?? manual.length,
        manual.length,
      );
      const renderedCaret = maps.manualToRenderedUtf16[manualCaret] ?? maps.renderedText.length;

      const prevManual = committed.manualText;

      setDisplayedText(maps.renderedText);
      notifyDraft(manual);

      if (needsDomWrite && allowDomWrite) {
        el.value = maps.renderedText; // 安全点での唯一の value 書込
        if (writeSelection && document.activeElement === el) {
          // selection 書込は最終手段かつ focus 中のみ・1 回だけ（blur 経由では書かない）
          el.setSelectionRange(renderedCaret, renderedCaret);
        }
        commitNormalized(manual);
      } else if (needsDomWrite) {
        commitUnnormalized(domValue, manual, applied.domToManualUtf16);
      } else {
        commitNormalized(manual);
      }

      viewRef.current = {
        manualText: manual,
        renderedText: maps.renderedText,
        domToManualUtf16: baselineRef.current!.isNormalized
          ? maps.renderedToManualUtf16
          : applied.domToManualUtf16,
      };

      if (manual !== prevManual) {
        emitManualText(manual);
      }

      if (writeSelection) {
        const finalSel = needsDomWrite && allowDomWrite ? renderedCaret : selStart;
        if (isFocusedRef.current) {
          const view = viewRef.current;
          const c = Math.min(Math.max(finalSel, 0), view.domToManualUtf16.length - 1);
          const mb = Math.min(view.domToManualUtf16[c] ?? manual.length, manual.length);
          const rs = maps.manualToRenderedUtf16[mb] ?? maps.renderedText.length;
          setCaretIndex(calculateCaretCellIndex(maps.renderedText, rs, cols, rows));
        }
      }

      // composition 中に記録された削除 ref の汚染除去
      refs.lastDeleteKeyRef.current = null;
      refs.keydownSelStartRef.current = null;
      refs.keydownSelEndRef.current = null;

      activeSnapshotRef.current = null;
      phaseRef.current = 'idle';
      debugLog('🍏 iOS reconcile done', {
        manual: manual.slice(0, 30),
        needsDomWrite,
        allowDomWrite,
      });
      resolvePendingSubmit(manual);
    },
    [
      cancelReconcile,
      commitNormalized,
      commitUnnormalized,
      emitManualText,
      ensureModels,
      isFocusedRef,
      notifyDraft,
      refs,
      resolvePendingSubmit,
      setCaretIndex,
      setDisplayedText,
      textareaRef,
    ],
  );

  /**
   * 「最後の関連イベントから settleFrames 静穏」で reconcile を(再)予約する。
   * チェーン段数は GENKOUYOUSHI_IOS.settleFrames から取る（実機チューニング用の knob）
   */
  const scheduleReconcile = useCallback(() => {
    if (typeof window === 'undefined') return;
    cancelReconcile();
    let remaining = Math.max(1, GENKOUYOUSHI_IOS.settleFrames);
    const step = () => {
      pendingReconcileRafRef.current = null;
      remaining -= 1;
      if (remaining <= 0) {
        reconcile(true, true);
        return;
      }
      pendingReconcileRafRef.current = window.requestAnimationFrame(step);
    };
    pendingReconcileRafRef.current = window.requestAnimationFrame(step);
  }, [cancelReconcile, reconcile]);

  // ---- 遷移 -----------------------------------------------------------------

  const invalidateToken = useCallback(() => {
    postEndTokenRef.current = null;
  }, []);

  /** 終了標識の共通処理: endObserved・token 発行・settling へ */
  const markEndObserved = useCallback(
    (schedule: boolean) => {
      sessionRef.current.endObserved = true;
      postEndTokenRef.current = { focusEpoch: focusEpochRef.current };
      phaseRef.current = 'settling';
      if (schedule) scheduleReconcile();
    },
    [scheduleReconcile],
  );

  /**
   * 未 commit の view を DOM 不書込でメモリ commit し、現在 DOM を新 baseline に rebase する。
   * 連続変換（settling/composing 中の compositionstart）・終了遷移・timedOut 回復で共有。
   */
  const memoryCommitAndRebase = useCallback(
    (el: HTMLTextAreaElement) => {
      const { baseline } = ensureModels();
      const snapshot = activeSnapshotRef.current ?? baseline;
      const applied = applyCompositionDiff(snapshot, el.value);
      const manual = clampManualToGrid(applied.manualText, cols, rows);
      commitUnnormalized(el.value, manual, applied.domToManualUtf16);
      activeSnapshotRef.current = baselineRef.current;
      emitManualText(manual);
      notifyDraft(manual);
    },
    [commitUnnormalized, emitManualText, ensureModels, notifyDraft],
  );

  /** composing へ（startless 含む）。DOM 不可侵を維持したまま進行中状態に入る */
  const enterComposing = useCallback(() => {
    cancelReconcile();
    const { baseline } = ensureModels();
    sessionRef.current = { epoch: sessionRef.current.epoch + 1, endObserved: false };
    invalidateToken();
    if (!activeSnapshotRef.current) {
      // input 起点の再開でも「事後 DOM」を基準にしない — 常設 baseline を diff 基準にする
      activeSnapshotRef.current = baseline;
    }
    phaseRef.current = 'composing';
  }, [cancelReconcile, ensureModels, invalidateToken]);

  /** startless/composing/timedOut からの終了遷移（明確な非 composition beforeinput / 回復） */
  const finalizeToSettling = useCallback(
    (el: HTMLTextAreaElement) => {
      cancelReconcile();
      memoryCommitAndRebase(el);
      refs.isComposingRef.current = false;
      markEndObserved(true);
    },
    [cancelReconcile, markEndObserved, memoryCommitAndRebase, refs],
  );

  // ---- 公開: lifecycle ハンドラ ---------------------------------------------

  const onCompositionStart = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!ios()) return;
      // 開始時 commit & rebase: 前セッションの未 commit view を確定してから新セッションへ
      if (phaseRef.current !== 'idle' && activeSnapshotRef.current) {
        cancelReconcile();
        memoryCommitAndRebase(el);
      } else {
        ensureModels();
        activeSnapshotRef.current = null;
      }
      enterComposing();
      debugLog('🍏 iOS compositionstart', { epoch: sessionRef.current.epoch });
    },
    [cancelReconcile, enterComposing, ensureModels, ios, memoryCommitAndRebase],
  );

  const onCompositionEnd = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!ios()) return;
      // W4 抑止: value 書込・setManualText・skipNextSync/ignoreThrottled・
      // debouncedCaretUpdate は行わず、view push + 静穏予約のみ（空 compositionend も安全）
      pushView(el);
      markEndObserved(true);
      debugLog('🍏 iOS compositionend → settling');
    },
    [ios, markEndObserved, pushView],
  );

  const onFocus = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!ios()) return;
      focusEpochRef.current += 1;
      invalidateToken();
      if (phaseRef.current === 'timedOutPendingEnd') {
        // 回復: rebase & settle → 静穏 reconcile → idle
        finalizeToSettling(el);
        return;
      }
      if (phaseRef.current === 'idle') {
        // 初回マウント（value 付き）や外部リセット後は DOM が未シードのことがある
        // （textarea は defaultValue を持たず、W1/W2 は domManual 不一致時に書かない）。
        // 不一致 DOM をそのまま diff すると「全削除」と誤認して表示が消えるため、
        // 親 value を正として DOM を正規化してから view を導出する。
        // idle の focus は composition 開始前なので DOM 書込の安全点。
        if (committedRef.current && committedRef.current.manualText !== manualTextRef.current) {
          committedRef.current = null;
          baselineRef.current = null;
        }
        const { committed, baseline } = ensureModels();
        if (el.value !== baseline.domValue) {
          const rendered = committed.maps.renderedText;
          el.value = rendered;
          el.setSelectionRange(rendered.length, rendered.length);
          commitNormalized(committed.manualText);
        }
      }
      pushView(el);
      updateCaretFromView(el, { forceFocused: true });
    },
    [
      commitNormalized,
      ensureModels,
      finalizeToSettling,
      invalidateToken,
      ios,
      pushView,
      updateCaretFromView,
    ],
  );

  const onBlur = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!ios()) return;
      if (phaseRef.current === 'composing' || phaseRef.current === 'timedOutPendingEnd') {
        // compositionend 不発対策: blur は終了標識。確定イベントが blur の後に届く端末が
        // あるため即 reconcile はせず activity として静穏に合流させる
        refs.isComposingRef.current = false;
        markEndObserved(true);
        return;
      }
      if (phaseRef.current === 'settling') {
        scheduleReconcile();
        return;
      }
      // idle: pendingNormalize があれば安全に正規化（activeElement はもう textarea でない）
      if (pendingNormalizeRef.current) {
        const { baseline } = ensureModels();
        const maps = buildIosWrapMapsUtf16(baseline.manualText, cols, rows);
        if (el.value !== maps.renderedText) {
          el.value = maps.renderedText;
        }
        commitNormalized(baseline.manualText);
      }
    },
    [commitNormalized, ensureModels, ios, markEndObserved, refs, scheduleReconcile],
  );

  const onDisabledChange = useCallback(
    (disabled: boolean) => {
      if (!ios() || !disabled) return;
      const el = textareaRef.current;
      if (!el) return;
      if (phaseRef.current === 'composing' || phaseRef.current === 'timedOutPendingEnd') {
        refs.isComposingRef.current = false;
        markEndObserved(true);
      } else if (phaseRef.current === 'settling') {
        scheduleReconcile();
      }
    },
    [ios, markEndObserved, refs, scheduleReconcile, textareaRef],
  );

  // ---- 公開: ルーティング（beforeinput / input / keydown の最上段） ----------

  /**
   * keydown 安全ガード（selection ref 記録・W3 削除より前に呼ぶ）。
   * true なら keydown 処理を素通しする。
   */
  const guardKeydown = useCallback(
    (native: { isComposing?: boolean; keyCode?: number }): boolean => {
      if (!ios()) return false;
      return phaseRef.current !== 'idle' || native.isComposing === true || native.keyCode === 229;
    },
    [ios],
  );

  /**
   * iOS の idle 削除（Backspace/Delete）は native に委譲する。
   *
   * 既存の W3/W5 削除は UTF-16 の selectionStart を code point 配列の添字として使う
   * 混用計算のため、サロゲートペア（絵文字）があると 1 ずれて splice が空振りする一方、
   * preventDefault で native の削除まで潰していた（1 打目で消えない不具合）。
   * native は書記素単位で正しく削除するので、iOS では介入せず settling → 静穏 reconcile
   * で状態同期・正規化（行リフロー）だけを行う。
   */
  const shouldDeferIdleDeletionToNative = useCallback(
    (key: string): boolean => {
      if (!ios()) return false;
      return phaseRef.current === 'idle' && (key === 'Backspace' || key === 'Delete');
    },
    [ios],
  );

  /** idle で pendingNormalize が残っている場合、native 編集の前に同期正規化する */
  const ensureIdleNormalized = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!ios() || phaseRef.current !== 'idle' || !pendingNormalizeRef.current) return;
      const { baseline } = ensureModels();
      const selStart = el.selectionStart ?? el.value.length;
      const clamped = Math.min(Math.max(selStart, 0), baseline.domToManualUtf16.length - 1);
      const manualCaret = Math.min(
        baseline.domToManualUtf16[clamped] ?? baseline.manualText.length,
        baseline.manualText.length,
      );
      const maps = buildIosWrapMapsUtf16(baseline.manualText, cols, rows);
      const renderedCaret = maps.manualToRenderedUtf16[manualCaret] ?? maps.renderedText.length;
      if (el.value !== maps.renderedText) {
        el.value = maps.renderedText;
        el.setSelectionRange(renderedCaret, renderedCaret);
      }
      commitNormalized(baseline.manualText);
    },
    [commitNormalized, ensureModels, ios],
  );

  /** 分類・遷移の共通部分（beforeinput / input 双方から呼ばれる） */
  const classifyAndTransition = useCallback(
    (
      el: HTMLTextAreaElement,
      native: { isComposing?: boolean; inputType?: string },
      kind: 'beforeinput' | 'input',
    ) => {
      const inputType = native.inputType ?? '';
      const related = isCompositionRelatedEvent(native);

      if (inputType === 'insertReplacementText') {
        // iOS の autocorrect / 候補置換（composition 外）。native 編集を通し、
        // idle 常設 baseline を暗黙 snapshot として静穏 reconcile で正規化+selection 復元する
        if (phaseRef.current === 'idle') {
          // 通常編集の開始 = 前セッションの post-end token を失効させる。
          // 残すと lifecycle 欠落の insertFromComposition を straggler と誤認し、
          // 終了標識なしで書込可能 reconcile に入る経路が生まれる
          invalidateToken();
          sessionRef.current.endObserved = true;
          phaseRef.current = 'settling';
        }
        if (phaseRef.current === 'settling' && kind === 'input') {
          scheduleReconcile();
        }
        return;
      }

      if (!related) {
        // phase !== idle で届いた明確な非 composition イベント
        if (
          kind === 'beforeinput' &&
          (phaseRef.current === 'composing' || phaseRef.current === 'timedOutPendingEnd')
        ) {
          // 終了遷移: メモリ commit & rebase → settling。イベント自体は native へ素通し
          finalizeToSettling(el);
        } else if (phaseRef.current === 'settling' && kind === 'input') {
          scheduleReconcile();
        }
        return;
      }

      if (inputType === 'deleteCompositionText') {
        // commitTransition: 部分確定の途中。保留 reconcile を必ず cancel し、
        // 再スケジュールもしない（delete→insertFrom 遅延中の中間 DOM 書き戻しを防ぐ）。
        cancelReconcile();
        if (phaseRef.current === 'idle') {
          enterComposing(); // idle に留まると W1/W2 が次レンダーで書けるため
        }
        return;
      }

      if (inputType === 'insertFromComposition') {
        if (phaseRef.current === 'idle') {
          const token = postEndTokenRef.current;
          if (token && token.focusEpoch === focusEpochRef.current) {
            // ended セッションの straggler（token が同一 focus で有効な場合のみ）
            phaseRef.current = 'settling';
            sessionRef.current.endObserved = true;
            scheduleReconcile();
          } else {
            enterComposing(); // 出所不明 → 保守的に startless composing
          }
        } else if (phaseRef.current === 'settling' && kind === 'input') {
          scheduleReconcile();
        }
        return;
      }

      // insertCompositionText / 出所不明の isComposing:true = 進行中の証拠。
      // どの phase でも reconcile を止め token を失効させ composing へ戻す。
      if (phaseRef.current !== 'composing') {
        enterComposing();
      } else {
        cancelReconcile();
        sessionRef.current.endObserved = false;
        invalidateToken();
      }
    },
    [cancelReconcile, enterComposing, finalizeToSettling, invalidateToken, scheduleReconcile],
  );

  /**
   * beforeinput 最上段のルーティング。true = consumed（preventDefault はしない。
   * 呼び出し側は userOnBeforeInput を 1 回呼んで return する契約）。
   */
  const routeBeforeInput = useCallback(
    (el: HTMLTextAreaElement, native: { isComposing?: boolean; inputType?: string }): boolean => {
      if (!ios()) return false;
      const related =
        isCompositionRelatedEvent(native) || native.inputType === 'insertReplacementText';
      if (phaseRef.current === 'idle' && !related) {
        // idle の削除は native に委譲（preventDefault しない）。settling に入れて
        // 後続 input → 静穏 reconcile で状態同期・行リフローを行う
        if ((native.inputType ?? '').startsWith('delete')) {
          // 例外: auto-break 隣接の collapsed 削除は native に任せない — 人工改行だけが
          // 消え、diff は manual 不変 → reconcile が改行を書き戻し「無反応」になる。
          // legacy（W5）の UTF-16 セル削除経路（preventDefault + 手動適用）で処理させる。
          // DOM が committed rendered と不一致（pendingNormalize 等）の場合は判定不能
          // なので従来どおり委譲へ倒す（事前正規化はしない — beforeinput 中の value 書換は
          // native 削除の対象範囲とズレ得るため）。
          // 既知の非対称（許容・自己回復）: (1) beforeinput が欠落し input 段のみで捕捉
          // した削除、(2) 直前の削除の settling 中（2rAF 静穏前）に届いた境界削除は
          // この例外を通らず、行境界では 1 打が無反応になる（次の打鍵で回復する）
          const { committed } = ensureModels();
          if (
            el.value === committed.maps.renderedText &&
            isCollapsedDeletionAtAutoBreak(
              committed.maps,
              el.selectionStart ?? 0,
              el.selectionEnd ?? el.selectionStart ?? 0,
              native.inputType ?? '',
            )
          ) {
            return false;
          }
          invalidateToken(); // 通常編集の開始 = 前セッションの straggler 証拠を無効化
          sessionRef.current.endObserved = true;
          phaseRef.current = 'settling';
          return true;
        }
        ensureIdleNormalized(el);
        return false; // 通常入力は legacy（W5）へ
      }
      // stale な keydown 由来 ref を破棄（誤分類防止）
      refs.processedByKeydownRef.current = false;
      refs.lastDeleteKeyRef.current = null;
      refs.keydownSelStartRef.current = null;
      refs.keydownSelEndRef.current = null;
      classifyAndTransition(el, native, 'beforeinput');
      return true;
    },
    [classifyAndTransition, ensureIdleNormalized, ensureModels, ios, refs],
  );

  /** input 最上段のルーティング。true = consumed（view 更新・再スケジュール込み） */
  const routeInput = useCallback(
    (el: HTMLTextAreaElement, native: { isComposing?: boolean; inputType?: string }): boolean => {
      if (!ios()) return false;
      const related =
        isCompositionRelatedEvent(native) || native.inputType === 'insertReplacementText';
      if (phaseRef.current === 'idle' && !related) {
        // idle の native 削除（keydown で W3 を委譲済み）は input 段でも捕捉して
        // settling に入れる（beforeinput が届かない入力経路でも機構が成立するように）
        if ((native.inputType ?? '').startsWith('delete')) {
          invalidateToken(); // 通常編集の開始 = 前セッションの straggler 証拠を無効化
          sessionRef.current.endObserved = true;
          phaseRef.current = 'settling';
          // fall through: 下の consumed 経路（ref 破棄 → 再スケジュール → view 更新）へ
        } else {
          return false;
        }
      }
      refs.processedByKeydownRef.current = false;
      refs.lastDeleteKeyRef.current = null;
      refs.keydownSelStartRef.current = null;
      refs.keydownSelEndRef.current = null;
      classifyAndTransition(el, native, 'input');
      // DOM は ground truth: 読み取り専用で view/表示/draft/caret を更新
      pushView(el);
      updateCaretFromView(el);
      return true;
    },
    [classifyAndTransition, ios, pushView, refs, updateCaretFromView],
  );

  // ---- 公開: idle 編集・外部同期 --------------------------------------------

  /**
   * idle 編集経路（W5/W10）のセル上限適用。native maxLength は全プラットフォームで
   * 除去している（auto-break 改行と結合セグメント（❤️ 等）のため UTF-16 上限が
   * セル数と一致しない）ので、54 セル制約はここが担う。feature flag にも依存しない
   * （セル結合セグメンテーション自体が flag 外の全プラットフォーム仕様のため）。
   */
  const capManualForIdle = useCallback(
    (manual: string): string => clampManualToGrid(manual, cols, rows),
    [],
  );

  /** W5/W3/W9/W10 が idle で編集を適用した直後に呼ぶ（committed/baseline を同期更新） */
  const notifyIdleManual = useCallback(
    (manual: string) => {
      if (!ios()) return;
      commitNormalized(manual);
      invalidateToken();
      notifyDraft(manual);
    },
    [commitNormalized, invalidateToken, ios, notifyDraft],
  );

  /** 親からの value 変更（open/close リセット等）へ追従（idle のみ） */
  useEffect(() => {
    if (!ios()) return;
    if (phaseRef.current !== 'idle') return;
    if (committedRef.current && committedRef.current.manualText === manualText) return;
    commitNormalized(manualText);
    invalidateToken();
    notifyDraft(manualText);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualText]);

  // ---- 公開: prepareSubmit ---------------------------------------------------

  /** deadline 経路: 最新 DOM をメモリ内 sanitize（DOM/selection 不書込） */
  const flushInMemory = useCallback((): string => {
    const el = textareaRef.current;
    const { committed, baseline } = ensureModels();
    if (!el) return committed.manualText;
    const snapshot = activeSnapshotRef.current ?? baseline;
    const applied = applyCompositionDiff(snapshot, el.value);
    const manual = clampManualToGrid(applied.manualText, cols, rows);
    commitUnnormalized(el.value, manual, applied.domToManualUtf16);
    activeSnapshotRef.current = baselineRef.current;
    setDisplayedText(buildIosWrapMapsUtf16(manual, cols, rows).renderedText);
    emitManualText(manual);
    notifyDraft(manual);
    return manual;
  }, [
    commitUnnormalized,
    emitManualText,
    ensureModels,
    notifyDraft,
    setDisplayedText,
    textareaRef,
  ]);

  const prepareSubmit = useCallback((): Promise<string> => {
    if (!ios()) {
      return Promise.resolve(manualTextRef.current);
    }
    const { committed } = ensureModels();
    if (phaseRef.current === 'idle') {
      const el = textareaRef.current;
      if (pendingNormalizeRef.current && el && document.activeElement !== el) {
        const maps = buildIosWrapMapsUtf16(committedRef.current!.manualText, cols, rows);
        if (el.value !== maps.renderedText) el.value = maps.renderedText;
        commitNormalized(committedRef.current!.manualText);
      }
      return Promise.resolve(committedRef.current?.manualText ?? committed.manualText);
    }
    if (pendingSubmitRef.current) {
      return pendingSubmitRef.current.promise; // 多重呼出は同一 Promise
    }

    let resolveFn: (text: string) => void = () => {};
    const promise = new Promise<string>((resolve) => {
      resolveFn = resolve;
    });
    const deadlineTimer = setTimeout(() => {
      if (!pendingSubmitRef.current) return;
      // 先に書込禁止 phase へ（idle に戻すと W1/W2 が書く）
      phaseRef.current = 'timedOutPendingEnd';
      cancelReconcile();
      const manual = flushInMemory();
      debugLog('🍏 iOS prepareSubmit deadline → timedOutPendingEnd');
      resolvePendingSubmit(manual);
    }, GENKOUYOUSHI_IOS.prepareSubmitDeadlineMs);

    pendingSubmitRef.current = { promise, resolve: resolveFn, deadlineTimer };

    const el = textareaRef.current;
    if (el && document.activeElement === el) {
      el.blur(); // blur → 終了標識 → 静穏 → reconcile が resolve する
    } else if (phaseRef.current === 'settling') {
      scheduleReconcile();
    }
    return promise;
  }, [
    cancelReconcile,
    commitNormalized,
    ensureModels,
    flushInMemory,
    ios,
    resolvePendingSubmit,
    scheduleReconcile,
    textareaRef,
  ]);

  // ---- 公開: W1/W2 ガード・状態 ---------------------------------------------

  /** layout effect（W1/W2）の DOM 同期を止めるべきか */
  const isBlockingDomSync = useCallback((): boolean => {
    if (!ios()) return false;
    return phaseRef.current !== 'idle' || pendingNormalizeRef.current;
  }, [ios]);

  // ---- unmount ---------------------------------------------------------------

  useEffect(() => {
    return () => {
      cancelReconcile();
      const committed = committedRef.current;
      resolvePendingSubmit(committed?.manualText ?? manualTextRef.current);
      phaseRef.current = 'idle';
      activeSnapshotRef.current = null;
      // 変換中に unmount（Mint/Relay コンテンツ差替等）された場合、親の hasDraftText が
      // true のまま残ると空欄でも送信ボタンが有効になるため、draft 解除を通知する
      if (hasDraftRef.current) {
        hasDraftRef.current = false;
        onDraftStateChangeRef.current?.(false);
      }
    };
  }, [cancelReconcile, resolvePendingSubmit]);

  return useMemo(
    () => ({
      phaseRef,
      focusEpochRef,
      sessionRef,
      ios,
      routeBeforeInput,
      routeInput,
      guardKeydown,
      shouldDeferIdleDeletionToNative,
      ensureIdleNormalized,
      onCompositionStart,
      onCompositionEnd,
      onFocus,
      onBlur,
      onDisabledChange,
      pushView,
      updateCaretFromView,
      capManualForIdle,
      notifyIdleManual,
      prepareSubmit,
      isBlockingDomSync,
      scheduleReconcile,
    }),
    [
      ios,
      routeBeforeInput,
      routeInput,
      guardKeydown,
      shouldDeferIdleDeletionToNative,
      ensureIdleNormalized,
      onCompositionStart,
      onCompositionEnd,
      onFocus,
      onBlur,
      onDisabledChange,
      pushView,
      updateCaretFromView,
      capManualForIdle,
      notifyIdleManual,
      prepareSubmit,
      isBlockingDomSync,
      scheduleReconcile,
    ],
  );
};

export type IOSCompositionCoordinator = ReturnType<typeof useIOSCompositionCoordinator>;
