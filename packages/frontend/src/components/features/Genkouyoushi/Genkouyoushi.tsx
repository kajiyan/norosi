'use client';

import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import './Genkouyoushi.css';
import { cn } from '@/lib/cn';
import {
  wrapAndMap,
  getManualFromRendered,
  segmentGraphemesForGrid,
  computeUnavailableCellCount,
} from '@/lib/genkouyoushiText';
import { GENKOUYOUSHI_GRID } from './constants';
import { getGenkouyoushiVars } from '@/lib/genkouyoushiTokens';
import type { GenkouyoushiProps } from './types';
import { createInitialManual, renderMetricIcon, isValidMetrics, getDisplayMetrics } from './utils';
import { setupDebugUtilities, traceInputEvent } from './debugUtils';
import { useGenkouyoushiInputRefs } from './hooks/useGenkouyoushiInputRefs';
import { useIOSCompositionCoordinator } from './hooks/useIOSCompositionCoordinator';
import { useInputHandling } from './hooks/useInputHandling';
import { useCompositionHandling } from './hooks/useCompositionHandling';
import { useCaretHandling } from './hooks/useCaretHandling';
import { useKeyboardHandling } from './hooks/useKeyboardHandling';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export const Genkouyoushi: React.FC<GenkouyoushiProps> = ({
  size = 'large',
  value,
  defaultValue,
  onChange,
  className,
  style,
  textareaProps,
  metrics = [],
  displayOnly = false,
  ref,
  onDraftStateChange,
}) => {
  const {
    onBeforeInput: userOnBeforeInput,
    onInput: userOnInput,
    onCompositionStart: userOnCompositionStart,
    onCompositionUpdate: userOnCompositionUpdate,
    onCompositionEnd: userOnCompositionEnd,
    onFocus: userOnFocus,
    onBlur: userOnBlur,
    onKeyDown: userOnKeyDown,
    onKeyUp: userOnKeyUp,
    onClick: userOnClick,
    onSelect: userOnSelect,
    ...forwardTextareaProps
  } = textareaProps ?? {};

  const isControlled = value !== undefined;
  const [internalManual, setInternalManual] = useState(() =>
    createInitialManual(value, defaultValue),
  );
  const manualText = isControlled ? (value ?? '') : internalManual;

  const setManualText = useCallback(
    (next: string) => {
      if (!isControlled) {
        setInternalManual(next);
      }
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const cssVars = useMemo(() => getGenkouyoushiVars(size), [size]);
  const wrap = useMemo(
    () => wrapAndMap(manualText, GENKOUYOUSHI_GRID.cols, GENKOUYOUSHI_GRID.rows),
    [manualText],
  );

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const ignoreThrottledUpdateRef = useRef(false);
  const [displayedText, setDisplayedText] = useState(wrap.renderedText);

  // 共有 refs（4 hook + coordinator が参照する可変フラグ群）
  const refs = useGenkouyoushiInputRefs();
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

  // Initialize caret handling first
  const {
    caretIndex,
    isFocused,
    isFocusedRef,
    setCaretIndex,
    updateCaret,
    handleFocus,
    handleBlur,
  } = useCaretHandling({
    displayedText,
    textareaRef,
  });

  // iOS composition-safe mode coordinator（非 iOS / flag OFF では全メソッド不活性）
  const coordinator = useIOSCompositionCoordinator({
    refs,
    textareaRef,
    manualText,
    setManualText,
    setDisplayedText,
    setCaretIndex,
    isFocusedRef,
    onDraftStateChange,
  });

  // Initialize input handling
  const { handleBeforeInput, handleInput } = useInputHandling({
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
  });

  // Initialize composition handling
  const { handleCompositionStart, handleCompositionUpdate, handleCompositionEnd } =
    useCompositionHandling({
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
    });

  // Initialize keyboard handling
  const { handleKeyDown, handleKeyUp, handleClick, handleSelect } = useKeyboardHandling({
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
  });

  // Handle focus events
  const wrappedHandleFocus = useCallback(
    (event: React.FocusEvent<HTMLTextAreaElement>) => {
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler: 'focus',
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });
      handleFocus(event, userOnFocus);
      // iOS: focusEpoch++・token 失効・timedOutPendingEnd からの回復・caret 即描画
      coordinator.onFocus(event.currentTarget);
    },
    [coordinator, handleFocus, userOnFocus],
  );

  const wrappedHandleBlur = useCallback(
    (event: React.FocusEvent<HTMLTextAreaElement>) => {
      traceInputEvent({
        t: Math.round(event.timeStamp),
        handler: 'blur',
        value: event.currentTarget.value,
        selStart: event.currentTarget.selectionStart,
        selEnd: event.currentTarget.selectionEnd,
        phase: coordinator.phaseRef.current,
        epoch: coordinator.sessionRef.current.epoch,
        focusEpoch: coordinator.focusEpochRef.current,
      });
      // iOS: blur は終了標識（activity）。即 reconcile せず静穏に合流させる
      coordinator.onBlur(event.currentTarget);
      handleBlur(event, userOnBlur);
    },
    [coordinator, handleBlur, userOnBlur],
  );

  // Textarea value sync effect
  useIsomorphicLayoutEffect(() => {
    if (!textareaRef.current) return;

    if (isComposingRef.current) return;

    // iOS composition-safe: settling/timedOut/pendingNormalize 中は skip 消費より前に停止
    if (coordinator.isBlockingDomSync()) return;

    if (skipNextSyncRef.current) {
      skipNextSyncRef.current = false;
      return;
    }

    if (awaitingNativeInputRef.current || handledByBeforeInputRef.current) {
      return;
    }

    const domManual = getManualFromRendered(textareaRef.current.value, GENKOUYOUSHI_GRID.cols);
    if (domManual !== manualText) {
      return;
    }

    const newValue = wrap.renderedText;
    if (textareaRef.current.value !== newValue) {
      textareaRef.current.value = newValue;
    }
    setDisplayedText(newValue);
  }, [
    wrap.renderedText,
    manualText,
    isComposingRef,
    skipNextSyncRef,
    awaitingNativeInputRef,
    handledByBeforeInputRef,
    coordinator,
  ]);

  // Additional sync check effect
  useIsomorphicLayoutEffect(() => {
    if (!textareaRef.current || isComposingRef.current) return;

    // iOS composition-safe: W1 が skipNextSyncRef を消費した後でも W2 が書かないよう明示ガード
    if (coordinator.isBlockingDomSync()) return;

    if (skipNextSyncRef.current) {
      return;
    }

    if (awaitingNativeInputRef.current || handledByBeforeInputRef.current) {
      return;
    }

    const currentDOMValue = textareaRef.current.value;
    const expectedValue = wrap.renderedText;

    const domManual = getManualFromRendered(currentDOMValue, GENKOUYOUSHI_GRID.cols);
    if (domManual !== manualText) {
      return;
    }

    if (currentDOMValue !== expectedValue) {
      textareaRef.current.value = expectedValue;
    }
  });

  // Setup debug utilities
  useEffect(() => {
    setupDebugUtilities(textareaRef);
  }, []);

  // iOS: 送信中 disabled 化で blur が発火しない WebKit ケースの後始末
  const textareaDisabled = !!forwardTextareaProps?.disabled;
  useEffect(() => {
    if (textareaDisabled) {
      coordinator.onDisabledChange(true);
    }
  }, [textareaDisabled, coordinator]);

  // prepareSubmit を公開（React 19 ref-as-prop）
  useImperativeHandle(ref, () => ({ prepareSubmit: coordinator.prepareSubmit }), [coordinator]);

  // Generate cells for rendering
  const cells = useMemo(() => {
    const output: string[] = [];
    const lines = displayedText.split('\n');

    for (let row = 0; row < GENKOUYOUSHI_GRID.rows; row++) {
      const line = lines[row] ?? '';
      const graphemes = segmentGraphemesForGrid(line);
      for (let col = 0; col < GENKOUYOUSHI_GRID.cols; col++) {
        output.push(graphemes[col] ?? '');
      }
    }

    return output.slice(0, GENKOUYOUSHI_GRID.totalCells);
  }, [displayedText]);

  // 使用不可マス（Issue #294）: UTF-16 units 上限（= 54, サーバ/コントラクト契約）により
  // もう埋められない末尾セル数。絵文字は 1 マスで複数 units を消費するため、54 マスが埋まる前に
  // units 上限へ達する。セル数(C)も units 数(U)も、変換中の view を反映する displayedText から
  // 導出する。U は committed な manualText.length ではなく getManualFromRendered(displayedText)
  // （auto-break を除いた manual = view の投稿テキスト）の length を使う — iOS 変換中は coordinator
  // の pushView が displayedText だけ view に更新し manualText は commit まで据え置くため、
  // manualText.length を使うと reconcile まで赤が出ない（実装ノート「変換中は view の manualText で
  // 計算」）。BMP のみは C == U で常に 0、絵文字を含むと 54 マス前に赤が出る。
  const unavailableCellCount = useMemo(
    () => computeUnavailableCellCount(displayedText, getManualFromRendered(displayedText).length),
    [displayedText],
  );
  const firstUnavailableIndex = GENKOUYOUSHI_GRID.totalCells - unavailableCellCount;

  return (
    <div
      className={cn('genkouyoushi', `genkouyoushi--${size}` as const, className)}
      style={{ ...cssVars, ...style }}
    >
      <div className="genkouyoushi__body">
        <div className="genkouyoushi__grid-container" aria-hidden="true">
          <div className="genkouyoushi__table">
            {Array.from({ length: GENKOUYOUSHI_GRID.rows }).map((_, rowIndex) => (
              <div key={rowIndex} className="genkouyoushi__row">
                {Array.from({ length: GENKOUYOUSHI_GRID.cols }).map((_, colIndex) => {
                  const cellIndex = rowIndex * GENKOUYOUSHI_GRID.cols + colIndex;
                  // 使用不可マス（#294）を先に判定して赤を優先する。キャレットと ::before を共用する
                  // ため相互排他だが、units 上限（remainingUnits <= 0）でキャレット位置が末尾赤マスと
                  // 重なる場合は、受け入れ基準（❤️×27 → 27 マス赤）に合わせ赤を優先し、そのマスには
                  // キャレットを出さない（isCaret に !isUnavailable を付ける）。displayOnly では出さない。
                  const isUnavailable =
                    !displayOnly && unavailableCellCount > 0 && cellIndex >= firstUnavailableIndex;
                  const isCaret =
                    !displayOnly && caretIndex === cellIndex && isFocused && !isUnavailable;
                  return (
                    <span
                      key={colIndex}
                      className={cn(
                        'genkouyoushi__cell',
                        isCaret && 'is-caret',
                        isUnavailable && 'is-unavailable',
                      )}
                    >
                      <span className="genkouyoushi__cell-text">{cells[cellIndex] ?? ''}</span>
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {!displayOnly && (
          /* native maxLength は付けない: UTF-16 単位の native 上限はセル数と一致しない
             （auto-break 改行の水増しで ~49 マスから遮断・結合絵文字は半分で停止）。
             54 セル / 54 units 上限は capManualForIdle（clampManualToGrid — W5/W10/W4/
             Android 同期と reconcile の安全点）が担う */
          <textarea
            ref={textareaRef}
            className="genkouyoushi__textarea"
            onBeforeInput={handleBeforeInput}
            onInput={handleInput}
            onCompositionStart={handleCompositionStart}
            onCompositionUpdate={handleCompositionUpdate}
            onCompositionEnd={handleCompositionEnd}
            onFocus={wrappedHandleFocus}
            onBlur={wrappedHandleBlur}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
            onClick={handleClick}
            onSelect={handleSelect}
            {...forwardTextareaProps}
          />
        )}

        {isValidMetrics(metrics) && (
          <div className="genkouyoushi__footer">
            {getDisplayMetrics(metrics).map((metric, index) => (
              <span key={index} className="genkouyoushi__footer-group">
                {renderMetricIcon(metric.icon)}
                {metric.label && <span>{metric.label}</span>}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

Genkouyoushi.displayName = 'Genkouyoushi';
