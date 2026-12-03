import { useCallback } from 'react';
import { wrapAndMap, stripAutoBreaksFromRendered, countNewlines } from '@/lib/genkouyoushiText';
import {
  applyDomEdit,
  buildIosWrapMapsUtf16,
  type SelectionRange,
} from '@/lib/genkouyoushiIosText';
import { GENKOUYOUSHI_GRID } from '../constants';
import { debugLog, debugLogState, traceInputEvent } from '../debugUtils';
import { getPlatformInfo } from '../utils/platformDetection';
import type { GenkouyoushiInputRefs } from './useGenkouyoushiInputRefs';
import type { IOSCompositionCoordinator } from './useIOSCompositionCoordinator';

interface UseInputHandlingProps {
  manualText: string;
  setManualText: (text: string) => void;
  setDisplayedText: (text: string) => void;
  updateCaret: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  wrap: ReturnType<typeof wrapAndMap>;
  refs: GenkouyoushiInputRefs;
  coordinator: IOSCompositionCoordinator;
  userOnBeforeInput?: React.FormEventHandler<HTMLTextAreaElement>;
  userOnInput?: React.FormEventHandler<HTMLTextAreaElement>;
  userOnCopy?: React.ClipboardEventHandler<HTMLTextAreaElement>;
  userOnCut?: React.ClipboardEventHandler<HTMLTextAreaElement>;
}

/**
 * 編集イベントの 2 経路。
 *
 * - W5 `handleBeforeInput`: React の `onBeforeInput` は native `beforeinput` ではなく
 *   `textInput`（Chrome/Safari）/ `keypress`(space) から合成される。inputType は常に
 *   undefined、削除では発火せず、preventDefault() すると後続 `input` は来ない。
 *   ここで扱うのは「文字挿入の先取り」（非 Android）と「行数上限の拒否」だけ。
 * - W10 `handleInput`: 非 composition の native 編集（削除・カット・ペースト・space・
 *   Android の全入力・undo …）を、変更前 manual を baseline にした DOM 差分で state へ
 *   同期する唯一の経路（applyDomEdit）。IME 確定は compositionend（W4）が同じ関数で同期する。
 */
export const useInputHandling = ({
  manualText,
  setManualText,
  setDisplayedText,
  updateCaret,
  textareaRef,
  wrap,
  refs,
  coordinator,
  userOnBeforeInput,
  userOnInput,
  userOnCopy,
  userOnCut,
}: UseInputHandlingProps) => {
  const { isComposingRef, preEditSelectionRef } = refs;

  const handleBeforeInput = useCallback(
    (event: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => {
      const nativeEvent = event.nativeEvent as InputEvent & {
        isComposing?: boolean;
        inputType?: string;
        data?: string | null;
        dataTransfer?: DataTransfer | null;
      };

      // トレーサー: あらゆる early return より前に記録（実機 fixture 採取用）
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler: 'beforeinput',
        inputType: nativeEvent.inputType,
        isComposing: nativeEvent.isComposing,
        data: nativeEvent.data ?? null,
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });

      // iOS composition-safe routing（legacy ガード群より前・preventDefault しない）。
      // composition 系イベントは phase に関係なく coordinator に集約される。
      if (coordinator.routeBeforeInput(event.currentTarget, nativeEvent)) {
        userOnBeforeInput?.(event);
        return;
      }

      // TextEvent の無い環境（jsdom / Firefox）では React が compositionend から
      // onBeforeInput を合成する（nativeEvent = CompositionEvent）。確定文字は W4 が
      // 同期済みなので、ここで insertText として再適用しない
      if ((nativeEvent as Event).type === 'compositionend') {
        userOnBeforeInput?.(event);
        return;
      }

      // IME composition 中はブラウザに任せ、compositionend（W4）で同期する
      // （Slate, ProseMirror, Lexical と同じアプローチ）
      if (isComposingRef.current) {
        userOnBeforeInput?.(event);
        return;
      }

      const pasteData = nativeEvent.dataTransfer?.getData?.('text') ?? null;
      const rawData = (nativeEvent.data ?? pasteData ?? '') as string;
      // textarea の value は CRLF/CR を LF に正規化する。manual に '\r' が残ると
      // rendered(manual) と DOM が永久に食い違い、以後の差分同期の baseline が壊れる
      const data = typeof rawData === 'string' ? rawData.replace(/\r\n?/g, '\n') : '';
      if (data.length === 0) {
        // keypress 合成（space 等）は nativeEvent.data を持たない → native 挿入 → W10 が同期
        userOnBeforeInput?.(event);
        return;
      }
      // '\n' 単体 = Enter。複数行ペーストは本文どおり挿入する（`includes('\n')` で
      // insertLineBreak 扱いにすると '\n' 1 個に潰れる）
      const inputType = nativeEvent.inputType ?? (data === '\n' ? 'insertLineBreak' : 'insertText');
      if (inputType !== 'insertText' && inputType !== 'insertLineBreak') {
        userOnBeforeInput?.(event);
        return;
      }
      const insert = inputType === 'insertLineBreak' ? '\n' : data;

      debugLog('🔄 handleBeforeInput processing:', {
        inputType,
        data: data.slice(0, 10),
        currentManualText: manualText.slice(0, 30),
      });

      const textarea = event.currentTarget;
      const selStart = textarea.selectionStart ?? 0;
      const selEnd = textarea.selectionEnd ?? 0;

      // selectionStart/End は UTF-16 だが wrapAndMap の写像はセグメント添字で、
      // 結合セグメント（❤️ = 2 code unit で 1 セル等）以降は互換がない
      // （例: '❤️A' の sel=2 が写像未定義 → 末尾 fallback で '❤️xA' が '❤️Ax' になる）。
      // 全プラットフォームで UTF-16 境界写像を使う（BMP のみのテキストでは従来と同値）。
      const idleMaps = buildIosWrapMapsUtf16(
        manualText,
        GENKOUYOUSHI_GRID.cols,
        GENKOUYOUSHI_GRID.rows,
      );
      const manualStart = Math.min(
        idleMaps.renderedToManualUtf16[Math.min(selStart, idleMaps.renderedText.length)] ??
          manualText.length,
        manualText.length,
      );
      const manualEnd = Math.max(
        Math.min(
          idleMaps.renderedToManualUtf16[Math.min(selEnd, idleMaps.renderedText.length)] ??
            manualText.length,
          manualText.length,
        ),
        manualStart,
      );

      const updated = manualText.slice(0, manualStart) + insert + manualText.slice(manualEnd);

      // 行数上限は拒否（截断すると末尾行が消える）。全プラットフォームで試みる —
      // Android で preventDefault が効かなかった場合は W10 側の applyDomEdit が拒否する
      if (countNewlines(updated) > GENKOUYOUSHI_GRID.rows - 1) {
        event.preventDefault();
        userOnBeforeInput?.(event);
        return;
      }

      // Android: textInput/beforeinput の preventDefault は IME 経路で信頼できない
      // （W3C input-events #92）。先取りせず native に書かせ、input（W10）で DOM 差分同期する
      if (getPlatformInfo().isAndroid) {
        userOnBeforeInput?.(event);
        return;
      }

      // 非 Android: 先取りして DOM と state を同時に更新する（desktop / iOS idle の実績経路）。
      // preventDefault 済みなので後続 input は来ない — 「次の input で解除する」フラグは置かない
      event.preventDefault();

      let finalManual = updated;
      let finalManualCaret = manualStart + insert.length;
      let finalWrapped = wrapAndMap(updated, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);

      const sanitizedManual = stripAutoBreaksFromRendered(
        finalWrapped.renderedText,
        GENKOUYOUSHI_GRID.cols,
      );
      if (sanitizedManual !== finalManual) {
        finalManual = sanitizedManual;
        finalWrapped = wrapAndMap(finalManual, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
        finalManualCaret = Math.min(finalManualCaret, finalManual.length); // UTF-16 空間のまま clamp
      }

      // native maxLength は全プラットフォームで除去済みのため 54 セル上限をここで適用
      const cappedManual = coordinator.capManualForIdle(finalManual);
      if (cappedManual !== finalManual) {
        finalManual = cappedManual;
        finalWrapped = wrapAndMap(finalManual, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
        finalManualCaret = Math.min(finalManualCaret, finalManual.length);
      }

      // caret → rendered も UTF-16 境界写像で（セグメント表は setSelectionRange の
      // UTF-16 offset と互換がなく、結合セグメント以降でズレる）
      const renderedCaret =
        buildIosWrapMapsUtf16(finalManual, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows)
          .manualToRenderedUtf16[Math.min(finalManualCaret, finalManual.length)] ??
        finalWrapped.renderedText.length;

      debugLogState(
        `After ${inputType}`,
        finalManual,
        finalWrapped.renderedText,
        GENKOUYOUSHI_GRID.cols,
        GENKOUYOUSHI_GRID.rows,
      );

      debugLog('🎯 BeforeInput processed:', {
        inputType,
        manualBefore: manualText.slice(0, 30),
        manualAfter: finalManual.slice(0, 30),
        renderedBefore: wrap.renderedText.slice(0, 30),
        renderedAfter: finalWrapped.renderedText.slice(0, 30),
      });

      // DOM を先に canonical へ（state 更新後の W1 は「DOM === rendered」を見て書かない）
      if (textareaRef.current) {
        textareaRef.current.value = finalWrapped.renderedText;
        textareaRef.current.setSelectionRange(renderedCaret, renderedCaret);
      }

      setManualText(finalManual);
      setDisplayedText(finalWrapped.renderedText);
      updateCaret();
      coordinator.notifyIdleManual(finalManual); // iOS: committed/baseline を同期更新（非 iOS は no-op）

      debugLog('✅ handleBeforeInput completed:', {
        inputType,
        finalManualText: finalManual.slice(0, 30),
        finalRenderedText: finalWrapped.renderedText.slice(0, 30),
      });

      userOnBeforeInput?.(event);
    },
    [
      manualText,
      updateCaret,
      userOnBeforeInput,
      setManualText,
      wrap.renderedText,
      setDisplayedText,
      textareaRef,
      coordinator,
      isComposingRef,
    ],
  );

  /**
   * DOM 差分同期: 変更前 manual（= 編集前の canonical DOM。W1 がシード済み）との diff で
   * manual を復元し、行数上限は拒否・セル/units 上限は截断して DOM を canonical に戻す。
   * 列位置ヒューリスティック（strip）は編集後 DOM では auto-break を誤認するので使わない。
   */
  const syncFromDom = useCallback(
    (el: HTMLTextAreaElement, inputType: string, preEditSelection: SelectionRange | null) => {
      const result = applyDomEdit(
        manualText,
        el.value,
        el.selectionStart ?? el.value.length,
        inputType,
        preEditSelection,
      );

      // DOM を先に canonical へ（state 更新後の W1 は「DOM === rendered」を見て書かない）。
      // 書き換え不要なら native の caret には触らない（IME との干渉を最小化）
      if (el.value !== result.renderedText) {
        el.value = result.renderedText;
        el.setSelectionRange(result.renderedCaret, result.renderedCaret);
      }

      if (result.manual !== manualText) {
        setManualText(result.manual);
        setDisplayedText(result.renderedText);
        coordinator.notifyIdleManual(result.manual);
      }
      updateCaret();

      debugLog('✅ synced from DOM:', {
        inputType,
        manualText: result.manual.slice(0, 30),
        renderedText: result.renderedText.slice(0, 30),
      });
    },
    [coordinator, manualText, setDisplayedText, setManualText, updateCaret],
  );

  /**
   * 現在の選択範囲を manual（auto-break を除いた本文）として取り出す。
   * DOM が canonical な idle でのみ写像できる（それ以外は null = native に任せる）。
   */
  const selectedManual = useCallback(
    (el: HTMLTextAreaElement): { text: string; start: number; end: number } | null => {
      if (isComposingRef.current || coordinator.phaseRef.current !== 'idle') return null;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? start;
      if (start === end) return null;
      const maps = buildIosWrapMapsUtf16(
        manualText,
        GENKOUYOUSHI_GRID.cols,
        GENKOUYOUSHI_GRID.rows,
      );
      if (el.value !== maps.renderedText) return null;
      const manualStart = Math.min(
        maps.renderedToManualUtf16[start] ?? manualText.length,
        manualText.length,
      );
      const manualEnd = Math.min(
        maps.renderedToManualUtf16[end] ?? manualText.length,
        manualText.length,
      );
      return { text: manualText.slice(manualStart, manualEnd), start, end };
    },
    [coordinator, isComposingRef, manualText],
  );

  /**
   * コピー: textarea の value には auto-break '\n' が含まれるため、そのまま clipboard に乗ると
   * 貼り付け先（この入力欄自身を含む）で手動改行に化ける。選択範囲を manual に写像して書く。
   * consumer の onCopy は先に呼び、preventDefault 済み（独自 payload / 拒否）なら何もしない
   */
  const handleCopy = useCallback<React.ClipboardEventHandler<HTMLTextAreaElement>>(
    (event) => {
      userOnCopy?.(event);
      if (event.isDefaultPrevented()) return;
      const selection = selectedManual(event.currentTarget);
      if (selection && event.clipboardData) {
        event.preventDefault();
        event.clipboardData.setData('text/plain', selection.text);
      }
    },
    [selectedManual, userOnCopy],
  );

  /**
   * カット: コピーと同じ payload を書き、選択範囲の削除は setRangeText + DOM 差分同期で行う。
   * consumer の onCut は native 転送時と同じく「既定動作の前」に呼び、preventDefault 済みなら
   * 削除も payload も行わない（取り消せる契約を維持）
   */
  const handleCut = useCallback<React.ClipboardEventHandler<HTMLTextAreaElement>>(
    (event) => {
      userOnCut?.(event);
      if (event.isDefaultPrevented()) return;
      const el = event.currentTarget;
      const selection = selectedManual(el);
      if (!selection || !event.clipboardData) {
        return; // native cut → input(deleteByCut) → syncFromDom
      }
      event.preventDefault();
      event.clipboardData.setData('text/plain', selection.text);
      el.setRangeText('', selection.start, selection.end, 'start'); // input は発火しない
      syncFromDom(el, 'deleteByCut', { start: selection.start, end: selection.end });
    },
    [selectedManual, syncFromDom, userOnCut],
  );

  const handleInput = useCallback<React.FormEventHandler<HTMLTextAreaElement>>(
    (event) => {
      const nativeEvent = event.nativeEvent as InputEvent & {
        isComposing?: boolean;
        inputType?: string;
        data?: string | null;
      };

      // トレーサー: あらゆる early return より前に記録
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler: 'input',
        inputType: nativeEvent.inputType,
        isComposing: nativeEvent.isComposing,
        data: nativeEvent.data ?? null,
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });

      // iOS composition-safe routing: trailing input（isComposing:true のまま届く）が
      // 下の isComposingInput ガードに飲まれる前に、phase 非依存で捕捉する。
      if (coordinator.routeInput(event.currentTarget, nativeEvent)) {
        userOnInput?.(event);
        return;
      }

      const inputType = nativeEvent?.inputType ?? '';
      const isComposingInput =
        isComposingRef.current ||
        nativeEvent?.isComposing ||
        inputType.startsWith('insertComposition');

      if (isComposingInput) {
        // 変換中の DOM は compositionend（W4）が差分同期する
        userOnInput?.(event);
        return;
      }

      // 編集前 selection（keydown / select で記録）: 削除が「自動改行だけを選択して消した」のか
      // 「行頭で collapsed Backspace した」のかは編集後 DOM だけでは区別できない
      syncFromDom(event.currentTarget, inputType, preEditSelectionRef.current);

      userOnInput?.(event);
    },
    [userOnInput, coordinator, isComposingRef, preEditSelectionRef, syncFromDom],
  );

  return {
    handleBeforeInput,
    handleInput,
    handleCopy,
    handleCut,
  };
};
