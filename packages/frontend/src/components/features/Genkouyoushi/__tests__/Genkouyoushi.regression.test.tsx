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

const simulateNative = (el: HTMLTextAreaElement, value: string, sel: number) => {
  nativeValueSetter.call(el, value);
  selStartSetter.call(el, sel);
  selEndSetter.call(el, sel);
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
  const { handleBeforeInput } = useInputHandling({
    manualText: manual,
    setManualText,
    setDisplayedText: () => {},
    updateCaret: () => {},
    textareaRef,
    wrap: wrapAndMap(manual, 9, 6),
    refs,
    coordinator,
  });
  api.current = { handleBeforeInput, textareaRef };
  return <textarea ref={textareaRef} defaultValue={initial} />;
}

describe('desktop/Android の絵文字編集（UTF-16 写像統一 — 結合セグメント以降の位置ズレ修正）', () => {
  /**
   * jsdom は native beforeinput を React の onBeforeInput に配送しないため、
   * W5（handleBeforeInput）は実フックを組み上げた harness で直接呼んで検証する
   * （iosComposition スイートの W5Harness と同じ流儀。こちらは desktop UA）。
   */

  const fireW5 = (api: W5Api, inputType: string, data: string | null) => {
    act(() => {
      api.handleBeforeInput({
        currentTarget: api.textareaRef.current!,
        nativeEvent: { inputType, data, isComposing: false } as unknown as InputEvent,
        preventDefault: jest.fn(),
        timeStamp: 0,
      } as unknown as React.SyntheticEvent<HTMLTextAreaElement, InputEvent>);
    });
  };

  it("desktop W5: '❤️A' の絵文字直後（selectionStart=2）への insertText が '❤️xA' になる（従来は '❤️Ax'）", () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="❤️A" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '❤️A', 2)); // ❤️(2 units) の直後

    fireW5(api.current!, 'insertText', 'x');

    expect(onChange).toHaveBeenCalledWith('❤️xA');
    expect(el.value).toBe('❤️xA');
    expect(el.selectionStart).toBe(3); // 'x' の直後（UTF-16）
  });

  it("desktop W5: '👍🏽A' の deleteContentForward（selectionStart=0）が 👍🏽 を丸ごと削除する", () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<W5Api | null>;
    render(<DesktopW5Harness api={api} onChange={onChange} initial="👍🏽A" />);
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '👍🏽A', 0));

    fireW5(api.current!, 'deleteContentForward', null);

    expect(onChange).toHaveBeenCalledWith('A');
    expect(el.value).toBe('A');
    expect(el.selectionStart).toBe(0);
  });

  it("desktop W3: 'A❤️' 末尾の Backspace が ❤️ を丸ごと削除する（従来は空振り）", () => {
    mockNavigator(DESKTOP_CHROME_UA, 'MacIntel', 0);
    const onChange = jest.fn();
    const { container } = render(<Host initial="A❤️" onChange={onChange} />);
    const el = getTextarea(container);
    act(() => el.focus());
    act(() => simulateNative(el, 'A❤️', 3));

    act(() => {
      fireEvent.keyDown(el, { key: 'Backspace' });
    });

    expect(onChange).toHaveBeenCalledWith('A');
    expect(el.value).toBe('A');
    expect(el.selectionStart).toBe(1);
  });
});

describe('desktop の 54 セル上限（native maxLength 除去後は JS capManualForIdle が担保）', () => {
  const fireW5Insert = (api: W5Api, data: string) => {
    act(() => {
      api.handleBeforeInput({
        currentTarget: api.textareaRef.current!,
        nativeEvent: { inputType: 'insertText', data, isComposing: false } as unknown as InputEvent,
        preventDefault: jest.fn(),
        timeStamp: 0,
      } as unknown as React.SyntheticEvent<HTMLTextAreaElement, InputEvent>);
    });
  };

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
  const fireInputEvent = (el: HTMLTextAreaElement, inputType: string) => {
    act(() => {
      const ev = new Event('input', { bubbles: true });
      Object.defineProperty(ev, 'inputType', { value: inputType, configurable: true });
      fireEvent(el, ev);
    });
  };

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
