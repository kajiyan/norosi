import { useMemo, useRef } from 'react';
import type { SelectionRange } from '@/lib/genkouyoushiIosText';

/**
 * 入力系 hook（input / keyboard / composition / iOS coordinator）と W1 が共有する可変フラグ。
 *
 * - isComposingRef: IME composition 中（compositionstart〜compositionend）。
 * - skipNextSyncRef: 次の W1（state → DOM 同期）を 1 回だけスキップする。iOS coordinator が
 *   DOM を意図的に未正規化のまま state を更新する経路（emitManualText）専用。
 * - preEditSelectionRef: 直近の keydown / select 時点の textarea selection（= native 編集の
 *   直前の selection）。削除の DOM 差分同期で「自動改行だけが消えた」ケースを隣接セル削除に
 *   補正するか（collapsed）／選択範囲の削除として何もしないかの判定に使う。
 *
 * 「beforeinput で立てて次の input で解除する」種のフラグは置かない — React の
 * onBeforeInput（textInput 合成）を preventDefault すると input は来ず、フラグが残って
 * 次の無関係な操作を誤処理する（過去の不具合）。
 *
 * バンドルは useMemo で identity を固定する。ここが毎レンダー新オブジェクトだと、
 * refs を dep に持つ coordinator の useCallback/useMemo 群が全て作り直され、
 * useImperativeHandle のハンドルまで毎レンダー変わってしまう
 * （モーダルは prepareSubmit の待機を跨いで同一ハンドルを使い続ける前提。
 * 安定性は iosComposition テストの「imperative handle の安定性」で固定）。
 */
export const useGenkouyoushiInputRefs = () => {
  const isComposingRef = useRef(false);
  const skipNextSyncRef = useRef(false);
  const preEditSelectionRef = useRef<SelectionRange | null>(null);

  return useMemo(
    () => ({
      isComposingRef,
      skipNextSyncRef,
      preEditSelectionRef,
    }),
    [isComposingRef, skipNextSyncRef, preEditSelectionRef],
  );
};

export type GenkouyoushiInputRefs = ReturnType<typeof useGenkouyoushiInputRefs>;
