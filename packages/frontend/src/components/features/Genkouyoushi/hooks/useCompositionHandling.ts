import { useCallback, useRef, useEffect } from 'react';
import { applyDomEdit } from '@/lib/genkouyoushiIosText';
import { GENKOUYOUSHI_PERFORMANCE } from '../constants';
import { debugLog, traceInputEvent } from '../debugUtils';
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback';
import { useThrottledCallback } from '@/hooks/useThrottledCallback';
import type { IOSCompositionCoordinator } from './useIOSCompositionCoordinator';

interface UseCompositionHandlingProps {
  manualText: string;
  setManualText: (text: string) => void;
  setDisplayedText: (text: string) => void;
  updateCaret: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  isComposingRef: React.MutableRefObject<boolean>;
  ignoreThrottledUpdateRef: React.MutableRefObject<boolean>;
  coordinator: IOSCompositionCoordinator;
  userOnCompositionStart?: (event: React.CompositionEvent<HTMLTextAreaElement>) => void;
  userOnCompositionUpdate?: (event: React.CompositionEvent<HTMLTextAreaElement>) => void;
  userOnCompositionEnd?: (event: React.CompositionEvent<HTMLTextAreaElement>) => void;
}

export const useCompositionHandling = ({
  manualText,
  setManualText,
  setDisplayedText,
  updateCaret,
  textareaRef,
  isComposingRef,
  ignoreThrottledUpdateRef,
  coordinator,
  userOnCompositionStart,
  userOnCompositionUpdate,
  userOnCompositionEnd,
}: UseCompositionHandlingProps) => {
  const compositionFrameRef = useRef<number | null>(null);
  const compositionValueRef = useRef('');
  // rAF polling の closure から最新の確定 manual を読むための鏡像 ref
  // （composition 中は state が変わらないので dep に取る必要はない）
  const manualTextRef = useRef(manualText);
  manualTextRef.current = manualText;
  // Note: タイムアウトベースの強制終了は削除
  // Slate/ProseMirror/Lexical と同様、ブラウザを信頼し、
  // input イベントで reconciliation を行う方式に変更

  const debouncedCaretUpdate = useDebouncedCallback(
    updateCaret,
    GENKOUYOUSHI_PERFORMANCE.debounceDelay,
  );
  const throttledGridUpdate = useThrottledCallback((text: string) => {
    if (ignoreThrottledUpdateRef.current) {
      debugLog('🚫 Ignored throttled update after IME composition:', text.slice(0, 30));
      return;
    }
    setDisplayedText(text);
  }, GENKOUYOUSHI_PERFORMANCE.throttleDelay);

  const stopCompositionPolling = useCallback(() => {
    if (compositionFrameRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(compositionFrameRef.current);
      compositionFrameRef.current = null;
    }
  }, []);

  /**
   * 変換中プレビュー（非 iOS）: 変更前 manual（= 編集前の canonical DOM）との DOM 差分で
   * manual を復元して描画する。strip の列位置ヒューリスティックは、変換で文字数が変わると
   * 残留した auto-break を手動改行と誤認する（文中変換で行がずれて見える）
   */
  const pushCompositionDisplay = useCallback(
    (rawValue: string) => {
      const { renderedText } = applyDomEdit(manualTextRef.current, rawValue, rawValue.length);
      throttledGridUpdate(renderedText);
    },
    [throttledGridUpdate],
  );

  const pollComposition = useCallback(() => {
    // 所有 textarea のみを読む（document.activeElement だと別の textarea を拾い得る）
    const textarea = textareaRef.current;
    if (!textarea) {
      compositionFrameRef.current = null;
      return;
    }
    const currentValue = textarea.value;
    if (currentValue !== compositionValueRef.current) {
      compositionValueRef.current = currentValue;
      if (coordinator.ios()) {
        // iOS: diff ベースの view を throttle なしで直接反映（DOM には書かない）
        coordinator.pushView(textarea);
        coordinator.updateCaretFromView(textarea);
      } else {
        pushCompositionDisplay(currentValue);
        debouncedCaretUpdate();
      }
    }
    if (isComposingRef.current && typeof window !== 'undefined') {
      compositionFrameRef.current = window.requestAnimationFrame(pollComposition);
    } else {
      compositionFrameRef.current = null;
    }
  }, [coordinator, debouncedCaretUpdate, pushCompositionDisplay, isComposingRef, textareaRef]);

  const startCompositionPolling = useCallback(() => {
    if (compositionFrameRef.current !== null || typeof window === 'undefined') {
      return;
    }
    compositionFrameRef.current = window.requestAnimationFrame(pollComposition);
  }, [pollComposition]);

  useEffect(
    () => () => {
      stopCompositionPolling();
    },
    [stopCompositionPolling],
  );

  const traceComposition = useCallback(
    (handler: string, event: React.CompositionEvent<HTMLTextAreaElement>) => {
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler,
        data: event.data ?? null,
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });
    },
    [coordinator],
  );

  const handleCompositionStart = useCallback<React.CompositionEventHandler<HTMLTextAreaElement>>(
    (event) => {
      traceComposition('compositionstart', event);
      isComposingRef.current = true;
      const currentValue = event.currentTarget.value;
      compositionValueRef.current = currentValue;

      if (coordinator.ios()) {
        // iOS: 開始時 commit & rebase（連続変換で前セッションの view をメモリ確定）
        // を含む lifecycle は coordinator が所有。表示は diff ベースで直接反映。
        coordinator.onCompositionStart(event.currentTarget);
        coordinator.pushView(event.currentTarget);
        startCompositionPolling();
        userOnCompositionStart?.(event);
        return;
      }

      // 新しい composition が始まったら、前回の compositionEnd で設定した
      // ignore フラグをクリア（連続変換時に更新がブロックされるのを防止）
      if (ignoreThrottledUpdateRef.current) {
        ignoreThrottledUpdateRef.current = false;
        debugLog('✅ Cleared ignore flag on new composition start');
      }

      debugLog('🎌 handleCompositionStart:', {
        currentValue: currentValue.slice(0, 30),
        manualText: manualText.slice(0, 30),
      });

      pushCompositionDisplay(currentValue);
      startCompositionPolling();
      userOnCompositionStart?.(event);
    },
    [
      coordinator,
      pushCompositionDisplay,
      startCompositionPolling,
      traceComposition,
      userOnCompositionStart,
      isComposingRef,
      ignoreThrottledUpdateRef,
      manualText,
    ],
  );

  const handleCompositionUpdate = useCallback<React.CompositionEventHandler<HTMLTextAreaElement>>(
    (event) => {
      traceComposition('compositionupdate', event);
      const currentValue = event.currentTarget.value;
      compositionValueRef.current = currentValue;

      if (coordinator.ios()) {
        coordinator.pushView(event.currentTarget);
        coordinator.updateCaretFromView(event.currentTarget);
        userOnCompositionUpdate?.(event);
        return;
      }

      pushCompositionDisplay(currentValue);
      debouncedCaretUpdate();
      userOnCompositionUpdate?.(event);
    },
    [
      coordinator,
      debouncedCaretUpdate,
      pushCompositionDisplay,
      traceComposition,
      userOnCompositionUpdate,
    ],
  );

  const handleCompositionEnd = useCallback<React.CompositionEventHandler<HTMLTextAreaElement>>(
    (event) => {
      traceComposition('compositionend', event);
      // Reset composition state immediately
      isComposingRef.current = false;
      stopCompositionPolling();

      if (coordinator.ios()) {
        // iOS composition-safe mode: W4（同期 value 書込）を抑止。
        // setManualText / ignoreThrottled / debouncedCaretUpdate も行わず、
        // view push + 静穏（quiescence）後の reconcile に委譲する。
        // 空 compositionend（start なし・iOS 13.2+ quirk）でも安全。
        coordinator.onCompositionEnd(event.currentTarget);
        userOnCompositionEnd?.(event);
        return;
      }

      const el = event.currentTarget;
      const currentValue = el.value;

      debugLog('🎌 handleCompositionEnd processing:', {
        currentValue: currentValue.slice(0, 30),
        previousManualText: manualText.slice(0, 30),
        wasEmpty: currentValue === '',
        manualWasEmpty: manualText === '',
      });

      // W4 = desktop/Android の IME 確定の唯一の書き手（composition 中は W5/W10 が
      // early-return する）。確定本文は変更前 manual との DOM 差分で復元する
      // （54 セル/54 units の clamp 込み — サーバーは 54 units 超を 400 で弾く）
      const result = applyDomEdit(
        manualText,
        currentValue,
        el.selectionStart ?? currentValue.length,
      );

      if (el.value !== result.renderedText) {
        el.value = result.renderedText;
        // value 書込で caret は末尾へ飛ぶため、確定位置へ戻す
        el.setSelectionRange(result.renderedCaret, result.renderedCaret);
        debugLog('🔄 DOM value updated during composition end');
      }

      // Always update displayed text during composition end to ensure visual consistency
      setDisplayedText(result.renderedText);

      if (result.manual !== manualText) {
        setManualText(result.manual);

        // throttle の trailing 呼出が stale なプレビューで displayedText を上書きしないよう
        // 一定時間だけ無視する（useThrottledCallback に cancel が無いため）
        ignoreThrottledUpdateRef.current = true;
        setTimeout(() => {
          ignoreThrottledUpdateRef.current = false;
          debugLog('✅ Throttled update ignore flag cleared');
        }, GENKOUYOUSHI_PERFORMANCE.throttleDelay + 50);
      } else {
        debugLog('🚫 No manual text change during composition end');
      }

      debouncedCaretUpdate();

      debugLog('🎌 handleCompositionEnd result:', {
        newManualText: result.manual.slice(0, 30),
        newRenderedText: result.renderedText.slice(0, 30),
        domValue: el.value.slice(0, 30),
        compositionReset: !isComposingRef.current,
      });

      userOnCompositionEnd?.(event);
    },
    [
      coordinator,
      stopCompositionPolling,
      debouncedCaretUpdate,
      traceComposition,
      userOnCompositionEnd,
      setManualText,
      manualText,
      setDisplayedText,
      ignoreThrottledUpdateRef,
      isComposingRef,
    ],
  );

  return {
    handleCompositionStart,
    handleCompositionUpdate,
    handleCompositionEnd,
    throttledGridUpdate,
  };
};
