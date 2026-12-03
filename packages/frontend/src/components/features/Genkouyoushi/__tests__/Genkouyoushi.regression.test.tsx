/**
 * 非 iOS の observable behavior 不変を証明する regression テスト。
 *
 * - desktop / Android では coordinator の全ガードが不活性で、legacy 経路
 *   （W4 = compositionend 内の同期 value 書込を含む）が従来どおり動くこと
 * - iOS でも feature flag OFF なら legacy と同一挙動に戻ること（ロールバック証明）
 * - onDraftStateChange は非 iOS では発火しないこと
 */
import React, { useState } from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react';

// flag OFF のロールバック証明のため、ゲート関数だけ差し替え可能な jest.fn でラップする
// （SWC の ESM export は jest.spyOn 不可のためモジュールモックを使う）
jest.mock('../utils/platformDetection', () => {
  const actual = jest.requireActual('../utils/platformDetection');
  return {
    ...actual,
    isIOSCompositionModeEnabled: jest.fn(actual.isIOSCompositionModeEnabled),
  };
});

import { Genkouyoushi } from '../Genkouyoushi';
import { clearPlatformCache, isIOSCompositionModeEnabled } from '../utils/platformDetection';
import { useGenkouyoushiInputRefs } from '../hooks/useGenkouyoushiInputRefs';
import { useCaretHandling } from '../hooks/useCaretHandling';
import { useIOSCompositionCoordinator } from '../hooks/useIOSCompositionCoordinator';
import { useInputHandling } from '../hooks/useInputHandling';
import { wrapAndMap } from '@/lib/genkouyoushiText';

const actualPlatformDetection = jest.requireActual('../utils/platformDetection');
const iosGateMock = isIOSCompositionModeEnabled as jest.Mock;

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const ANDROID_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';

const mockNavigator = (userAgent: string, platform: string, maxTouchPoints = 0) => {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    value: maxTouchPoints,
    configurable: true,
  });
};

const valueDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
const nativeValueSetter = valueDesc.set!;
const selStartSetter = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  'selectionStart',
)!.set!;
const selEndSetter = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  'selectionEnd',
)!.set!;

let valueSpy: jest.SpyInstance;

const simulateNative = (el: HTMLTextAreaElement, value: string, sel: number, selEnd?: number) => {
  nativeValueSetter.call(el, value);
  selStartSetter.call(el, sel);
  selEndSetter.call(el, selEnd ?? sel);
};

function Host({
  initial = '',
  onChange,
  onDraft,
}: {
  initial?: string;
  onChange?: (t: string) => void;
  onDraft?: (b: boolean) => void;
}) {
  const [v, setV] = useState(initial);
  return (
    <Genkouyoushi
      size="medium"
      value={v}
      onChange={(t) => {
        setV(t);
        onChange?.(t);
      }}
      onDraftStateChange={onDraft}
    />
  );
}

const getTextarea = (container: HTMLElement): HTMLTextAreaElement =>
  container.querySelector('.genkouyoushi__textarea') as HTMLTextAreaElement;

const fireComposition = (
  el: HTMLTextAreaElement,
  type: 'compositionstart' | 'compositionupdate' | 'compositionend',
  data: string,
) => {
  act(() => {
    fireEvent(el, new CompositionEvent(type, { bubbles: true, data }));
  });
};

/**
 * native 編集後の input（inputType 付き）。jsdom は native beforeinput を React の
 * onBeforeInput に配送しないので、「native が DOM を書いた → input」だけで経路を踏める
 */
const fireInputEvent = (el: HTMLTextAreaElement, inputType: string) => {
  act(() => {
    const ev = new Event('input', { bubbles: true });
    Object.defineProperty(ev, 'inputType', { value: inputType, configurable: true });
    fireEvent(el, ev);
  });
};

/**
 * legacy の確定フロー: composition → compositionend の**同期ディスパッチ中**に
 * W4（value 書込）と onChange が実行されることを検証する共通ルーチン
 */
const runLegacyCompositionScenario = (onDraft?: jest.Mock) => {
  const onChange = jest.fn();
  const { container } = render(<Host initial="12345678" onChange={onChange} onDraft={onDraft} />);
  const el = getTextarea(container);
  act(() => el.focus());

  fireComposition(el, 'compositionstart', '');
  act(() => simulateNative(el, '12345678あい', 10));
  fireComposition(el, 'compositionupdate', 'あい');
  valueSpy.mockClear();

  // compositionend の同期処理（W4）で正規化書込 + setManualText が走る（現行挙動）
  fireComposition(el, 'compositionend', 'あい');

  expect(valueSpy).toHaveBeenCalled(); // 同期 W4 書込（rAF 静穏を待たない）
  expect(onChange).toHaveBeenCalledWith('12345678あい');
  // jsdom（TextEvent 無し）では React が compositionend から onBeforeInput を合成する。
  // W5 がそれを insertText として再適用すると onChange が 2 回になる（Firefox も同経路）
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(el.value).toBe('12345678あ\nい');
  return { onChange, el };
};

beforeEach(() => {
  clearPlatformCache();
  iosGateMock.mockImplementation(actualPlatformDetection.isIOSCompositionModeEnabled);
  valueSpy = jest.spyOn(HTMLTextAreaElement.prototype, 'value', 'set');
});

afterEach(() => {
  valueSpy.mockRestore();
  clearPlatformCache();
});

describe('非 iOS regression: legacy 経路の observable behavior 不変', () => {
  it('desktop Chrome: compositionend が同期的に W4 書込 + onChange する（refs 移設後も従来どおり）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    runLegacyCompositionScenario();
  });

  it('Android Chrome: legacy compositionend 経路が従来どおり動く', () => {
    mockNavigator(ANDROID_CHROME_UA, 'Linux armv8l', 5);
    runLegacyCompositionScenario();
  });

  it('textarea は native maxlength を持たない（UTF-16 上限はセル数と不一致。上限は JS の capManualForIdle が担保）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const { container } = render(<Host />);
    expect(getTextarea(container).getAttribute('maxlength')).toBeNull();
  });

  it('displayOnly から editable へ切り替えて後からマウントした textarea にも maxlength が付かない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const { container, rerender } = render(<Genkouyoushi size="medium" displayOnly value="あい" />);
    expect(getTextarea(container)).toBeNull(); // displayOnly は textarea 無し
    rerender(<Genkouyoushi size="medium" value="あい" onChange={() => {}} />);
    const el = getTextarea(container);
    expect(el).not.toBeNull();
    expect(el.getAttribute('maxlength')).toBeNull();
  });

  it('onDraftStateChange は非 iOS では一切発火しない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onDraft = jest.fn();
    runLegacyCompositionScenario(onDraft);
    expect(onDraft).not.toHaveBeenCalled();
  });

  it('ロールバック証明: iPhone UA でも flag OFF なら legacy（同期 W4）に完全復帰する', () => {
    mockNavigator(IPHONE_UA, 'iPhone', 5);
    iosGateMock.mockReturnValue(false);
    const { el } = runLegacyCompositionScenario();
    // maxlength 非付与とセル上限（capManualForIdle）はセル結合セグメンテーションと同じく
    // flag 外の全プラットフォーム仕様のため、flag OFF でも属性は付かない
    expect(el.getAttribute('maxlength')).toBeNull();
  });
});

type W5Api = {
  handleBeforeInput: (e: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => void;
  handleInput: (e: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
};

function DesktopW5Harness({
  api,
  onChange,
  initial,
}: {
  api: React.MutableRefObject<W5Api | null>;
  onChange: (t: string) => void;
  initial: string;
}) {
  const [manual, setManual] = React.useState(initial);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const refs = useGenkouyoushiInputRefs();
  const { isFocusedRef, setCaretIndex } = useCaretHandling({
    displayedText: manual,
    textareaRef,
  });
  const setManualText = (t: string) => {
    setManual(t);
    onChange(t);
  };
  const coordinator = useIOSCompositionCoordinator({
    refs,
    textareaRef,
    manualText: manual,
    setManualText,
    setDisplayedText: () => {},
    setCaretIndex,
    isFocusedRef,
  });
  const { handleBeforeInput, handleInput } = useInputHandling({
    manualText: manual,
    setManualText,
    setDisplayedText: () => {},
    updateCaret: () => {},
    textareaRef,
    wrap: wrapAndMap(manual, 9, 6),
    refs,
    coordinator,
  });
  api.current = { handleBeforeInput, handleInput, textareaRef };
  return <textarea ref={textareaRef} defaultValue={initial} />;
}

/**
 * W5（React onBeforeInput）を直接呼ぶ。実ブラウザでは nativeEvent は textInput（TextEvent）
 * で inputType を持たないため、既定は undefined にして data から分類させる。
 * 戻り値は preventDefault のモック（先取りしたかの判定用）。
 */
const fireW5 = (api: W5Api, data: string | null, inputType?: string) => {
  const preventDefault = jest.fn();
  act(() => {
    api.handleBeforeInput({
      currentTarget: api.textareaRef.current!,
      nativeEvent: { inputType, data, isComposing: false } as unknown as InputEvent,
      preventDefault,
      timeStamp: 0,
    } as unknown as React.SyntheticEvent<HTMLTextAreaElement, InputEvent>);
  });
  return preventDefault;
};

/** W10（input）を直接呼ぶ。DOM は simulateNative で native 編集後の状態にしておく */
const fireW10 = (api: W5Api, inputType: string) => {
  act(() => {
    api.handleInput({
      currentTarget: api.textareaRef.current!,
      nativeEvent: { inputType, isComposing: false } as unknown as InputEvent,
      timeStamp: 0,
    } as unknown as React.SyntheticEvent<HTMLTextAreaElement, InputEvent>);
  });
};

describe('desktop/Android の絵文字編集（UTF-16 写像統一 — 結合セグメント以降の位置ズレ修正）', () => {
  /**
   * jsdom は native beforeinput を React の onBeforeInput に配送しないため、
   * W5（handleBeforeInput）は実フックを組み上げた harness で直接呼んで検証する
   * （iosComposition スイートの W5Harness と同じ流儀。こちらは desktop UA）。
   */

  it("desktop W5: '❤️A' の絵文字直後（selectionStart=2）への insertText が '❤️xA' になる（従来は '❤️Ax'）", () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="❤️A" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '❤️A', 2)); // ❤️(2 units) の直後

    fireW5(api.current!, 'x', 'insertText');

    expect(onChange).toHaveBeenCalledWith('❤️xA');
    expect(el.value).toBe('❤️xA');
    expect(el.selectionStart).toBe(3); // 'x' の直後（UTF-16）
  });

  it("desktop: '👍🏽A' 先頭の native Delete（input deleteContentForward）が 👍🏽 ごと state に同期される", () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="👍🏽A" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    // React の onBeforeInput は削除で発火しない。native が書記素単位で削除した後の input で同期
    act(() => simulateNative(el, 'A', 0));
    fireInputEvent(el, 'deleteContentForward');

    expect(onChange).toHaveBeenCalledWith('A');
    expect(el.value).toBe('A');
    expect(el.selectionStart).toBe(0);
  });

  it("desktop: 'A❤️' 末尾の Backspace は keydown で先取りせず、native 削除 → input で同期する", () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="A❤️" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, 'A❤️', 3));

    let notPrevented = false;
    act(() => {
      notPrevented = fireEvent.keyDown(el, { key: 'Backspace' });
    });
    expect(notPrevented).toBe(true); // native に任せる
    expect(onChange).not.toHaveBeenCalled();

    act(() => simulateNative(el, 'A', 1)); // native は ❤️ を書記素単位で丸ごと消す
    fireInputEvent(el, 'deleteContentBackward');

    expect(onChange).toHaveBeenCalledWith('A');
    expect(el.value).toBe('A');
    expect(el.selectionStart).toBe(1);
  });
});

describe('非 composition 編集の DOM 差分同期（W10）— strip ヒューリスティックと残留フラグの不具合', () => {
  it('desktop: 文中への native 挿入（space 等、W5 が先取りしない入力）で manual に改行が混入しない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="あいうえおかきくけこさし" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    // 3 文字目に「ん」が native 挿入され、旧 auto-break が col 10 に残留した DOM
    act(() => simulateNative(el, 'あいんうえおかきくけ\nこさし', 3));
    fireInputEvent(el, 'insertText');

    expect(onChange).toHaveBeenCalledWith('あいんうえおかきくけこさし'); // 旧: '…けこ\nさし' に化けた
    expect(el.value).toBe('あいんうえおかきく\nけこさし');
    expect(el.selectionStart).toBe(3);
  });

  it('desktop: W5 で先取りした直後の native input（space）が state に反映される（旧: 残留フラグが飲んでいた）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="ab" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, 'ab', 2));

    expect(fireW5(api.current!, 'c')).toHaveBeenCalled(); // 先取り（textInput の preventDefault）
    expect(onChange).toHaveBeenCalledWith('abc');

    // space は keypress 合成の onBeforeInput（data 無し）→ native 挿入 → input
    act(() => simulateNative(el, 'abc ', 4));
    fireW10(api.current!, 'insertText');

    expect(onChange).toHaveBeenLastCalledWith('abc ');
  });

  it('desktop: 文中 Backspace の直後に文字を打っても改行が混入しない（旧: processedByKeydownRef 残留）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="abcdefghijkl" />);
    const el = api.current!.textareaRef.current!;

    // native Backspace（'b' を削除）→ input
    act(() => simulateNative(el, 'acdefghi\njkl', 1));
    fireW10(api.current!, 'deleteContentBackward');
    expect(onChange).toHaveBeenLastCalledWith('acdefghijkl');
    expect(el.value).toBe('acdefghij\nkl'); // リフロー

    // 続けて 'x' を W5 で挿入
    fireW5(api.current!, 'x');
    expect(onChange).toHaveBeenLastCalledWith('axcdefghijkl');
    for (const [arg] of onChange.mock.calls) expect(arg).not.toContain('\n');
  });

  it('desktop: 選択範囲のカット（input deleteByCut）が state に反映され、カットした文字が戻らない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="abc" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    act(() => simulateNative(el, 'c', 0)); // 'ab' をカット
    fireInputEvent(el, 'deleteByCut');

    expect(onChange).toHaveBeenCalledWith('c');
    expect(el.value).toBe('c');
  });

  it('Android: W5 は先取りせず（preventDefault なし）、native 挿入後の input で同期する', () => {
    mockNavigator(ANDROID_CHROME_UA, 'Linux armv8l', 5);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="ab" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, 'ab', 2));

    expect(fireW5(api.current!, 'c')).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe('ab'); // DOM も書かない（native に任せる）

    act(() => simulateNative(el, 'abc', 3));
    fireW10(api.current!, 'insertText');
    expect(onChange).toHaveBeenCalledWith('abc');
  });

  it('Android: keydown を伴わない IME 削除（記号入力直後でも）が 1 回で反映される（旧: Android 検証フラグ残留で巻き戻った）', () => {
    mockNavigator(ANDROID_CHROME_UA, 'Linux armv8l', 5);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="ab" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, 'ab', 2));

    fireW5(api.current!, '!'); // 記号: Android では不介入
    act(() => simulateNative(el, 'ab!', 3));
    fireW10(api.current!, 'insertText');
    expect(onChange).toHaveBeenLastCalledWith('ab!');

    act(() => simulateNative(el, 'ab', 2)); // Gboard の deleteSurroundingText（keydown なし）
    fireW10(api.current!, 'deleteContentBackward');
    expect(onChange).toHaveBeenLastCalledWith('ab');
    expect(el.value).toBe('ab');
  });

  it('Android: 行頭 Backspace（native は auto-break だけ消す）が前行末尾のセルを削除する', () => {
    mockNavigator(ANDROID_CHROME_UA, 'Linux armv8l', 5);
    const onChange = jest.fn();
    const { container } = render(<Host initial="123456789A" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());
    expect(el.value).toBe('123456789\nA');

    act(() => simulateNative(el, '123456789A', 9));
    fireInputEvent(el, 'deleteContentBackward');

    expect(onChange).toHaveBeenCalledWith('12345678A'); // 旧: 本文不変と判定され '\n' を書き戻していた
    expect(el.value).toBe('12345678A');
    expect(el.selectionStart).toBe(8);
  });

  it('Android: 文中の IME 確定（W4）で改行が混入せず、caret が確定位置に残る（旧: 末尾へ飛んだ）', () => {
    mockNavigator(ANDROID_CHROME_UA, 'Linux armv8l', 5);
    const onChange = jest.fn();
    const { container } = render(<Host initial="あいうえおかきくけこさし" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'あいんうえおかきくけ\nこさし', 3));
    fireComposition(el, 'compositionupdate', 'ん');
    fireComposition(el, 'compositionend', 'ん');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('あいんうえおかきくけこさし');
    expect(el.value).toBe('あいんうえおかきく\nけこさし');
    expect(el.selectionStart).toBe(3);
  });

  it('input 経路でも手動改行の行数超過は拒否され、DOM が復元される（截断で末尾が消えない）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const six = '1\n2\n3\n4\n5\n6';
    const onChange = jest.fn();
    const { container } = render(<Host initial={six} onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    act(() => simulateNative(el, '1\n2\n3\n4\n5\n\n6', 11)); // '5' の後に Enter
    fireInputEvent(el, 'insertLineBreak');

    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe(six);
    expect(el.selectionStart).toBe(10);
  });

  it('W5: 行数超過の Enter は Android を含む全プラットフォームで preventDefault される', () => {
    mockNavigator(ANDROID_CHROME_UA, 'Linux armv8l', 5);
    const six = '1\n2\n3\n4\n5\n6';
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial={six} />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, six, six.length));

    expect(fireW5(api.current!, '\n')).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('W5: CRLF を含むペースト（Windows）は LF に正規化して挿入する（manual に \\r を残さない）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '', 0));

    fireW5(api.current!, 'ab\r\ncd\ref');

    // textarea.value は CR を LF に正規化するため、manual に '\r' が残ると rendered(manual) と
    // DOM が永久に食い違い、以後の差分同期の baseline が壊れる
    expect(onChange).toHaveBeenCalledWith('ab\ncd\nef');
    expect(el.value).toBe('ab\ncd\nef');
  });

  it('W5: 複数行ペースト（textInput data に改行を含む）は本文どおり挿入される（旧: 改行 1 個に化けた）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '', 0));

    fireW5(api.current!, 'ab\ncd');

    expect(onChange).toHaveBeenCalledWith('ab\ncd');
    expect(el.value).toBe('ab\ncd');
  });

  it('自動改行だけを選択して Backspace しても隣接セルは消えない（編集前 selection を keydown で記録）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="123456789A" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    act(() => simulateNative(el, '123456789\nA', 9, 10)); // Shift+→ で auto '\n' だけを選択
    act(() => {
      fireEvent.keyDown(el, { key: 'Backspace' });
    });
    act(() => simulateNative(el, '123456789A', 9)); // native は選択範囲（'\n' のみ）を削除
    fireInputEvent(el, 'deleteContentBackward');

    expect(onChange).not.toHaveBeenCalled(); // 旧: 行頭 Backspace と区別できず '9' を消していた
    expect(el.value).toBe('123456789\nA');
  });

  it('コピーは auto-break を除いた本文を clipboard に書く（貼り付けで改行に化けない）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const { container } = render(<Host initial="123456789AB" />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, '123456789\nAB', 5, 12)); // '6789\nAB' を選択

    const setData = jest.fn();
    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.copy(el, { clipboardData: { setData } });
    });

    expect(notPrevented).toBe(false); // native のコピー（rendered をそのまま）を止める
    expect(setData).toHaveBeenCalledWith('text/plain', '6789AB');
  });

  it('カットは本文を clipboard に書き、選択範囲を削除して state を同期する', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="123456789AB" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, '123456789\nAB', 8, 11)); // '9\nA' を選択

    const setData = jest.fn();
    act(() => {
      fireEvent.cut(el, { clipboardData: { setData } });
    });

    expect(setData).toHaveBeenCalledWith('text/plain', '9A');
    expect(onChange).toHaveBeenCalledWith('12345678B');
    expect(el.value).toBe('12345678B');
    expect(el.selectionStart).toBe(8);
  });

  it('consumer の onCut が preventDefault したらカットを行わない（native 転送時と同じく取り消せる）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const onCut = jest.fn((e: React.ClipboardEvent<HTMLTextAreaElement>) => e.preventDefault());
    const { container } = render(
      <Genkouyoushi
        size="medium"
        value="123456789AB"
        onChange={onChange}
        textareaProps={{ onCut }}
      />,
    );
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, '123456789\nAB', 8, 11));

    const setData = jest.fn();
    act(() => {
      fireEvent.cut(el, { clipboardData: { setData } });
    });

    expect(onCut).toHaveBeenCalledTimes(1);
    expect(setData).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe('123456789\nAB'); // 選択範囲は消えていない
  });

  it('consumer の onCopy が preventDefault したら payload を上書きしない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onCopy = jest.fn((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      e.preventDefault();
      e.clipboardData.setData('text/plain', 'custom');
    });
    const { container } = render(
      <Genkouyoushi
        size="medium"
        value="123456789AB"
        onChange={() => {}}
        textareaProps={{ onCopy }}
      />,
    );
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, '123456789\nAB', 5, 12));

    const setData = jest.fn();
    act(() => {
      fireEvent.copy(el, { clipboardData: { setData } });
    });

    expect(setData).toHaveBeenCalledTimes(1);
    expect(setData).toHaveBeenCalledWith('text/plain', 'custom');
  });

  it('選択が無いコピーは native に任せる（preventDefault しない）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const { container } = render(<Host initial="abc" />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, 'abc', 1));

    const setData = jest.fn();
    let notPrevented = false;
    act(() => {
      notPrevented = fireEvent.copy(el, { clipboardData: { setData } });
    });

    expect(notPrevented).toBe(true);
    expect(setData).not.toHaveBeenCalled();
  });

  it('prefilled value はマウント時に textarea へシードされ、外部からの value 変更にも追従する（W1）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const { container, rerender } = render(
      <Genkouyoushi size="medium" value="あい" onChange={() => {}} />,
    );
    const el = getTextarea(container);
    expect(el.value).toBe('あい'); // 旧: グリッドにだけ見えて textarea は空のまま

    rerender(<Genkouyoushi size="medium" value="" onChange={() => {}} />);
    expect(el.value).toBe('');

    rerender(<Genkouyoushi size="medium" value="123456789AB" onChange={() => {}} />);
    expect(el.value).toBe('123456789\nAB');
  });
});

describe('desktop の 54 セル上限（native maxLength 除去後は JS capManualForIdle が担保）', () => {
  const fireW5Insert = (api: W5Api, data: string) => fireW5(api, data, 'insertText');

  it('54 セル満杯での insertText は截断され本文が伸びない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const full = '123456789'.repeat(6); // 54 セル
    const rendered = wrapAndMap(full, 9, 6).renderedText;
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial={full} />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, rendered, rendered.length));

    fireW5Insert(api.current!, 'x');

    expect(el.value).toBe(rendered); // 伸びない
    expect(onChange).not.toHaveBeenCalledWith(expect.stringContaining('x'));
  });

  it('BMP 53 セルからの insertText は 54 セル目まで入力できる（旧 native maxLength は auto-break 込み 54 units で ~49 セルから遮断していた）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const almostFull = '123456789'.repeat(5) + '12345678'; // 53 セル
    const rendered = wrapAndMap(almostFull, 9, 6).renderedText; // 58 units（>54 = 旧遮断域）
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial={almostFull} />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, rendered, rendered.length));

    fireW5Insert(api.current!, 'x');

    expect(onChange).toHaveBeenCalledWith(almostFull + 'x'); // 54 セル到達
  });

  it('❤️×27（54 UTF-16 units）への追加入力は units 上限で截断される（サーバー /api の text.length<=54 と整合）', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const hearts = '❤️'.repeat(27); // 27 セル / 54 units
    const rendered = wrapAndMap(hearts, 9, 6).renderedText;
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial={hearts} />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, rendered, rendered.length));

    fireW5Insert(api.current!, 'x');

    // セル数(28)は上限内だが 55 units > 54 → clamp（受理するとサーバーが mint 時に 400）
    expect(el.value).toBe(rendered);
    expect(onChange).not.toHaveBeenCalledWith(hearts + 'x');
  });

  it('desktop IME の一括確定（W4 compositionend）にも 54 セル上限が適用される', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    const long = 'あ'.repeat(60); // 54 セル超の一括確定（native maxLength は除去済み）
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, long, long.length));
    fireComposition(el, 'compositionupdate', long);
    fireComposition(el, 'compositionend', long);

    const capped = 'あ'.repeat(54);
    expect(onChange).toHaveBeenCalledWith(capped);
    expect(onChange).not.toHaveBeenCalledWith(long);
    expect(el.value).toBe(wrapAndMap(capped, 9, 6).renderedText);
  });
});

describe('上限超過 paste の DOM 正規化（state 不変でも DOM を clamp 後 rendered へ復元）', () => {
  it('BMP 54 セル満杯の末尾へ insertFromPaste → textarea が超過のまま残らない', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const full = '123456789'.repeat(6); // 54 セル
    const rendered = wrapAndMap(full, 9, 6).renderedText;
    const onChange = jest.fn();
    const { container } = render(<Host initial={full} onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    // preventDefault が効かず native が DOM に書いた paste（W10 generic 経路）
    act(() => simulateNative(el, rendered + 'xyz', (rendered + 'xyz').length));
    fireInputEvent(el, 'insertFromPaste');

    // 截断後 manual は不変（=== state）だが、DOM は clamp 後 rendered へ復元される
    expect(el.value).toBe(rendered);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('❤️×27（54 units）満杯の末尾へ絵文字 paste → 同様に DOM が復元される', () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const hearts = '❤️'.repeat(27); // 27 セル / 54 units（units 上限で満杯）
    const rendered = wrapAndMap(hearts, 9, 6).renderedText;
    const onChange = jest.fn();
    const { container } = render(<Host initial={hearts} onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());

    act(() => simulateNative(el, rendered + '❤️', (rendered + '❤️').length));
    fireInputEvent(el, 'insertFromPaste');

    expect(el.value).toBe(rendered);
    expect(onChange).not.toHaveBeenCalled();
  });
});

/**
 * 使用不可マスの赤斜線表示（Issue #294）。
 *
 * UTF-16 units 上限（54 = サーバ/コントラクト契約）で埋められない末尾セルに `is-unavailable`
 * を付与する。全プラットフォーム対象（GENKOUYOUSHI_IOS フラグ非依存）。displayOnly では出さない。
 * 計算そのものは genkouyoushiText.test.ts の純関数テストで網羅。ここでは DOM への反映と
 * キャレット(::before 共用)との相互排他を検証する。
 */
describe('使用不可マスの赤斜線表示（#294）', () => {
  const HEART = '❤️'; // VS16, 2 units / 1 セル
  const allCells = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('.genkouyoushi__cell')) as HTMLElement[];
  const unavailableIndices = (c: HTMLElement) =>
    allCells(c)
      .map((el, i) => (el.classList.contains('is-unavailable') ? i : -1))
      .filter((i) => i >= 0);
  const range = (start: number, len: number) => Array.from({ length: len }, (_, i) => start + i);

  beforeEach(() => mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0));

  it('❤️×27（54 units 満杯）→ 末尾 27 マスが is-unavailable（focus 不要・受け入れ基準①）', () => {
    const { container } = render(
      <Genkouyoushi size="medium" value={HEART.repeat(27)} onChange={() => {}} />,
    );
    expect(unavailableIndices(container)).toEqual(range(27, 27));
  });

  it('BMP のみ（かな・漢字・ASCII）では赤斜線が一切出ない（受け入れ基準②）', () => {
    for (const v of ['a'.repeat(54), 'a'.repeat(10), '123456789'.repeat(6), 'あ'.repeat(30)]) {
      const { container, unmount } = render(
        <Genkouyoushi size="medium" value={v} onChange={() => {}} />,
      );
      expect(unavailableIndices(container)).toEqual([]);
      unmount();
    }
  });

  it('かな×10 + ❤️×10（C=20, U=30）→ 末尾 10 マス（44..53）が赤', () => {
    const { container } = render(
      <Genkouyoushi size="medium" value={'あ'.repeat(10) + HEART.repeat(10)} onChange={() => {}} />,
    );
    expect(unavailableIndices(container)).toEqual(range(44, 10));
  });

  it('displayOnly では赤斜線を出さない（textarea も無い）', () => {
    const { container } = render(
      <Genkouyoushi size="medium" displayOnly value={HEART.repeat(27)} />,
    );
    expect(getTextarea(container)).toBeNull();
    expect(unavailableIndices(container)).toEqual([]);
  });

  it('R=0 でキャレットが末尾赤マスと重なる時は赤を優先し 27 マス全てを赤にする（focus 状態・受け入れ基準①）', async () => {
    const hearts = HEART.repeat(27);
    const rendered = wrapAndMap(hearts, 9, 6).renderedText;
    const { container } = render(<Genkouyoushi size="medium" value={hearts} onChange={() => {}} />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, rendered, rendered.length)); // カーソル末尾 → caretIndex=27（赤領域内）
    act(() => {
      fireEvent.keyUp(el);
    });
    // debounce(16ms) 由来のキャレット計算を確定させてから検証（赤優先が壊れると cell 27 が
    // is-caret になり 26 マスへ減るため、この待機がリグレッションを捕捉する）。
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    // 赤優先: cell 27 は is-unavailable のまま・キャレットはどのマスにも出ない。27 マス全て赤。
    expect(allCells(container)[27].classList.contains('is-unavailable')).toBe(true);
    expect(allCells(container).some((c) => c.classList.contains('is-caret'))).toBe(false);
    expect(unavailableIndices(container)).toEqual(range(27, 27));
  });

  it('カーソルが末尾以外にある時は赤集合は不変（キャレットは末尾外なので何もマスクしない）', async () => {
    const hearts = HEART.repeat(27);
    const rendered = wrapAndMap(hearts, 9, 6).renderedText;
    const { container } = render(<Genkouyoushi size="medium" value={hearts} onChange={() => {}} />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, rendered, 4)); // 2 hearts = cell 2
    act(() => {
      fireEvent.keyUp(el);
    });
    await waitFor(() => {
      expect(allCells(container)[2].classList.contains('is-caret')).toBe(true);
    });
    // 赤は末尾 27..53（27 マス）で不変。
    expect(unavailableIndices(container)).toEqual(range(27, 27));
  });
});
