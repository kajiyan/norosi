/**
 * iOS composition-safe mode（Route B）のコンポーネントテスト。
 *
 * 検証の核: composition 開始〜静穏 reconcile 完了まで、コンポーネントが
 * textarea.value / setSelectionRange を一切書かないこと（書込スパイで断定）。
 * IME による DOM 変更は、スパイ導入前に捕獲した native setter で模擬するため、
 * スパイに観測された呼び出し＝コンポーネント自身の書込、と断定できる。
 *
 * イベント順序は実機 iOS 26 の採取ログ（計画ファイル Phase 0 判定結果）に基づく:
 *   compositionupdate → input insertCompositionText(ic:1)
 *   → [候補タップ: compositionupdate → insertCompositionText]
 *   → input deleteCompositionText(ic:1) → beforeinput(insertFromComposition)
 *   → input insertFromComposition(ic:1) → compositionend(data)
 */
import React, { useRef, useState } from 'react';
import { render, fireEvent, act } from '@testing-library/react';
import { Genkouyoushi } from '../Genkouyoushi';
import type { GenkouyoushiHandle } from '../types';
import { clearPlatformCache } from '../utils/platformDetection';
import { wrapAndMap } from '@/lib/genkouyoushiText';
import { useGenkouyoushiInputRefs } from '../hooks/useGenkouyoushiInputRefs';
import { useIOSCompositionCoordinator } from '../hooks/useIOSCompositionCoordinator';
import { useInputHandling } from '../hooks/useInputHandling';
import { useCaretHandling } from '../hooks/useCaretHandling';

// ---- navigator mock ---------------------------------------------------------

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

const mockNavigator = (userAgent: string, platform: string, maxTouchPoints = 0) => {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true });
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    value: maxTouchPoints,
    configurable: true,
  });
};

const setupIOS = () => {
  clearPlatformCache();
  mockNavigator(IPHONE_UA, 'iPhone');
};

// ---- rAF 手動キュー（polling と quiescence の両方を決定的に駆動する）--------

let rafQueue: Map<number, FrameRequestCallback>;
let rafSeq = 0;
const origRaf = window.requestAnimationFrame;
const origCaf = window.cancelAnimationFrame;

const installRaf = () => {
  rafQueue = new Map();
  rafSeq = 0;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.set(++rafSeq, cb);
    return rafSeq;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) => {
    rafQueue.delete(id);
  }) as typeof window.cancelAnimationFrame;
};

const flushFrame = () => {
  act(() => {
    const cbs = [...rafQueue.values()];
    rafQueue.clear();
    cbs.forEach((cb) => cb(0));
  });
};

/** settleFrames=2 ぶんの静穏を経過させる（reconcile 発火点） */
const settle = () => {
  flushFrame();
  flushFrame();
};

// ---- 書込スパイと native IME 模擬 ------------------------------------------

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
let selSpy: jest.SpyInstance;

/** IME/native 編集の模擬: スパイを経由しない captured setter で value/selection を変更 */
const simulateNative = (
  el: HTMLTextAreaElement,
  value: string,
  selStart: number,
  selEnd?: number,
) => {
  nativeValueSetter.call(el, value);
  selStartSetter.call(el, selStart);
  selEndSetter.call(el, selEnd ?? selStart);
};

// ---- イベントヘルパ ---------------------------------------------------------

const fireComposition = (
  el: HTMLTextAreaElement,
  type: 'compositionstart' | 'compositionupdate' | 'compositionend',
  data: string,
) => {
  act(() => {
    fireEvent(el, new CompositionEvent(type, { bubbles: true, data }));
  });
};

const makeInputLikeEvent = (
  type: 'input' | 'beforeinput',
  {
    inputType,
    data = null,
    isComposing = false,
  }: { inputType: string; data?: string | null; isComposing?: boolean },
): Event => {
  let ev: Event;
  try {
    ev = new InputEvent(type, {
      bubbles: true,
      cancelable: type === 'beforeinput',
      inputType,
      data: data ?? undefined,
    });
  } catch {
    ev = new Event(type, { bubbles: true, cancelable: type === 'beforeinput' });
  }
  const anyEv = ev as InputEvent & {
    inputType?: string;
    isComposing?: boolean;
    data?: string | null;
  };
  if (anyEv.inputType !== inputType) {
    Object.defineProperty(ev, 'inputType', { value: inputType, configurable: true });
  }
  if (anyEv.isComposing !== isComposing) {
    Object.defineProperty(ev, 'isComposing', { value: isComposing, configurable: true });
  }
  if (data !== null && anyEv.data !== data) {
    Object.defineProperty(ev, 'data', { value: data, configurable: true });
  }
  return ev;
};

const fireInput = (
  el: HTMLTextAreaElement,
  opts: { inputType: string; data?: string | null; isComposing?: boolean },
) => {
  act(() => {
    fireEvent(el, makeInputLikeEvent('input', opts));
  });
};

const fireBeforeInput = (
  el: HTMLTextAreaElement,
  opts: { inputType: string; data?: string | null; isComposing?: boolean },
) => {
  act(() => {
    fireEvent(el, makeInputLikeEvent('beforeinput', opts));
  });
};

// ---- Host（controlled 親）---------------------------------------------------

interface HostProps {
  initial?: string;
  onChange?: (t: string) => void;
  onDraft?: (b: boolean) => void;
  handleRef?: React.Ref<GenkouyoushiHandle>;
  disabled?: boolean;
  textareaProps?: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
}

function Host({ initial = '', onChange, onDraft, handleRef, disabled, textareaProps }: HostProps) {
  const [v, setV] = useState(initial);
  return (
    <Genkouyoushi
      size="medium"
      value={v}
      onChange={(t) => {
        setV(t);
        onChange?.(t);
      }}
      ref={handleRef}
      onDraftStateChange={onDraft}
      textareaProps={{ ...textareaProps, disabled }}
    />
  );
}

const getTextarea = (container: HTMLElement): HTMLTextAreaElement =>
  container.querySelector('.genkouyoushi__textarea') as HTMLTextAreaElement;

const caretCell = (container: HTMLElement): number => {
  const cells = [...container.querySelectorAll('.genkouyoushi__cell')];
  return cells.findIndex((c) => c.classList.contains('is-caret'));
};

const focusTextarea = (el: HTMLTextAreaElement) => {
  act(() => {
    el.focus();
  });
};

/** 実機順序どおりの確定バースト（delete → beforeinput → insertFrom → compositionend） */
const commitBurst = (
  el: HTMLTextAreaElement,
  {
    preCommitValue,
    preCommitSel,
    committedValue,
    committedSel,
    data,
  }: {
    preCommitValue: string;
    preCommitSel: number;
    committedValue: string;
    committedSel: number;
    data: string;
  },
) => {
  act(() => {
    simulateNative(el, preCommitValue, preCommitSel);
  });
  fireInput(el, { inputType: 'deleteCompositionText', isComposing: true });
  fireBeforeInput(el, { inputType: 'insertFromComposition', data, isComposing: true });
  act(() => {
    simulateNative(el, committedValue, committedSel);
  });
  fireInput(el, { inputType: 'insertFromComposition', data, isComposing: true });
  fireComposition(el, 'compositionend', data);
};

// ---- setup / teardown -------------------------------------------------------

beforeEach(() => {
  setupIOS();
  installRaf();
  valueSpy = jest.spyOn(HTMLTextAreaElement.prototype, 'value', 'set');
  selSpy = jest.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');
});

afterEach(() => {
  valueSpy.mockRestore();
  selSpy.mockRestore();
  window.requestAnimationFrame = origRaf;
  window.cancelAnimationFrame = origCaf;
  clearPlatformCache();
  jest.useRealTimers();
});

const resetSpies = () => {
  valueSpy.mockClear();
  selSpy.mockClear();
};

// ---- tests ------------------------------------------------------------------

describe('iOS composition-safe mode: 実機順序 fixture', () => {
  it('composing〜reconcile まで書込ゼロで、確定本文が onChange される（わたし→私 候補タップ確定）', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わたし', 3));
    fireComposition(el, 'compositionupdate', 'わたし');
    fireInput(el, { inputType: 'insertCompositionText', data: 'わたし', isComposing: true });

    // 候補タップ: marked text が「私」に置換される
    fireComposition(el, 'compositionupdate', '私');
    act(() => simulateNative(el, '私', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: '私', isComposing: true });

    commitBurst(el, {
      preCommitValue: '',
      preCommitSel: 0,
      committedValue: '私',
      committedSel: 1,
      data: '私',
    });

    // composition 開始〜compositionend 直後まで: コンポーネントの DOM 書込はゼロ
    expect(valueSpy).not.toHaveBeenCalled();
    expect(selSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled(); // reconcile 前に state を確定しない

    settle();

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('私');
    // DOM は既に canonical（'私' === rendered）なので正規化書込も selection 書込も不要
    expect(valueSpy).not.toHaveBeenCalled();
    expect(selSpy).not.toHaveBeenCalled();
    expect(el.value).toBe('私');
  });

  it('確定が 9 列境界を跨ぐ場合のみ、reconcile で value+selection を各 1 回だけ書く', () => {
    const onChange = jest.fn();
    const { container } = render(<Host initial="12345678" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '12345678あい', 10));
    fireComposition(el, 'compositionupdate', 'あい');
    fireInput(el, { inputType: 'insertCompositionText', data: 'あい', isComposing: true });
    commitBurst(el, {
      preCommitValue: '12345678',
      preCommitSel: 8,
      committedValue: '12345678あい',
      committedSel: 10,
      data: 'あい',
    });

    expect(valueSpy).not.toHaveBeenCalled();

    settle();

    expect(onChange).toHaveBeenCalledWith('12345678あい');
    // 正規化 '12345678あ\nい' への書込 1 回 + selection 1 回のみ
    expect(valueSpy).toHaveBeenCalledTimes(1);
    expect(selSpy).toHaveBeenCalledTimes(1);
    expect(el.value).toBe('12345678あ\nい');
    // caret は 'い' の後 = セル 10（2 行目 2 セル目）
    expect(caretCell(container)).toBe(10);
  });

  it('VS16 絵文字（🖼️）が 1 セルに収まり、後ろに空白セルが出ない（65.png 回帰）', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    // 'あ🖼️い' を一括で確定（🖼️ = U+1F5BC + VS16 = 3 UTF-16 units）
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'あ🖼️い', 5));
    fireInput(el, { inputType: 'insertCompositionText', data: 'あ🖼️い', isComposing: true });
    fireComposition(el, 'compositionend', 'あ🖼️い');
    settle();

    expect(onChange).toHaveBeenCalledWith('あ🖼️い');
    const cellTexts = [...container.querySelectorAll('.genkouyoushi__cell-text')].map(
      (c) => c.textContent,
    );
    expect(cellTexts[0]).toBe('あ');
    expect(cellTexts[1]).toBe('🖼️'); // VS16 ごと 1 セル
    expect(cellTexts[2]).toBe('い'); // 空白セルを挟まない
    expect(caretCell(container)).toBe(3);
  });

  it('複数行にまたがる変換中、keyup 由来の caret 更新が行数ぶんズレない（64.png 回帰）', async () => {
    const { container } = render(<Host />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    // 12 文字の marked text（DOM は改行なし）→ 表示は 2 行（auto-break 1 個）
    const marked = 'あ'.repeat(12);
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, marked, 12));
    fireComposition(el, 'compositionupdate', marked);
    fireInput(el, { inputType: 'insertCompositionText', data: marked, isComposing: true });
    expect(caretCell(container)).toBe(12); // 2 行目 4 セル目（正）

    // かな 1 打ごとに発火する keyup → 16ms デバウンスの legacy updateCaret が
    // 「改行なし空間の selection」を改行込み displayedText に当てて 1 行ぶん手前へ
    // ずらしていた（修正後は view 基準で不変のはず）
    act(() => {
      fireEvent.keyUp(el, { key: 'あ' });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30)); // debounce(16ms) を跨ぐ
    });

    expect(caretCell(container)).toBe(12); // ズレない（修正前は 11 = 1 行ぶん手前）
    expect(valueSpy).not.toHaveBeenCalled();
  });

  it('変換中の caret は viewRef（現在 DOM 由来）基準で正セルに描画される', () => {
    const { container } = render(<Host />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わたし', 3));
    fireComposition(el, 'compositionupdate', 'わたし');
    fireInput(el, { inputType: 'insertCompositionText', data: 'わたし', isComposing: true });

    expect(caretCell(container)).toBe(3); // 'わたし|' の直後セル
    expect(valueSpy).not.toHaveBeenCalled();
  });

  it('使用不可マス（#294）は変換中も committed ではなく view の UTF-16 長で計算する', () => {
    // 空欄から変換で ❤️×27（54 units / 27 セル）相当の view になった場合、pushView は
    // displayedText だけ view に更新し committed manualText（= value）は "" のまま据え置く。
    // U を committed の length（=0）で計算すると reconcile まで赤が出ない。view 由来の
    // getManualFromRendered(displayedText).length（=54）で計算し、変換中でも 27 マス赤にする。
    const onChange = jest.fn();
    const { container } = render(<Host initial="" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);

    const hearts = '❤️'.repeat(27);
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, hearts, hearts.length));
    fireInput(el, { inputType: 'insertCompositionText', data: hearts, isComposing: true });

    // committed 本文は未確定（onChange 未発火）だが、view（displayedText）は 27 hearts。
    expect(onChange).not.toHaveBeenCalled();
    const unavailable = [...container.querySelectorAll('.genkouyoushi__cell')]
      .map((c, i) => (c.classList.contains('is-unavailable') ? i : -1))
      .filter((i) => i >= 0);
    expect(unavailable).toEqual(Array.from({ length: 27 }, (_, i) => 27 + i));
  });
});

describe('iOS composition-safe mode: 順序揺れ・部分確定・startless', () => {
  it('compositionend 後の insertCompositionText は reconcile を止め、新しい終了標識でのみ確定する', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'か', 1));
    fireComposition(el, 'compositionupdate', 'か');
    fireInput(el, { inputType: 'insertCompositionText', data: 'か', isComposing: true });
    fireComposition(el, 'compositionend', 'か'); // settling へ

    // 進行中の証拠が届く（継続 composition）→ token 失効・composing へ復帰
    act(() => simulateNative(el, 'かん', 2));
    fireInput(el, { inputType: 'insertCompositionText', data: 'かん', isComposing: true });

    settle();
    settle();
    expect(valueSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled(); // 静穏だけでは書かない・確定しない

    fireComposition(el, 'compositionend', 'かん'); // 新しい終了標識
    settle();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('かん');
  });

  it('deleteCompositionText は保留 reconcile を cancel し、静穏超過でも中間 DOM を書き戻さない', () => {
    const onChange = jest.fn();
    const { container } = render(<Host initial="12345678" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '12345678あい', 10));
    fireInput(el, { inputType: 'insertCompositionText', data: 'あい', isComposing: true });
    fireComposition(el, 'compositionend', 'あい'); // settling + rAF 予約（正規化書込が要る状態）

    // delete が先に届き、insertFrom が遅延するケース
    act(() => simulateNative(el, '12345678', 8));
    fireInput(el, { inputType: 'deleteCompositionText', isComposing: true });

    settle();
    settle();
    // cancel されているので中間 DOM（'12345678'）への正規化書込は発生しない
    expect(valueSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    // 遅延していた insertFromComposition が到着 → ここで初めて schedule → reconcile
    act(() => simulateNative(el, '12345678愛', 9));
    fireInput(el, { inputType: 'insertFromComposition', data: '愛', isComposing: true });
    settle();

    expect(onChange).toHaveBeenCalledWith('12345678愛');
    expect(el.value).toBe('12345678愛'); // 9 cps 丁度 → 正規化不要
  });

  it('idle の deleteCompositionText は startless composing に入り、W1/W2 相当の書込が発生しない', () => {
    const onChange = jest.fn();
    const { container, rerender } = render(<Host initial="あい" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    // compositionstart なしで marked-text 削除だけが届く（lifecycle 欠落経路）
    act(() => simulateNative(el, 'あ', 1));
    fireInput(el, { inputType: 'deleteCompositionText', isComposing: true });

    // 再レンダーを起こしても layout effect（W1/W2）は書かない
    rerender(<Host initial="あい" onChange={onChange} />);
    settle();
    settle();
    expect(valueSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    // 終了標識（compositionend）で通常フローへ復帰
    fireComposition(el, 'compositionend', '');
    settle();
    expect(onChange).toHaveBeenCalledWith('あ');
    expect(el.value).toBe('あ');
  });

  it('確定後に通常削除を挟むと token が失効し、startless insertFromComposition を straggler と誤認しない', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    // セッション確定（token 発行）
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '私です', 3));
    fireInput(el, { inputType: 'insertCompositionText', data: '私です', isComposing: true });
    fireComposition(el, 'compositionend', '私です');
    settle();
    expect(onChange).toHaveBeenLastCalledWith('私です');

    // 通常削除（native 委譲経路）→ token はここで失効しなければならない
    act(() => simulateNative(el, '私で', 2));
    fireInput(el, { inputType: 'deleteContentBackward' });
    settle();
    expect(onChange).toHaveBeenLastCalledWith('私で');
    onChange.mockClear();
    resetSpies();

    // lifecycle 欠落の insertFromComposition（進行中の新 composition の可能性）
    act(() => simulateNative(el, '私では', 3));
    fireInput(el, { inputType: 'insertFromComposition', data: 'は', isComposing: true });
    settle();
    settle();
    // straggler 扱いにしない: 静穏だけでは書込も確定もしない（IME 中書込の再発防止）
    expect(valueSpy).not.toHaveBeenCalled();
    expect(selSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    // 終了標識で初めて確定する
    fireComposition(el, 'compositionend', '');
    settle();
    expect(onChange).toHaveBeenCalledWith('私では');
  });

  it('autocorrect（insertReplacementText）後も token が失効し、続く insertFromComposition は startless になる', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'teh', 3));
    fireInput(el, { inputType: 'insertCompositionText', data: 'teh', isComposing: true });
    fireComposition(el, 'compositionend', 'teh');
    settle();
    expect(onChange).toHaveBeenLastCalledWith('teh');

    // composition 外の autocorrect（native 編集を通す）
    act(() => simulateNative(el, 'the', 3));
    fireInput(el, { inputType: 'insertReplacementText', data: 'the' });
    settle();
    expect(onChange).toHaveBeenLastCalledWith('the');
    onChange.mockClear();
    resetSpies();

    act(() => simulateNative(el, 'them', 4));
    fireInput(el, { inputType: 'insertFromComposition', data: 'm', isComposing: true });
    settle();
    settle();
    expect(valueSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    fireComposition(el, 'compositionend', '');
    settle();
    expect(onChange).toHaveBeenCalledWith('them');
  });

  it('token が有効な idle でのみ、遅延 insertFromComposition を straggler として確定する', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    // セッション 1: '私' を確定して reconcile 完了（token 有効のまま idle）
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '私', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: '私', isComposing: true });
    fireComposition(el, 'compositionend', '私');
    settle();
    expect(onChange).toHaveBeenLastCalledWith('私');

    // reconcile 後に確定チャンクが遅延到着（同一 focusEpoch・token 有効）
    act(() => simulateNative(el, '私で', 2));
    fireInput(el, { inputType: 'insertFromComposition', data: 'で', isComposing: false });
    settle();
    expect(onChange).toHaveBeenLastCalledWith('私で');
  });

  it('blur→即再 focus 後の start なし insertFromComposition は straggler にしない（focusEpoch 失効）', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '私', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: '私', isComposing: true });
    fireComposition(el, 'compositionend', '私');
    settle();
    expect(onChange).toHaveBeenLastCalledWith('私');
    onChange.mockClear();
    resetSpies();

    // blur → 即再 focus（token は focusEpoch++ で失効する）
    act(() => el.blur());
    focusTextarea(el);

    act(() => simulateNative(el, '私で', 2));
    fireInput(el, { inputType: 'insertFromComposition', data: 'で', isComposing: true });
    settle();
    settle();
    // startless composing 扱い → 静穏だけでは書かない・確定しない
    expect(valueSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    fireComposition(el, 'compositionend', '');
    settle();
    expect(onChange).toHaveBeenCalledWith('私で');
  });

  it('settling 中の compositionstart（連続変換）は前セッションをメモリ確定して継続する', () => {
    const onChange = jest.fn();
    const { container } = render(<Host initial="12345678" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    // セッション A: 文字数が変わる変換（'あい' 確定・auto-break 前）— reconcile 前に B が始まる
    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '12345678あい', 10));
    fireInput(el, { inputType: 'insertCompositionText', data: 'あい', isComposing: true });
    fireComposition(el, 'compositionend', 'あい'); // settling（正規化書込が要る状態）

    // rAF が走る前にセッション B 開始（開始時 commit & rebase — DOM 書込なし）
    fireComposition(el, 'compositionstart', '');
    expect(valueSpy).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith('12345678あい'); // メモリ確定は行われる

    act(() => simulateNative(el, '12345678あいう', 11));
    fireComposition(el, 'compositionupdate', 'う');
    fireInput(el, { inputType: 'insertCompositionText', data: 'う', isComposing: true });
    fireComposition(el, 'compositionend', 'う');
    settle();

    expect(onChange).toHaveBeenLastCalledWith('12345678あいう');
    // chain 終端の reconcile で一度だけ正規化（11 cps → '12345678あ\nいう'）
    expect(el.value).toBe('12345678あ\nいう');
    expect(valueSpy).toHaveBeenCalledTimes(1);
  });

  it('idle の Backspace は native に委譲され、絵文字を 1 打で削除できる（W3/W5 の混用計算を回避）', () => {
    const onChange = jest.fn();
    const { container } = render(<Host initial="あ😀" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    act(() => simulateNative(el, 'あ😀', 3)); // 'あ'(1) + '😀'(2) = 3 units、caret 末尾
    resetSpies();

    // keydown: preventDefault されず（=native の削除が生きる）、W3 の書込も走らない
    let keydownNotPrevented = false;
    act(() => {
      keydownNotPrevented = fireEvent(
        el,
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Backspace' }),
      );
    });
    expect(keydownNotPrevented).toBe(true);
    expect(valueSpy).not.toHaveBeenCalled();

    // beforeinput: 消費されるが preventDefault はしない → native が書記素単位で削除する
    let beforeInputNotPrevented = false;
    act(() => {
      beforeInputNotPrevented = fireEvent(
        el,
        makeInputLikeEvent('beforeinput', { inputType: 'deleteContentBackward' }),
      );
    });
    expect(beforeInputNotPrevented).toBe(true);
    expect(valueSpy).not.toHaveBeenCalled();

    // native の削除（絵文字まるごと）→ input → 静穏 reconcile で状態同期
    act(() => simulateNative(el, 'あ', 1));
    fireInput(el, { inputType: 'deleteContentBackward' });
    settle();

    expect(onChange).toHaveBeenCalledWith('あ');
    expect(el.value).toBe('あ'); // canonical → 正規化書込も不要
    expect(valueSpy).not.toHaveBeenCalled();
    expect(selSpy).not.toHaveBeenCalled();
  });

  it('idle 削除で行リフローが必要な場合は reconcile が 1 回だけ正規化する', () => {
    const onChange = jest.fn();
    const initial = '123456789A'; // rendered '123456789\nA'
    const { container } = render(<Host initial={initial} onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    act(() => simulateNative(el, '123456789\nA', 11));
    resetSpies();

    act(() => {
      fireEvent(
        el,
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Backspace' }),
      );
    });
    fireBeforeInput(el, { inputType: 'deleteContentBackward' });
    // native は 'A' を消すが末尾に旧 auto-break が残る
    act(() => simulateNative(el, '123456789\n', 10));
    fireInput(el, { inputType: 'deleteContentBackward' });
    settle();

    expect(onChange).toHaveBeenCalledWith('123456789');
    expect(el.value).toBe('123456789'); // 末尾 auto-break が正規化で除去される
    expect(valueSpy).toHaveBeenCalledTimes(1);
    expect(selSpy).toHaveBeenCalledTimes(1);
  });

  it('keydown（isComposing / keyCode 229）は ref 記録前に素通しされ W3 が走らない', () => {
    const onChange = jest.fn();
    const { container } = render(<Host initial="あい" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    // 既存挙動: value prop 付き初回マウントでは domManual ガードにより DOM は空のまま
    // （最初の編集で自己修復する）。ここでは native 状態を明示的に一致させてから検証する
    act(() => simulateNative(el, 'あい', 2));
    resetSpies();

    act(() => {
      const ev = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'Backspace',
      });
      Object.defineProperty(ev, 'isComposing', { value: true, configurable: true });
      Object.defineProperty(ev, 'keyCode', { value: 229, configurable: true });
      fireEvent(el, ev);
    });

    // W3 の削除 fallback（value+setSelectionRange+state 変更）が発生しない
    expect(valueSpy).not.toHaveBeenCalled();
    expect(selSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe('あい');
  });
});

describe('iOS composition-safe mode: blur / disabled / draft / maxlength', () => {
  it('blur は終了標識（activity）として静穏 reconcile に合流する（両順序に頑健）', () => {
    const onChange = jest.fn();
    const { container } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'や', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: 'や', isComposing: true });

    // compositionend が来ないまま blur（不発端末）
    act(() => el.blur());
    expect(valueSpy).not.toHaveBeenCalled(); // 即 flush しない

    // blur の後に確定イベントが遅延到着する順序（WebKit #164369）
    act(() => simulateNative(el, '屋', 1));
    fireInput(el, { inputType: 'insertFromComposition', data: '屋', isComposing: true });
    fireComposition(el, 'compositionend', '屋');
    settle();

    expect(onChange).toHaveBeenCalledWith('屋');
    expect(el.value).toBe('屋');
  });

  it('変換中に unmount された場合、hasDraftText の解除（false）が通知される', () => {
    const onDraft = jest.fn();
    const { container, unmount } = render(<Host onDraft={onDraft} />);
    const el = getTextarea(container);
    focusTextarea(el);

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わ', 1));
    fireComposition(el, 'compositionupdate', 'わ');
    fireInput(el, { inputType: 'insertCompositionText', data: 'わ', isComposing: true });
    expect(onDraft).toHaveBeenLastCalledWith(true);

    // Mint↔Relay のコンテンツ差替等で unmount → 親の hasDraftText を残さない
    unmount();
    expect(onDraft).toHaveBeenLastCalledWith(false);
  });

  it('hasDraftText: 変換開始で true・キャンセルで false が通知される', () => {
    const onDraft = jest.fn();
    const { container } = render(<Host onDraft={onDraft} />);
    const el = getTextarea(container);
    focusTextarea(el);

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わ', 1));
    fireComposition(el, 'compositionupdate', 'わ');
    fireInput(el, { inputType: 'insertCompositionText', data: 'わ', isComposing: true });
    expect(onDraft).toHaveBeenLastCalledWith(true);

    // 変換キャンセル（marked text が消えて空で終了）
    act(() => simulateNative(el, '', 0));
    fireInput(el, { inputType: 'deleteCompositionText', isComposing: true });
    fireComposition(el, 'compositionend', '');
    settle();
    expect(onDraft).toHaveBeenLastCalledWith(false);
  });

  it('iOS では maxlength 属性がマウント後に除去される（native 遮断の解消）', () => {
    const { container } = render(<Host />);
    const el = getTextarea(container);
    expect(el.getAttribute('maxlength')).toBeNull();
  });

  it('IME 確定が 54 セルを超えた場合、reconcile が截断して DOM へ書き戻す（54 で打ち止め）', () => {
    const onChange = jest.fn();
    const initial = 'あ'.repeat(53);
    const { container } = render(<Host initial={initial} onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    // 初回マウントの DOM は空（既存挙動）なので native 状態を明示的に用意する
    act(() => simulateNative(el, initial, initial.length));
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, initial + 'いろ', initial.length + 2));
    fireInput(el, { inputType: 'insertCompositionText', data: 'いろ', isComposing: true });
    fireComposition(el, 'compositionend', 'いろ');
    settle();

    // 53 + 2 = 55 セル → 54 セル（…あ + 'い'）へ截断され、正規化 rendered が 1 回書き戻される
    expect(onChange).toHaveBeenLastCalledWith(initial + 'い');
    expect(valueSpy).toHaveBeenCalledTimes(1);
    const lines = el.value.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines.every((l) => Array.from(l).length === 9)).toBe(true); // 6 行きっちり 54 セル
  });

  it('外部 callback（onCompositionStart/Update/End・onInput）は各イベントにつき 1 回だけ呼ばれる', () => {
    const spies = {
      onCompositionStart: jest.fn(),
      onCompositionUpdate: jest.fn(),
      onCompositionEnd: jest.fn(),
      onInput: jest.fn(),
    };
    const { container } = render(<Host textareaProps={spies} />);
    const el = getTextarea(container);
    focusTextarea(el);

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わ', 1));
    fireComposition(el, 'compositionupdate', 'わ');
    fireInput(el, { inputType: 'insertCompositionText', data: 'わ', isComposing: true });
    fireComposition(el, 'compositionend', 'わ');
    settle();

    expect(spies.onCompositionStart).toHaveBeenCalledTimes(1);
    expect(spies.onCompositionUpdate).toHaveBeenCalledTimes(1);
    expect(spies.onCompositionEnd).toHaveBeenCalledTimes(1);
    expect(spies.onInput).toHaveBeenCalledTimes(1);
  });
});

describe('iOS composition-safe mode: imperative handle の安定性', () => {
  it('通常の再レンダー（onChange identity 変化・isSubmitting 由来の props 変化）でハンドルが再生成されない', () => {
    const handleRef = React.createRef<GenkouyoushiHandle>();
    // Host は onChange をインライン arrow で渡すため毎レンダー identity が変わる —
    // それでも coordinator / handle は不変でなければならない（モーダルが prepareSubmit の
    // 待機を跨いで同一ハンドルを使い続ける前提。レビュー指摘の回帰の再発防止）
    const { rerender } = render(<Host handleRef={handleRef} />);
    const first = handleRef.current;
    expect(first).not.toBeNull();

    rerender(<Host handleRef={handleRef} onChange={() => {}} />);
    expect(handleRef.current).toBe(first);
  });

  it('prepareSubmit の待機を跨ぐ再レンダーが起きても、同一ハンドルで解決される', async () => {
    const onChange = jest.fn();
    const handleRef = React.createRef<GenkouyoushiHandle>();
    const { container, rerender } = render(<Host onChange={onChange} handleRef={handleRef} />);
    const el = getTextarea(container);
    focusTextarea(el);

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '私', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: '私', isComposing: true });

    const handleAtSubmit = handleRef.current!;
    let promise: Promise<string>;
    act(() => {
      promise = handleAtSubmit.prepareSubmit();
    });

    // モーダルの setIsPreparingSubmit(true) 相当の再レンダー（onChange も新 identity）
    rerender(<Host onChange={onChange} handleRef={handleRef} />);
    expect(handleRef.current).toBe(handleAtSubmit);

    settle();
    await expect(promise!).resolves.toBe('私');
  });
});

describe('iOS composition-safe mode: prepareSubmit', () => {
  it('composing 中の prepareSubmit は blur 誘発 → 終了標識+静穏で確定本文を resolve する', async () => {
    const onChange = jest.fn();
    const handleRef = React.createRef<GenkouyoushiHandle>();
    const { container } = render(<Host onChange={onChange} handleRef={handleRef} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, '私', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: '私', isComposing: true });

    // 多重呼出は同一 Promise（in-flight の間）
    let promise: Promise<string>;
    let promise2: Promise<string>;
    act(() => {
      promise = handleRef.current!.prepareSubmit();
      promise2 = handleRef.current!.prepareSubmit();
    });
    expect(promise2!).toBe(promise!);

    // blur が誘発され（jsdom は blur イベントを同期発火）settling へ → 静穏で resolve
    settle();
    await expect(promise!).resolves.toBe('私');
    expect(onChange).toHaveBeenCalledWith('私');
    expect(valueSpy).not.toHaveBeenCalled();

    // idle での呼出は確定値を即 resolve する（新しい Promise で可）
    let idlePromise: Promise<string>;
    act(() => {
      idlePromise = handleRef.current!.prepareSubmit();
    });
    await expect(idlePromise!).resolves.toBe('私');
  });

  it('deadline 到達時は DOM/selection を一切書かずメモリ内 sanitize で resolve し、focus で回復する', async () => {
    jest.useFakeTimers();
    // 注意: modern fake timers は requestAnimationFrame も偽装するため、
    // 手動 rAF キューを再インストールして quiescence を決定的に制御する
    installRaf();
    const onChange = jest.fn();
    const handleRef = React.createRef<GenkouyoushiHandle>();
    const { container } = render(<Host onChange={onChange} handleRef={handleRef} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わたし', 3));
    fireInput(el, { inputType: 'insertCompositionText', data: 'わたし', isComposing: true });

    let promise: Promise<string>;
    act(() => {
      promise = handleRef.current!.prepareSubmit();
    });
    // blur 後も終了標識が来ないまま deadline（250ms）到達
    act(() => {
      jest.advanceTimersByTime(250);
    });
    await expect(promise!).resolves.toBe('わたし'); // タップ時点の可視文字列を採用
    expect(valueSpy).not.toHaveBeenCalled(); // deadline 経路は不書込
    expect(selSpy).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith('わたし');

    // timedOutPendingEnd からの回復: 再 focus → rebase & settle → idle → 通常入力可能
    onChange.mockClear();
    focusTextarea(el);
    settle();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'わたしで', 4));
    fireInput(el, { inputType: 'insertCompositionText', data: 'で', isComposing: true });
    fireComposition(el, 'compositionend', 'で');
    settle();
    expect(onChange).toHaveBeenLastCalledWith('わたしで');
  });

  it('prepare 待機中の unmount は保留 Promise を確定値で resolve する（未解決を残さない）', async () => {
    const handleRef = React.createRef<GenkouyoushiHandle>();
    const { container, unmount } = render(<Host initial="こん" handleRef={handleRef} />);
    const el = getTextarea(container);
    focusTextarea(el);

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'こんに', 3));
    fireInput(el, { inputType: 'insertCompositionText', data: 'に', isComposing: true });

    let promise: Promise<string>;
    act(() => {
      promise = handleRef.current!.prepareSubmit();
    });
    unmount();
    await expect(promise!).resolves.toBe('こん'); // committed（変換前の確定値）で resolve
  });

  it('disabled への遷移は終了標識として扱われ、静穏後に確定される', () => {
    const onChange = jest.fn();
    const { container, rerender } = render(<Host onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);
    resetSpies();

    fireComposition(el, 'compositionstart', '');
    act(() => simulateNative(el, 'ぬ', 1));
    fireInput(el, { inputType: 'insertCompositionText', data: 'ぬ', isComposing: true });

    rerender(<Host onChange={onChange} disabled />);
    settle();
    expect(onChange).toHaveBeenCalledWith('ぬ');
  });
});

describe('iOS idle W5: 絵文字直後への通常挿入（UTF-16 写像）', () => {
  /**
   * jsdom は native beforeinput を React の onBeforeInput に配送しないため、
   * W5（handleBeforeInput）は実フックを組み上げた harness で直接呼んで検証する。
   */
  function W5Harness({
    api,
    onChange,
  }: {
    api: React.MutableRefObject<{
      handleBeforeInput: (e: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => void;
      textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    } | null>;
    onChange: (t: string) => void;
  }) {
    const [manual, setManual] = useState('😀A');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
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
    return <textarea ref={textareaRef} defaultValue="😀A" />;
  }

  it("'😀A' の絵文字直後（selectionStart=2）への insertText が '😀xA' になる（従来は '😀Ax'）", () => {
    const onChange = jest.fn();
    const api = React.createRef<{
      handleBeforeInput: (e: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => void;
      textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    }>() as React.MutableRefObject<{
      handleBeforeInput: (e: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => void;
      textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    } | null>;
    render(<W5Harness api={api} onChange={onChange} />);
    const el = api.current!.textareaRef.current!;
    act(() => {
      simulateNative(el, '😀A', 2); // 😀(2 units) の直後
    });

    const nativeEvent = makeInputLikeEvent('beforeinput', {
      inputType: 'insertText',
      data: 'x',
    }) as InputEvent;
    act(() => {
      api.current!.handleBeforeInput({
        currentTarget: el,
        nativeEvent,
        preventDefault: jest.fn(),
        timeStamp: 0,
      } as unknown as React.SyntheticEvent<HTMLTextAreaElement, InputEvent>);
    });

    expect(onChange).toHaveBeenCalledWith('😀xA');
    expect(el.value).toBe('😀xA');
    expect(el.selectionStart).toBe(3); // 'x' の直後（UTF-16）
  });
});

describe('iOS: prefilled 値と idle focus（未シード DOM の正規化シード）', () => {
  it('value 付きマウント直後の focus で表示が消えず、DOM が親 value からシードされる', () => {
    const onChange = jest.fn();
    const onDraft = jest.fn();
    const { container } = render(<Host initial="あいう" onChange={onChange} onDraft={onDraft} />);
    const el = getTextarea(container);

    // textarea は defaultValue を持たず、W1/W2 は domManual 不一致時に書かないため未シード
    expect(el.value).toBe('');

    focusTextarea(el);

    // 修正前: 空 DOM を baseline との diff で「全削除」と誤認し、表示が '' に消えていた
    expect(el.value).toBe('あいう');
    expect(el.selectionStart).toBe(3);
    const gridText = [...container.querySelectorAll('.genkouyoushi__cell-text')]
      .map((n) => n.textContent)
      .join('');
    expect(gridText.startsWith('あいう')).toBe(true);
    // 親 value は正のまま（勝手な onChange('') や再 emit をしない）
    expect(onChange).not.toHaveBeenCalled();
    expect(caretCell(container)).toBe(3);
  });

  it('focus 済みで通常入力を続けても prefilled 本文が保持される', () => {
    const onChange = jest.fn();
    const { container } = render(<Host initial="あいう" onChange={onChange} />);
    const el = getTextarea(container);
    focusTextarea(el);

    // シード済み DOM に対する idle の非 composition 入力（generic input 経路）
    act(() => simulateNative(el, 'あいうえ', 4));
    fireInput(el, { inputType: 'insertText', data: 'え', isComposing: false });

    expect(onChange).toHaveBeenCalledWith('あいうえ');
  });
});

describe('iOS idle 削除: auto-break 隣接は native 委譲せず手動セル削除（6巡目レビュー修正）', () => {
  type DeleteApi = {
    handleBeforeInput: (e: React.SyntheticEvent<HTMLTextAreaElement, InputEvent>) => void;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    coordinator: { phaseRef: React.RefObject<string> };
  };

  function IdleDeleteHarness({
    api,
    onChange,
    initial,
  }: {
    api: React.MutableRefObject<DeleteApi | null>;
    onChange: (t: string) => void;
    initial: string;
  }) {
    const [manual, setManual] = useState(initial);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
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
    api.current = {
      handleBeforeInput,
      textareaRef,
      coordinator: coordinator as unknown as DeleteApi['coordinator'],
    };
    return <textarea ref={textareaRef} defaultValue={initial} />;
  }

  const setup = (initial: string) => {
    const onChange = jest.fn();
    const api = { current: null } as React.MutableRefObject<DeleteApi | null>;
    render(<IdleDeleteHarness api={api} onChange={onChange} initial={initial} />);
    return { onChange, api };
  };

  const fireDelete = (api: DeleteApi, inputType: string) => {
    const preventDefault = jest.fn();
    act(() => {
      api.handleBeforeInput({
        currentTarget: api.textareaRef.current!,
        nativeEvent: { inputType, data: null, isComposing: false } as unknown as InputEvent,
        preventDefault,
        timeStamp: 0,
      } as unknown as React.SyntheticEvent<HTMLTextAreaElement, InputEvent>);
    });
    return preventDefault;
  };

  it("行頭（auto-break 直後）の Backspace が前行末尾のセルを削除する（'123456789A' sel=10 → '12345678A'）", () => {
    const { onChange, api } = setup('123456789A');
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '123456789\nA', 10)); // rendered、caret は 'A' の前

    const preventDefault = fireDelete(api.current!, 'deleteContentBackward');

    expect(preventDefault).toHaveBeenCalled(); // native に任せない
    expect(onChange).toHaveBeenCalledWith('12345678A');
    expect(el.value).toBe('12345678A'); // リフロー（1 行に収まる）
    expect(el.selectionStart).toBe(8);
    expect(api.current!.coordinator.phaseRef.current).toBe('idle'); // settling に入らない
  });

  it("行末（auto-break 直前）の Delete が次行先頭のセルを削除する（'123456789A' sel=9 → '123456789'）", () => {
    const { onChange, api } = setup('123456789A');
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '123456789\nA', 9));

    const preventDefault = fireDelete(api.current!, 'deleteContentForward');

    expect(preventDefault).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith('123456789');
    expect(el.value).toBe('123456789');
    expect(el.selectionStart).toBe(9);
    expect(api.current!.coordinator.phaseRef.current).toBe('idle');
  });

  it('auto-break 非隣接の Backspace は従来どおり native 委譲（settling へ・DOM 不介入）', () => {
    const { onChange, api } = setup('123456789A');
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '123456789\nA', 5)); // 行中

    const preventDefault = fireDelete(api.current!, 'deleteContentBackward');

    expect(preventDefault).not.toHaveBeenCalled(); // native が削除する
    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe('123456789\nA'); // コンポーネントは書かない
    expect(api.current!.coordinator.phaseRef.current).toBe('settling'); // 静穏 reconcile 待ち
  });

  it('manual 改行直後の Backspace は native 委譲のまま（diff が正しく写像する）', () => {
    const { onChange, api } = setup('12\n34');
    const el = api.current!.textareaRef.current!;
    act(() => simulateNative(el, '12\n34', 3)); // manual '\n' の直後

    const preventDefault = fireDelete(api.current!, 'deleteContentBackward');

    expect(preventDefault).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(api.current!.coordinator.phaseRef.current).toBe('settling');
  });
});
