import { useCallback, useRef } from 'react';
import {
  wrapAndMap,
  stripAutoBreaksFromRendered,
  segmentGraphemesForGrid,
  deleteCellBeforeUtf16,
  deleteCellAtUtf16,
} from '@/lib/genkouyoushiText';
import { buildIosWrapMapsUtf16 } from '@/lib/genkouyoushiIosText';
import { GENKOUYOUSHI_GRID, GENKOUYOUSHI_ANDROID } from '../constants';
import { debugLog, debugLogGroup, debugLogState, traceInputEvent } from '../debugUtils';
import { getPlatformInfo, isAndroidChrome } from '../utils/platformDetection';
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
}

/**
 * Android で期待する状態を保持する型
 */
interface ExpectedState {
  manualText: string;
  renderedText: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * inputType が削除操作かどうかを判定
 * W3C Input Events Level 2 の全削除タイプをカバー
 */
const isDeletionInputType = (inputType: string): boolean => {
  return (
    inputType === 'deleteContentBackward' ||
    inputType === 'deleteContentForward' ||
    inputType === 'deleteByCut' ||
    inputType === 'deleteByDrag' ||
    inputType === 'deleteSoftLineBackward' ||
    inputType === 'deleteSoftLineForward' ||
    inputType === 'deleteHardLineBackward' ||
    inputType === 'deleteHardLineForward' ||
    inputType === 'deleteWordBackward' ||
    inputType === 'deleteWordForward' ||
    inputType === 'deleteEntireSoftLine'
  );
};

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
}: UseInputHandlingProps) => {
  const {
    isComposingRef,
    handledByBeforeInputRef,
    awaitingNativeInputRef,
    skipNextSyncRef,
    processedByKeydownRef,
    lastDeleteKeyRef,
    keydownSelStartRef,
    keydownSelEndRef,
  } = refs;

  // Android 用の状態管理
  const pendingAndroidValidationRef = useRef(false);
  const expectedStateRef = useRef<ExpectedState | null>(null);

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

      if (processedByKeydownRef.current) {
        processedByKeydownRef.current = false;
        userOnBeforeInput?.(event);
        return;
      }

      // IME composition 中の処理
      // 重要: Android Chrome では beforeInput の preventDefault() が効かないため、
      // composition 中はブラウザに任せて、compositionEnd で状態を同期する
      // （Slate, ProseMirror, Lexical と同じアプローチ）
      if (isComposingRef.current) {
        const platformInfo = getPlatformInfo();
        const isAndroidPath = GENKOUYOUSHI_ANDROID.enabled && platformInfo.isAndroidChrome;

        if (isAndroidPath) {
          // Android composition 中は何もしない - ブラウザに任せる
          // compositionEnd で状態を同期する
          userOnBeforeInput?.(event);
          return;
        }

        // Non-Android: 従来の処理を継続
        userOnBeforeInput?.(event);
        return;
      }

      const maxNewlines = GENKOUYOUSHI_GRID.rows - 1;
      const rawInputType = nativeEvent.inputType;
      const pasteData = nativeEvent.dataTransfer?.getData?.('text') ?? null;
      const data = (nativeEvent.data ?? pasteData ?? '') as string;
      const hasData = typeof data === 'string' && data.length > 0;
      let inputType = rawInputType;

      if (!inputType) {
        if (hasData && data.includes('\n')) {
          inputType = 'insertLineBreak';
        } else if (hasData) {
          inputType = 'insertText';
        }
      }

      debugLog('🔄 handleBeforeInput processing:', {
        inputType,
        data: data?.slice(0, 10),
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

      const replaceRange = (text: string, start: number, end: number, insert: string) =>
        text.slice(0, start) + insert + text.slice(end);

      const wouldInsert =
        inputType === 'insertLineBreak' || (inputType === 'insertText' && data.includes('\n'));
      if (wouldInsert) {
        const newManual = replaceRange(
          manualText,
          manualStart,
          manualEnd,
          inputType === 'insertLineBreak' ? '\n' : data,
        );
        const newlineCount = (newManual.match(/\n/g) || []).length;
        if (newlineCount > maxNewlines) {
          event.preventDefault();
          userOnBeforeInput?.(event);
          return;
        }
      }

      let updated = manualText;
      let newManualCaret = manualStart;

      if (inputType === 'insertText') {
        updated = replaceRange(manualText, manualStart, manualEnd, data);
        newManualCaret = manualStart + (data ? data.length : 0);
      } else if (inputType === 'insertLineBreak') {
        updated = replaceRange(manualText, manualStart, manualEnd, '\n');
        newManualCaret = manualStart + 1;
      } else if (inputType === 'deleteContentBackward') {
        debugLog('🗑️ beforeInput deleteContentBackward:', {
          manualStart,
          manualEnd,
          manualText: manualText.slice(0, 30),
        });

        if (manualStart !== manualEnd) {
          updated = replaceRange(manualText, manualStart, manualEnd, '');
          newManualCaret = manualStart;
        } else if (manualStart > 0) {
          // UTF-16 caret 直前のセル（結合セグメント込み）を丸ごと削除
          const deletion = deleteCellBeforeUtf16(manualText, manualStart);
          if (!deletion) {
            userOnBeforeInput?.(event);
            return;
          }
          updated = deletion.text;
          newManualCaret = deletion.caret;
          const deletedChar = manualText.slice(
            deletion.caret,
            deletion.caret + (manualText.length - deletion.text.length),
          );

          debugLog('🗑️ Character deleted:', {
            deletedChar,
            newManualText: updated.slice(0, 30),
            newCaret: newManualCaret,
          });

          debugLogGroup('🔥 Delete Operation Debug', () => {
            console.log('Deleted character:', JSON.stringify(deletedChar));
            console.log('Manual before:', JSON.stringify(manualText));
            console.log('Manual after:', JSON.stringify(updated));
            console.log('Manual caret: %d → %d', manualStart, newManualCaret);
          });
        } else if (manualStart === 0 && manualEnd === 0 && manualText.length > 0) {
          const g = segmentGraphemesForGrid(manualText);
          const deletedChar = g.shift();
          updated = g.join('');
          newManualCaret = 0;

          debugLog('🗑️ Leading character deleted:', {
            deletedChar,
            newManualText: updated.slice(0, 30),
            newCaret: newManualCaret,
          });
        } else {
          userOnBeforeInput?.(event);
          return;
        }
      } else if (inputType === 'deleteContentForward') {
        if (manualStart !== manualEnd) {
          updated = replaceRange(manualText, manualStart, manualEnd, '');
          newManualCaret = manualStart;
        } else {
          const deletion = deleteCellAtUtf16(manualText, manualStart);
          if (!deletion) {
            userOnBeforeInput?.(event);
            return;
          }
          updated = deletion.text;
          newManualCaret = deletion.caret;
        }
      } else {
        userOnBeforeInput?.(event);
        return;
      }

      // preventDefault を試みる（Android では効かない可能性あり）
      event.preventDefault();
      handledByBeforeInputRef.current = true;
      awaitingNativeInputRef.current = true;
      skipNextSyncRef.current = true;

      let finalManual = updated;
      let finalManualCaret = newManualCaret;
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

      // Android Chrome の場合: 状態更新は行うが、input イベントで DOM を再検証
      const platformInfo = getPlatformInfo();
      const isAndroidPath = GENKOUYOUSHI_ANDROID.enabled && platformInfo.isAndroidChrome;

      if (isAndroidPath) {
        // 期待する状態を保存（input イベントで検証用）
        expectedStateRef.current = {
          manualText: finalManual,
          renderedText: finalWrapped.renderedText,
          selectionStart: renderedCaret,
          selectionEnd: renderedCaret,
        };
        pendingAndroidValidationRef.current = true;
      }

      // 常に DOM と状態を更新（Android でも）
      // Android の場合、ブラウザが preventDefault() を無視して DOM を上書きする可能性があるため、
      // input イベントで再検証・修正を行う
      if (textareaRef.current) {
        const oldValue = textareaRef.current.value;
        textareaRef.current.value = finalWrapped.renderedText;
        textareaRef.current.setSelectionRange(renderedCaret, renderedCaret);

        debugLog('✅ DOM updated:', {
          oldValue: oldValue.slice(0, 30),
          newValue: textareaRef.current.value.slice(0, 30),
          caret: renderedCaret,
          isAndroidPath,
        });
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
      handledByBeforeInputRef,
      awaitingNativeInputRef,
      skipNextSyncRef,
      processedByKeydownRef,
    ],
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

      if (processedByKeydownRef.current) {
        processedByKeydownRef.current = false;
        debugLog('⏭️ handleInput skipped (processed by keydown fallback)');
        userOnInput?.(event);
        return;
      }

      // Android 検証処理：ブラウザが preventDefault() を無視して DOM を変更した場合に修正
      if (pendingAndroidValidationRef.current && expectedStateRef.current) {
        // IME composition 中は検証を延期（変換候補が消える問題を防止）
        if (isComposingRef.current) {
          pendingAndroidValidationRef.current = false;
          expectedStateRef.current = null;
          userOnInput?.(event);
          return;
        }

        pendingAndroidValidationRef.current = false;

        const currentDOMValue = event.currentTarget.value;
        const currentSelStart = event.currentTarget.selectionStart ?? 0;
        const currentSelEnd = event.currentTarget.selectionEnd ?? currentSelStart;
        const expected = expectedStateRef.current;

        // DOM と selection の両方を検証
        // Unicode 正規化（NFC）を適用して比較（IME が NFD で入力する可能性があるため）
        const normalizedDOM = currentDOMValue.normalize('NFC');
        const normalizedExpected = expected.renderedText.normalize('NFC');
        const isDOMMismatch = normalizedDOM !== normalizedExpected;
        const isSelectionMismatch =
          currentSelStart !== expected.selectionStart || currentSelEnd !== expected.selectionEnd;

        if (isDOMMismatch || isSelectionMismatch) {
          // ブラウザが preventDefault() を無視して DOM を変更した（Android Chrome の動作）
          if (!GENKOUYOUSHI_ANDROID.validationOnly) {
            // DOM を期待値に修正（状態は beforeInput で既に更新済み）
            event.currentTarget.value = expected.renderedText;
            event.currentTarget.setSelectionRange(expected.selectionStart, expected.selectionEnd);

            // 次の useEffect での同期をスキップ
            skipNextSyncRef.current = true;

            updateCaret();
          }
        }

        expectedStateRef.current = null;
        handledByBeforeInputRef.current = false;
        awaitingNativeInputRef.current = false;
        userOnInput?.(event);
        return;
      }

      if (handledByBeforeInputRef.current) {
        handledByBeforeInputRef.current = false;
        awaitingNativeInputRef.current = false;
        debugLog('⏭️ handleInput skipped (handled by beforeInput)');
        userOnInput?.(event);
        return;
      }

      const isComposingInput =
        isComposingRef.current ||
        nativeEvent?.isComposing ||
        nativeEvent?.inputType?.startsWith?.('insertComposition');

      if (isComposingInput) {
        userOnInput?.(event);
        return;
      }

      // Android で composition が終わった直後の入力を処理
      // Slate のアプローチ: DOM から状態を同期（reconciliation）
      const platformInfo = getPlatformInfo();
      const isAndroidPath = GENKOUYOUSHI_ANDROID.enabled && platformInfo.isAndroidChrome;

      if (isAndroidPath && !handledByBeforeInputRef.current) {
        // Android で beforeInput が処理されなかった場合（preventDefault が効かなかった）
        // DOM の値を信頼して状態を同期
        const currentDOMValue = event.currentTarget.value;
        const currentCaret = event.currentTarget.selectionStart ?? 0;
        // capManualForIdle: preventDefault が効かず native が書いた値にも 54 セル/units
        // 上限を適用（native maxLength は除去済みのため、ここが Android paste の上限）
        const manualOnly = coordinator.capManualForIdle(
          stripAutoBreaksFromRendered(currentDOMValue, GENKOUYOUSHI_GRID.cols),
        );
        const nextWrapped = wrapAndMap(manualOnly, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);

        // DOM と rendered が一致しない場合のみ更新
        if (currentDOMValue !== nextWrapped.renderedText) {
          event.currentTarget.value = nextWrapped.renderedText;
          // caret 位置を調整（auto-break の影響を考慮）
          const adjustedCaret = Math.min(currentCaret, nextWrapped.renderedText.length);
          event.currentTarget.setSelectionRange(adjustedCaret, adjustedCaret);
          updateCaret();
        }

        if (manualOnly !== manualText) {
          setManualText(manualOnly);
          setDisplayedText(nextWrapped.renderedText);
          skipNextSyncRef.current = true;
        }

        userOnInput?.(event);
        return;
      }

      const currentValue = event.currentTarget.value;
      const inputType = nativeEvent?.inputType ?? '';

      // inputType ベースの削除検出（拡張版）
      const isDeletionByInputType = isDeletionInputType(inputType);

      // 従来の keydown ベースの検出と組み合わせ
      const isDeletionOperation = isDeletionByInputType || lastDeleteKeyRef.current !== null;

      // Android で keydown が取得できなかった場合のフォールバック
      const isAndroidDeletionFallback =
        isDeletionByInputType && !lastDeleteKeyRef.current && isAndroidChrome();

      if (isAndroidDeletionFallback && GENKOUYOUSHI_ANDROID.enabled) {
        // DOM の値から manual テキストを抽出
        const manualOnly = stripAutoBreaksFromRendered(currentValue, GENKOUYOUSHI_GRID.cols);
        const nextWrapped = wrapAndMap(manualOnly, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);

        // caret 位置を現在の DOM から取得
        const currentCaret = event.currentTarget.selectionStart ?? 0;

        // DOM と状態を同期
        if (event.currentTarget.value !== nextWrapped.renderedText) {
          event.currentTarget.value = nextWrapped.renderedText;
        }

        // caret 位置を調整（auto-break の影響を考慮）
        const adjustedCaret = Math.min(currentCaret, nextWrapped.renderedText.length);
        event.currentTarget.setSelectionRange(adjustedCaret, adjustedCaret);

        setManualText(manualOnly);
        setDisplayedText(nextWrapped.renderedText);
        skipNextSyncRef.current = true;
        updateCaret();

        userOnInput?.(event);
        return;
      }

      if (isDeletionOperation && !handledByBeforeInputRef.current) {
        // W5 と同じ UTF-16 境界写像（セグメント表は selection の UTF-16 offset と非互換）
        const snapshot = buildIosWrapMapsUtf16(
          manualText,
          GENKOUYOUSHI_GRID.cols,
          GENKOUYOUSHI_GRID.rows,
        );
        const selStart = keydownSelStartRef.current ?? textareaRef.current?.selectionStart ?? 0;
        const selEnd = keydownSelEndRef.current ?? textareaRef.current?.selectionEnd ?? selStart;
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
        } else if (lastDeleteKeyRef.current === 'Backspace') {
          const deletion = deleteCellBeforeUtf16(manualText, manualStart);
          if (deletion) {
            updated = deletion.text;
            newManualCaret = deletion.caret;
          } else {
            lastDeleteKeyRef.current = null;
            keydownSelStartRef.current = null;
            keydownSelEndRef.current = null;
            userOnInput?.(event);
            return;
          }
        } else if (lastDeleteKeyRef.current === 'Delete') {
          const deletion = deleteCellAtUtf16(manualText, manualStart);
          if (deletion) {
            updated = deletion.text;
            newManualCaret = deletion.caret;
          } else {
            lastDeleteKeyRef.current = null;
            keydownSelStartRef.current = null;
            keydownSelEndRef.current = null;
            userOnInput?.(event);
            return;
          }
        }

        const wrappedNext = wrapAndMap(updated, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
        const renderedCaret =
          buildIosWrapMapsUtf16(updated, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows)
            .manualToRenderedUtf16[Math.min(newManualCaret, updated.length)] ??
          wrappedNext.renderedText.length;

        if (textareaRef.current) {
          textareaRef.current.value = wrappedNext.renderedText;
          textareaRef.current.setSelectionRange(renderedCaret, renderedCaret);
        }

        setManualText(updated);
        setDisplayedText(wrappedNext.renderedText);
        updateCaret();
        coordinator.notifyIdleManual(updated);
        lastDeleteKeyRef.current = null;
        keydownSelStartRef.current = null;
        keydownSelEndRef.current = null;
        userOnInput?.(event);
        return;
      }

      debugLog('⚙️ handleInput processing:', {
        currentValue: currentValue.slice(0, 30),
        manualText: manualText.slice(0, 30),
        inputType,
      });

      const manualOnly = stripAutoBreaksFromRendered(currentValue, GENKOUYOUSHI_GRID.cols);
      let nextManual = manualOnly;
      let nextWrapped = wrapAndMap(nextManual, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);

      const sanitizedManual = stripAutoBreaksFromRendered(
        nextWrapped.renderedText,
        GENKOUYOUSHI_GRID.cols,
      );
      if (sanitizedManual !== nextManual) {
        nextManual = sanitizedManual;
        nextWrapped = wrapAndMap(nextManual, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
      }

      // 54 セル上限（paste 等の一括投入をここで截断 — native maxLength は除去済み）
      const cappedNextManual = coordinator.capManualForIdle(nextManual);
      if (cappedNextManual !== nextManual) {
        nextManual = cappedNextManual;
        nextWrapped = wrapAndMap(nextManual, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows);
      }

      // DOM は常に clamp 後の rendered へ正規化する（state 差分の外で行う —
      // 満杯時の paste は截断後 nextManual === manualText となり、内側に置くと
      // textarea だけ上限超過のまま残って DOM・state・キャレットが再び食い違う）
      if (textareaRef.current && textareaRef.current.value !== nextWrapped.renderedText) {
        textareaRef.current.value = nextWrapped.renderedText;
      }

      if (nextManual !== manualText) {
        setManualText(nextManual);
        setDisplayedText(nextWrapped.renderedText);
        coordinator.notifyIdleManual(nextManual);
      }

      debugLog('✅ handleInput completed:', {
        finalManualText: nextManual.slice(0, 30),
        finalRenderedText: nextWrapped.renderedText.slice(0, 30),
        domValue: textareaRef.current?.value.slice(0, 30),
        wasDeletionOperation: isDeletionOperation,
      });

      userOnInput?.(event);
    },
    [
      userOnInput,
      manualText,
      setManualText,
      textareaRef,
      setDisplayedText,
      updateCaret,
      coordinator,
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

  return {
    handleBeforeInput,
    handleInput,
  };
};
