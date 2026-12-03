import { useCallback } from 'react';
import { wrapAndMap, deleteCellBeforeUtf16, deleteCellAtUtf16 } from '@/lib/genkouyoushiText';
import { buildIosWrapMapsUtf16 } from '@/lib/genkouyoushiIosText';
import { GENKOUYOUSHI_GRID, GENKOUYOUSHI_PERFORMANCE } from '../constants';
import { debugLog, traceInputEvent } from '../debugUtils';
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback';
import type { IOSCompositionCoordinator } from './useIOSCompositionCoordinator';

interface UseKeyboardHandlingProps {
  manualText: string;
  setManualText: (text: string) => void;
  setDisplayedText: (text: string) => void;
  updateCaret: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  isComposingRef: React.MutableRefObject<boolean>;
  processedByKeydownRef: React.MutableRefObject<boolean>;
  handledByBeforeInputRef: React.MutableRefObject<boolean>;
  awaitingNativeInputRef: React.MutableRefObject<boolean>;
  skipNextSyncRef: React.MutableRefObject<boolean>;
  lastDeleteKeyRef: React.MutableRefObject<'Backspace' | 'Delete' | null>;
  keydownSelStartRef: React.MutableRefObject<number | null>;
  keydownSelEndRef: React.MutableRefObject<number | null>;
  coordinator: IOSCompositionCoordinator;
  userOnKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  userOnKeyUp?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  userOnClick?: (event: React.MouseEvent<HTMLTextAreaElement>) => void;
  userOnSelect?: (event: React.SyntheticEvent<HTMLTextAreaElement>) => void;
}

export const useKeyboardHandling = ({
  manualText,
  setManualText,
  setDisplayedText,
  updateCaret,
  textareaRef,
  isComposingRef,
  processedByKeydownRef,
  handledByBeforeInputRef,
  awaitingNativeInputRef,
  skipNextSyncRef,
  lastDeleteKeyRef,
  keydownSelStartRef,
  keydownSelEndRef,
  coordinator,
  userOnKeyDown,
  userOnKeyUp,
  userOnClick,
  userOnSelect,
}: UseKeyboardHandlingProps) => {
  const debouncedCaretUpdate = useDebouncedCallback(
    updateCaret,
    GENKOUYOUSHI_PERFORMANCE.debounceDelay,
  );

  const handleSelectionChange = useCallback(() => {
    // iOS の composing/settling 中は DOM（改行なしの marked text 等）と displayedText
    // （改行込みの正規化形）の空間が一致しないため、legacy updateCaret
    // （calc(displayedText, DOM selectionStart)）は行数ぶんキャレットが手前にズレる。
    // keyup/click/select 由来の更新は coordinator の合成写像ベースに差し替える。
    if (coordinator.ios() && coordinator.phaseRef.current !== 'idle') {
      const el = textareaRef.current;
      if (el) {
        coordinator.updateCaretFromView(el);
      }
      return;
    }
    debouncedCaretUpdate();
  }, [coordinator, debouncedCaretUpdate, textareaRef]);

  const handleKeyDown = useCallback<React.KeyboardEventHandler<HTMLTextAreaElement>>(
    (event) => {
      // トレーサー: あらゆる early return より前に記録
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler: 'keydown',
        key: event.key,
        keyCode: event.keyCode,
        isComposing: event.nativeEvent.isComposing,
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });

      // iOS safety guard: keydown は beforeinput より先に走るため、compositionstart を
      // 取りこぼした場合（native isComposing / keyCode 229）も含め、selection ref の
      // 記録・W3 削除より前に素通しする（記録すると後段の input 分類を汚染する）
      if (
        coordinator.guardKeydown(
          event.nativeEvent as KeyboardEvent & { isComposing?: boolean; keyCode?: number },
        )
      ) {
        userOnKeyDown?.(event);
        return;
      }

      // iOS: idle の削除は native に委譲（W3 の混用計算+preventDefault が絵文字を
      // 空振りさせるため）。ref も記録せず、beforeinput 側のルーティングに任せる
      if (coordinator.shouldDeferIdleDeletionToNative(event.key)) {
        userOnKeyDown?.(event);
        return;
      }

      // iOS: pendingNormalize が残っていれば native 編集の前に同期正規化
      // （beforeinput 側のガードだけでは Backspace の W3 が先に走るため keydown にも必要）
      coordinator.ensureIdleNormalized(event.currentTarget);

      if (event.key === 'Backspace' || event.key === 'Delete') {
        lastDeleteKeyRef.current = event.key;
        if (textareaRef.current) {
          keydownSelStartRef.current = textareaRef.current.selectionStart ?? null;
          keydownSelEndRef.current = textareaRef.current.selectionEnd ?? keydownSelStartRef.current;
        }

        if (isComposingRef.current) {
          userOnKeyDown?.(event);
          return;
        }

        try {
          const textarea = textareaRef.current;
          if (!textarea) {
            userOnKeyDown?.(event);
            return;
          }

          // UTF-16 境界写像（wrapAndMap のセグメント表は selection の UTF-16 offset と非互換）
          const snapshot = buildIosWrapMapsUtf16(
            manualText,
            GENKOUYOUSHI_GRID.cols,
            GENKOUYOUSHI_GRID.rows,
          );
          const selStart = textarea.selectionStart ?? 0;
          const selEnd = textarea.selectionEnd ?? selStart;
          const manualStart = Math.min(
            snapshot.renderedToManualUtf16[Math.min(selStart, snapshot.renderedText.length)] ??
              manualText.length,
            manualText.length,
          );
          const manualEnd = Math.min(
            snapshot.renderedToManualUtf16[Math.min(selEnd, snapshot.renderedText.length)] ??
              manualText.length,
            manualText.length,
          );

          let updated = manualText;
          let newManualCaret = manualStart;

          if (manualStart !== manualEnd) {
            updated = manualText.slice(0, manualStart) + manualText.slice(manualEnd);
            newManualCaret = manualStart;
          } else if (event.key === 'Backspace') {
            const deletion = deleteCellBeforeUtf16(manualText, manualStart);
            if (deletion) {
              updated = deletion.text;
              newManualCaret = deletion.caret;
            } else {
              userOnKeyDown?.(event);
              return;
            }
          } else if (event.key === 'Delete') {
            const deletion = deleteCellAtUtf16(manualText, manualStart);
            if (deletion) {
              updated = deletion.text;
              newManualCaret = deletion.caret;
            } else {
              userOnKeyDown?.(event);
              return;
            }
          }

          const wrappedNext = wrapAndMap(updated, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
          const renderedCaret =
            buildIosWrapMapsUtf16(updated, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows)
              .manualToRenderedUtf16[Math.min(newManualCaret, updated.length)] ??
            wrappedNext.renderedText.length;
          textarea.value = wrappedNext.renderedText;
          textarea.setSelectionRange(renderedCaret, renderedCaret);

          setManualText(updated);
          setDisplayedText(wrappedNext.renderedText);
          debouncedCaretUpdate();
          coordinator.notifyIdleManual(updated);

          processedByKeydownRef.current = true;
          handledByBeforeInputRef.current = false;
          awaitingNativeInputRef.current = false;
          skipNextSyncRef.current = true;

          debugLog('🧰 Keydown deletion fallback applied', {
            key: event.key,
            manualBefore: manualText.slice(0, 30),
            manualAfter: updated.slice(0, 30),
            renderedAfter: wrappedNext.renderedText.slice(0, 30),
            caret: renderedCaret,
          });

          event.preventDefault();
          userOnKeyDown?.(event);
          return;
        } catch {
          // Fallback failed, continue with normal processing
        }
      } else {
        lastDeleteKeyRef.current = null;
        keydownSelStartRef.current = null;
        keydownSelEndRef.current = null;
      }
      userOnKeyDown?.(event);
    },
    [
      userOnKeyDown,
      manualText,
      debouncedCaretUpdate,
      setManualText,
      setDisplayedText,
      textareaRef,
      isComposingRef,
      processedByKeydownRef,
      handledByBeforeInputRef,
      awaitingNativeInputRef,
      skipNextSyncRef,
      lastDeleteKeyRef,
      keydownSelStartRef,
      keydownSelEndRef,
      coordinator,
    ],
  );

  const handleKeyUp = useCallback<React.KeyboardEventHandler<HTMLTextAreaElement>>(
    (event) => {
      handleSelectionChange();
      userOnKeyUp?.(event);
    },
    [handleSelectionChange, userOnKeyUp],
  );

  const handleClick = useCallback<React.MouseEventHandler<HTMLTextAreaElement>>(
    (event) => {
      handleSelectionChange();
      userOnClick?.(event);
    },
    [handleSelectionChange, userOnClick],
  );

  const handleSelect = useCallback(
    (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
      handleSelectionChange();
      userOnSelect?.(event);
    },
    [handleSelectionChange, userOnSelect],
  );

  return {
    handleKeyDown,
    handleKeyUp,
    handleClick,
    handleSelect,
  };
};
