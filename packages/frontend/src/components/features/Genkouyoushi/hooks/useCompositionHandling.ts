import { useCallback, useRef, useEffect } from 'react';
import { stripAutoBreaksFromRendered, wrapAndMap } from '@/lib/genkouyoushiText';
import { GENKOUYOUSHI_GRID, GENKOUYOUSHI_PERFORMANCE } from '../constants';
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
  skipNextSyncRef: React.MutableRefObject<boolean>;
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
  skipNextSyncRef,
  ignoreThrottledUpdateRef,
  coordinator,
  userOnCompositionStart,
  userOnCompositionUpdate,
  userOnCompositionEnd,
}: UseCompositionHandlingProps) => {
  const compositionFrameRef = useRef<number | null>(null);
  const compositionValueRef = useRef('');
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

  const pushCompositionDisplay = useCallback(
    (rawValue: string) => {
      const manualOnly = stripAutoBreaksFromRendered(rawValue, GENKOUYOUSHI_GRID.cols);
      const wrapped = wrapAndMap(manualOnly, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
      throttledGridUpdate(wrapped.renderedText);
      return wrapped;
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
        // setManualText / skipNextSync / ignoreThrottled / debouncedCaretUpdate も行わず、
        // view push + 静穏（quiescence）後の reconcile に委譲する。
        // 空 compositionend（start なし・iOS 13.2+ quirk）でも安全。
        coordinator.onCompositionEnd(event.currentTarget);
        userOnCompositionEnd?.(event);
        return;
      }

      const currentValue = event.currentTarget.value;

      debugLog('🎌 handleCompositionEnd processing:', {
        currentValue: currentValue.slice(0, 30),
        previousManualText: manualText.slice(0, 30),
        wasEmpty: currentValue === '',
        manualWasEmpty: manualText === '',
      });

      // capManualForIdle: native maxLength 除去後の 54 セル/54 units 上限。
      // composition 中は W5/W10 が early-return するため、IME 確定はこの W4 が
      // 唯一の書き手 — ここで cap しないと desktop/Android IME の一括確定が
      // 上限を素通りする（サーバーは 54 units 超を 400 で弾く）
      const manualOnly = coordinator.capManualForIdle(
        stripAutoBreaksFromRendered(currentValue, GENKOUYOUSHI_GRID.cols),
      );
      const wrapped = wrapAndMap(manualOnly, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);

      // Always update DOM and displayed text on composition end to handle IME + Backspace scenario
      if (event.currentTarget && event.currentTarget.value !== wrapped.renderedText) {
        event.currentTarget.value = wrapped.renderedText;
        debugLog('🔄 DOM value updated during composition end');
      }

      // Always update displayed text during composition end to ensure visual consistency
      setDisplayedText(wrapped.renderedText);
      debugLog('🖼️ Display text forced update:', {
        from: 'composition display',
        to: wrapped.renderedText.slice(0, 30),
      });

      // Update manual text if it has actually changed
      if (manualOnly !== manualText) {
        setManualText(manualOnly);

        skipNextSyncRef.current = true;

        ignoreThrottledUpdateRef.current = true;
        setTimeout(() => {
          ignoreThrottledUpdateRef.current = false;
          debugLog('✅ Throttled update ignore flag cleared');
        }, GENKOUYOUSHI_PERFORMANCE.throttleDelay + 50);

        debugLog('🚫 Skip flag set after IME composition end');
      } else {
        debugLog('🚫 No manual text change during composition end');
      }

      debouncedCaretUpdate();

      debugLog('🎌 handleCompositionEnd result:', {
        newManualText: manualOnly.slice(0, 30),
        newRenderedText: wrapped.renderedText.slice(0, 30),
        domValue: event.currentTarget?.value.slice(0, 30),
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
      skipNextSyncRef,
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
