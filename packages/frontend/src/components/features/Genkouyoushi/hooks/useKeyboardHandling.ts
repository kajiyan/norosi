import { useCallback } from 'react';
import { GENKOUYOUSHI_PERFORMANCE } from '../constants';
import { traceInputEvent } from '../debugUtils';
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback';
import type { GenkouyoushiInputRefs } from './useGenkouyoushiInputRefs';
import type { IOSCompositionCoordinator } from './useIOSCompositionCoordinator';

interface UseKeyboardHandlingProps {
  updateCaret: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  refs: GenkouyoushiInputRefs;
  coordinator: IOSCompositionCoordinator;
  userOnKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  userOnKeyUp?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  userOnClick?: (event: React.MouseEvent<HTMLTextAreaElement>) => void;
  userOnSelect?: (event: React.SyntheticEvent<HTMLTextAreaElement>) => void;
}

/**
 * keydown は編集を先取りしない（Backspace/Delete も native に任せ、input で DOM 差分同期する）。
 * 残る役割はトレース・編集前 selection の記録・iOS の pendingNormalize 正規化・
 * キャレット表示の更新だけ。
 */
export const useKeyboardHandling = ({
  updateCaret,
  textareaRef,
  refs,
  coordinator,
  userOnKeyDown,
  userOnKeyUp,
  userOnClick,
  userOnSelect,
}: UseKeyboardHandlingProps) => {
  const { preEditSelectionRef } = refs;
  const debouncedCaretUpdate = useDebouncedCallback(
    updateCaret,
    GENKOUYOUSHI_PERFORMANCE.debounceDelay,
  );

  /**
   * 編集前 selection の記録。keydown は native 編集（削除含む）の直前、onSelect は
   * React が selectionchange / mouseup / keyup から合成する選択変化（タップで caret を
   * 動かした後の IME 削除など keydown を伴わない編集の直前）に相当する。
   * 削除後の selectionchange は非同期に届くので、input ハンドラが読む時点では編集前の値。
   */
  const recordSelection = useCallback(
    (el: HTMLTextAreaElement) => {
      const start = el.selectionStart ?? 0;
      preEditSelectionRef.current = { start, end: el.selectionEnd ?? start };
    },
    [preEditSelectionRef],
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
      const native = event.nativeEvent as KeyboardEvent & { isComposing?: boolean };

      // トレーサー: あらゆる early return より前に記録
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler: 'keydown',
        key: event.key,
        keyCode: native.keyCode,
        isComposing: native.isComposing,
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });

      recordSelection(event.currentTarget);

      // IME 中の keydown（native isComposing / keyCode 229）は DOM に一切触らない
      if (native.isComposing || native.keyCode === 229) {
        userOnKeyDown?.(event);
        return;
      }

      // iOS: pendingNormalize が残っていれば native 編集の前に同期正規化する。
      // 削除は React の onBeforeInput に届かない（textInput 合成）ため、beforeinput 側の
      // ガードを通らず、keydown がその唯一の事前フックになる
      coordinator.ensureIdleNormalized(event.currentTarget);

      userOnKeyDown?.(event);
    },
    [coordinator, recordSelection, userOnKeyDown],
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
      recordSelection(event.currentTarget);
      handleSelectionChange();
      userOnSelect?.(event);
    },
    [handleSelectionChange, recordSelection, userOnSelect],
  );

  return {
    handleKeyDown,
    handleKeyUp,
    handleClick,
    handleSelect,
  };
};
