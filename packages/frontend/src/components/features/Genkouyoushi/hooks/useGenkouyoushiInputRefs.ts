import { useMemo, useRef } from 'react';

/**
 * 4 つの入力系 hook（input / composition / keyboard / iOS coordinator）が共有する
 * 可変フラグ群。従来は useInputHandling が生成して他 hook へ配っていたが、
 * iOS coordinator が双方向に参照するため循環を避けて独立 hook に移設した
 * （ref オブジェクトの意味・初期値は従来と同一 — observable behavior 不変）。
 *
 * バンドルは useMemo で identity を固定する。ここが毎レンダー新オブジェクトだと、
 * refs を dep に持つ coordinator の useCallback/useMemo 群が全て作り直され、
 * useImperativeHandle のハンドルまで毎レンダー変わってしまう
 * （モーダルは prepareSubmit の待機を跨いで同一ハンドルを使い続ける前提。
 * 安定性は iosComposition テストの「imperative handle の安定性」で固定）。
 */
export const useGenkouyoushiInputRefs = () => {
  const isComposingRef = useRef(false);
  const handledByBeforeInputRef = useRef(false);
  const awaitingNativeInputRef = useRef(false);
  const skipNextSyncRef = useRef(false);
  const processedByKeydownRef = useRef(false);
  const lastDeleteKeyRef = useRef<'Backspace' | 'Delete' | null>(null);
  const keydownSelStartRef = useRef<number | null>(null);
  const keydownSelEndRef = useRef<number | null>(null);

  return useMemo(
    () => ({
      isComposingRef,
      handledByBeforeInputRef,
      awaitingNativeInputRef,
      skipNextSyncRef,
      processedByKeydownRef,
      lastDeleteKeyRef,
      keydownSelStartRef,
      keydownSelEndRef,
    }),
    [
      isComposingRef,
      handledByBeforeInputRef,
      awaitingNativeInputRef,
      skipNextSyncRef,
      processedByKeydownRef,
      lastDeleteKeyRef,
      keydownSelStartRef,
      keydownSelEndRef,
    ],
  );
};

export type GenkouyoushiInputRefs = ReturnType<typeof useGenkouyoushiInputRefs>;
