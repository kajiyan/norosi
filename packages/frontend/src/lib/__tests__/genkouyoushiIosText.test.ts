import {
  buildIosWrapMapsUtf16,
  diffReplacement,
  createBaselineSnapshot,
  applyCompositionDiff,
  mapDomSelectionToRenderedUtf16,
  truncateManualToGrid,
  clampManualToGrid,
  truncateManualToUtf16Units,
  applyIdleEdit,
  applyDomEdit,
} from '../genkouyoushiIosText';
import {
  wrapAndMap,
  calculateCaretCellIndex,
  segmentGraphemesForGrid,
  deleteCellBeforeUtf16,
  deleteCellAtUtf16,
} from '../genkouyoushiText';

const COLS = 9;
const ROWS = 6;

describe('buildIosWrapMapsUtf16', () => {
  // renderedText は常に wrapAndMap の出力と一致すること(表示との整合の要)
  it.each([
    '',
    'abc',
    '123456789',
    '123456789あいうえお',
    '12\n34',
    '123456789\nX',
    '😀A',
    'あ😀い😀う',
    '123456789'.repeat(7), // rows 截断
    '一二三\n\n四五',
  ])('renderedText matches wrapAndMap output: %j', (manual) => {
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe(wrapAndMap(manual, COLS, ROWS).renderedText);
    expect(maps.manualToRenderedUtf16).toHaveLength(manual.length + 1);
    expect(maps.renderedToManualUtf16).toHaveLength(maps.renderedText.length + 1);
  });

  it('maps boundaries across an auto-break (9 cols + continuation)', () => {
    const manual = '123456789あいうえお';
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe('123456789\nあいうえお');

    // manual 境界 9(「9」の直後)→ auto-break の後(次文字の先頭)= rendered 10
    expect(maps.manualToRenderedUtf16[9]).toBe(10);
    // rendered 境界 9(auto '\n' の前)と 10(後)はどちらも manual 9(非前進)
    expect(maps.renderedToManualUtf16[9]).toBe(9);
    expect(maps.renderedToManualUtf16[10]).toBe(9);
    // 末尾境界
    expect(maps.manualToRenderedUtf16[manual.length]).toBe(maps.renderedText.length);
    expect(maps.renderedToManualUtf16[maps.renderedText.length]).toBe(manual.length);
  });

  it('keeps manual newline boundaries advancing (unlike auto-breaks)', () => {
    const manual = '12\n34';
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe('12\n34');
    // manual '\n'(unit 2)の前後で manual 境界が前進する
    expect(maps.renderedToManualUtf16[2]).toBe(2);
    expect(maps.renderedToManualUtf16[3]).toBe(3);
    expect(maps.manualToRenderedUtf16[2]).toBe(2);
    expect(maps.manualToRenderedUtf16[3]).toBe(3);
  });

  it('handles a manual newline right after the column boundary (auto + manual "\\n\\n")', () => {
    const manual = '123456789\nX';
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe('123456789\n\nX');
    // rendered unit 9 = auto(非前進)、unit 10 = manual '\n'(前進)
    expect(maps.renderedToManualUtf16[9]).toBe(9);
    expect(maps.renderedToManualUtf16[10]).toBe(9);
    expect(maps.renderedToManualUtf16[11]).toBe(10);
    expect(maps.manualToRenderedUtf16[9]).toBe(10); // manual '\n' 自体は rendered 10 に載る
    expect(maps.manualToRenderedUtf16[10]).toBe(11); // 'X'
  });

  it('fills surrogate-pair interior boundaries monotonically', () => {
    const manual = '😀A';
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe('😀A');
    expect(maps.manualToRenderedUtf16).toEqual([0, 1, 2, 3]);
    expect(maps.renderedToManualUtf16).toEqual([0, 1, 2, 3]);
  });

  it('clamps manual boundaries beyond the rows truncation to rendered length', () => {
    // wrapAndMap の截断は「手動改行で行数が rows を超えた」時に発生する
    const manual = '1\n2\n3\n4\n5\n6\n7'; // 7 行 → 6 行に截断('\n7' が落ちる)
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe('1\n2\n3\n4\n5\n6');
    const renderedLen = maps.renderedText.length; // 11
    expect(maps.manualToRenderedUtf16[manual.length]).toBe(renderedLen);
    // 截断領域内の境界('7' の前後)も rendered 末尾へ clamp
    expect(maps.manualToRenderedUtf16[12]).toBe(renderedLen);
  });

  it('does not truncate when overflow happens without manual newlines (wrapAndMap parity)', () => {
    // 63 連続文字: wrapAndMap は 6 行目以降を最終行に溜め込む(截断しない)— その挙動に追従する
    const manual = '123456789'.repeat(7);
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.renderedText).toBe(wrapAndMap(manual, COLS, ROWS).renderedText);
    expect(maps.manualToRenderedUtf16[manual.length]).toBe(maps.renderedText.length);
  });
});

describe('diffReplacement', () => {
  it('finds a middle replacement', () => {
    expect(diffReplacement('abcdef', 'abXYef')).toEqual({ start: 2, oldEnd: 4, newEnd: 4 });
  });

  it('finds a pure insertion and a pure deletion', () => {
    expect(diffReplacement('abef', 'abcdef')).toEqual({ start: 2, oldEnd: 2, newEnd: 4 });
    expect(diffReplacement('abcdef', 'abef')).toEqual({ start: 2, oldEnd: 4, newEnd: 2 });
  });

  it('handles empty→text and identical strings', () => {
    expect(diffReplacement('', 'あい')).toEqual({ start: 0, oldEnd: 0, newEnd: 2 });
    const same = diffReplacement('abc', 'abc');
    expect(same.start).toBe(same.oldEnd);
    expect(same.oldEnd).toBe(3);
    expect(same.newEnd).toBe(3);
  });

  it('handles repeated characters without over-trimming', () => {
    const d = diffReplacement('aaa', 'aa');
    // 削除 1 文字ぶんの単一領域になっていれば位置はどこでもよい(適用結果で検証)
    expect(d.oldEnd - d.start).toBe(1);
    expect(d.newEnd - d.start).toBe(0);
  });

  it('snaps a boundary that would split a surrogate pair (shared high surrogate)', () => {
    // 😀 = D83D DE00 / 😁 = D83D DE01 — 素朴な prefix は 1 で止まりペアを分断する
    expect(diffReplacement('😀A', '😁A')).toEqual({ start: 0, oldEnd: 2, newEnd: 2 });
  });

  it('keeps clean pair boundaries for emoji append/removal', () => {
    expect(diffReplacement('😀', '😀😀')).toEqual({ start: 2, oldEnd: 2, newEnd: 4 });
    expect(diffReplacement('😀😀', '😀')).toEqual({ start: 2, oldEnd: 4, newEnd: 2 });
  });
});

describe('createBaselineSnapshot', () => {
  it('produces a normalized snapshot whose domValue is the canonical rendered text', () => {
    const snap = createBaselineSnapshot('123456789AB', COLS, ROWS);
    expect(snap.domValue).toBe('123456789\nAB');
    expect(snap.manualText).toBe('123456789AB');
    expect(snap.isNormalized).toBe(true);
    expect(snap.domToManualUtf16[10]).toBe(9); // auto-break の後
  });
});

describe('applyCompositionDiff', () => {
  const baseline = () => createBaselineSnapshot('123456789AB', COLS, ROWS);
  // domValue: '123456789\nAB'

  it('does NOT misclassify a displaced auto-break as manual on a shrinking conversion (review round-1 case)', () => {
    // 「123」→「一」: native DOM は '一456789\nAB' になる(旧 auto-break が unit 6 に残留)
    const applied = applyCompositionDiff(baseline(), '一456789\nAB');
    expect(applied.manualText).toBe('一456789AB'); // '\n' が manual に混入しない
    expect(applied.replacedManualStart).toBe(0);
    expect(applied.replacedManualEnd).toBe(3);
  });

  it('handles a growing conversion before the auto-break', () => {
    // 「1」→「いち」: '\n' は unit 10 に押し出される
    const applied = applyCompositionDiff(baseline(), 'いち23456789\nAB');
    expect(applied.manualText).toBe('いち23456789AB');
  });

  it('maps a replacement spanning the auto-break itself', () => {
    // units 8..11('9\nA')→ 'XY'
    const applied = applyCompositionDiff(baseline(), '12345678XYB');
    expect(applied.manualText).toBe('12345678XYB');
  });

  it('builds a remap usable as the next snapshot (連続変換 chain)', () => {
    const first = applyCompositionDiff(baseline(), '一456789\nAB');
    const chained = applyCompositionDiff(
      {
        domValue: '一456789\nAB',
        manualText: first.manualText,
        domToManualUtf16: first.domToManualUtf16,
      },
      '一四五六789\nAB', // 2 回目の変換: '456' → '四五六'
    );
    expect(chained.manualText).toBe('一四五六789AB');
  });

  it('supports a non-normalized baseline (rebase) and converges after normalize', () => {
    // rebase: domValue は正規化前(auto-break 位置が manual と不整合)でも写像が正なら正しく diff できる
    const first = applyCompositionDiff(baseline(), '一456789\nAB');
    const rebased = {
      domValue: '一456789\nAB',
      manualText: first.manualText,
      domToManualUtf16: first.domToManualUtf16,
    };
    const next = applyCompositionDiff(rebased, '一456789\nABC'); // 末尾に 'C' を打鍵
    expect(next.manualText).toBe('一456789ABC');
    // 安全点 normalize: rendered(manual) と state が一致する(10 cps → '一456789AB\nC')
    const normalized = wrapAndMap(next.manualText, COLS, ROWS).renderedText;
    expect(normalized).toBe('一456789AB\nC');
    expect(normalized).toBe(wrapAndMap('一456789ABC', COLS, ROWS).renderedText);
  });

  it('treats emoji edits at code-point boundaries (delete-then-insert two-step commit)', () => {
    const snap = createBaselineSnapshot('あ😀い', COLS, ROWS);
    // step1: deleteCompositionText 相当(marked text 'い' が消える)
    const step1 = applyCompositionDiff(snap, 'あ😀');
    expect(step1.manualText).toBe('あ😀');
    // step2: insertFromComposition 相当(確定文字 '井' が入る)— step1 の remap を継承
    const step2 = applyCompositionDiff(
      { domValue: 'あ😀', manualText: step1.manualText, domToManualUtf16: step1.domToManualUtf16 },
      'あ😀井',
    );
    expect(step2.manualText).toBe('あ😀井');
  });

  it('replaces an emoji atomically thanks to surrogate snapping', () => {
    const snap = createBaselineSnapshot('😀A', COLS, ROWS);
    const applied = applyCompositionDiff(snap, '😁A');
    expect(applied.manualText).toBe('😁A');
  });
});

describe('segmentGraphemesForGrid（VS16/肌色修飾子の吸着 — 🖼️の空白セル対策）', () => {
  it.each([
    ['🖼️', ['🖼️']], // U+1F5BC + VS16 → 1 セグメント（従来は 2 セルに割れて空白が出た）
    ['❤️', ['❤️']], // U+2764 + VS16
    ['👍🏽', ['👍🏽']], // 親指 + 肌色修飾子
    ['😱', ['😱']], // 単独 code point は従来どおり
    ['a🖼️b', ['a', '🖼️', 'b']],
  ])('%s → %j', (input, expected) => {
    expect(segmentGraphemesForGrid(input)).toEqual(expected);
  });

  it('改行には吸着しない（VS が行頭に来た場合は独立セグメント）', () => {
    expect(segmentGraphemesForGrid('a\n️b')).toEqual(['a', '\n', '️', 'b']);
    expect(segmentGraphemesForGrid('️x')).toEqual(['️', 'x']);
  });

  it('wrapAndMap のセル計算が VS16 絵文字を 1 セルとして扱う（9 セル目で折り返し）', () => {
    const manual = 'あ'.repeat(8) + '🖼️' + 'い'; // 10 セグメント
    const { renderedText } = wrapAndMap(manual, COLS, ROWS);
    expect(renderedText).toBe('あ'.repeat(8) + '🖼️' + '\n' + 'い');
    // caret: 🖼️ の直後（UTF-16 で 8+3=11）→ auto-break の後 = セル 9
    const maps = buildIosWrapMapsUtf16(manual, COLS, ROWS);
    expect(maps.manualToRenderedUtf16[11]).toBe(12); // '\n' の後
    expect(calculateCaretCellIndex(renderedText, 12, COLS, ROWS)).toBe(9);
  });

  it('truncateManualToGrid は VS16 絵文字（3 units）を分断せずに数える', () => {
    const emoji54 = '🖼️'.repeat(54); // 162 UTF-16 units
    expect(truncateManualToGrid(emoji54, COLS, ROWS)).toBe(emoji54);
    const truncated = truncateManualToGrid('🖼️'.repeat(55), COLS, ROWS);
    expect(truncated).toBe(emoji54);
    expect(truncated.length % 3).toBe(0);
  });
});

describe('truncateManualToGrid / clampManualToGrid（54 セル上限）', () => {
  it.each([
    ['あ'.repeat(54), 'あ'.repeat(54)], // ちょうど 54 セル → 不変
    ['あ'.repeat(55), 'あ'.repeat(54)], // 1 セル超過 → 截断
  ])('連続文字のセル上限: %#', (input, expected) => {
    expect(truncateManualToGrid(input, COLS, ROWS)).toBe(expected);
  });

  it('手動改行は行の残りセルを消費する（列 8 で改行 → その行は 9 セル）', () => {
    // 8 文字 + 改行 = 9 セル消費 × 5 行 + 最終行 9 文字 = 54 セルでちょうど収まる
    const fits = '12345678\n'.repeat(5) + '123456789';
    expect(truncateManualToGrid(fits, COLS, ROWS)).toBe(fits);
    // 1 文字でも足すと截断される
    expect(truncateManualToGrid(fits + 'X', COLS, ROWS)).toBe(fits);
  });

  it('行頭（列 0）の改行は丸ごと 1 行（9 セル）を消費する', () => {
    // '\n' ×5 = 45 セル + 9 文字 = 54 セル
    const fits = '\n'.repeat(5) + '123456789';
    expect(truncateManualToGrid(fits, COLS, ROWS)).toBe(fits);
    expect(truncateManualToGrid(fits + 'X', COLS, ROWS)).toBe(fits);
  });

  it('列 9（折返し直後の行頭）の改行も 1 行を消費する', () => {
    // 9 文字（1 行目満杯・col は 0 に戻る）→ '\n' は 2 行目を丸ごと消費 → 'あ' は 3 行目
    const input = '123456789\nあ';
    expect(truncateManualToGrid(input, COLS, ROWS)).toBe(input);
    // 検算: 9 + 9 + 1 = 19 セル。residual capacity = 54-19 = 35 文字までは保持される
    expect(truncateManualToGrid(input + 'い'.repeat(35), COLS, ROWS)).toBe(input + 'い'.repeat(35));
    expect(truncateManualToGrid(input + 'い'.repeat(36), COLS, ROWS)).toBe(input + 'い'.repeat(35));
  });

  it('絵文字（サロゲートペア）は 1 セルとして数え、截断はペア境界で行う', () => {
    const emoji54 = '😀'.repeat(54); // 108 UTF-16 units
    expect(truncateManualToGrid(emoji54, COLS, ROWS)).toBe(emoji54);
    const truncated = truncateManualToGrid('😀'.repeat(55), COLS, ROWS);
    expect(truncated).toBe(emoji54);
    expect(truncated.length % 2).toBe(0); // ペアを分断していない
  });

  it('clampManualToGrid は sanitize（改行行数超過）と截断の両方を適用する', () => {
    expect(clampManualToGrid('x'.repeat(60), COLS, ROWS)).toBe('x'.repeat(54));
    // 7 行分の手動改行 → sanitize が 6 行に切る
    expect(clampManualToGrid('1\n2\n3\n4\n5\n6\n7', COLS, ROWS)).toBe('1\n2\n3\n4\n5\n6');
  });
});

describe('mapDomSelectionToRenderedUtf16 (合成写像)', () => {
  it('maps a caret that crosses the auto-break during a length-changing conversion', () => {
    const snap = createBaselineSnapshot('123456789AB', COLS, ROWS); // dom '123456789\nAB'
    // 変換中 DOM: '123'→'あいう'(同長 3 units)。caret は旧 '\n' の直前(unit 9)にあるとする
    const applied = applyCompositionDiff(snap, 'あいう456789\nAB');
    const { renderedText, renderedSelection } = mapDomSelectionToRenderedUtf16(
      applied,
      9,
      COLS,
      ROWS,
    );
    // transient manual 'あいう456789AB' の正規化 rendered は 'あいう456789\nAB'
    expect(renderedText).toBe('あいう456789\nAB');
    // manual 境界 9 → 正規化 rendered では auto-break の後 = 10
    expect(renderedSelection).toBe(10);
    // セル計算: 2 行目先頭(cell 9)
    expect(calculateCaretCellIndex(renderedText, renderedSelection, COLS, ROWS)).toBe(9);
  });

  it('maps a caret inside the replaced (marked-text) region', () => {
    const snap = createBaselineSnapshot('123456789AB', COLS, ROWS);
    const applied = applyCompositionDiff(snap, '一456789\nAB');
    // caret が「一」の直後(dom unit 1)
    const { renderedText, renderedSelection } = mapDomSelectionToRenderedUtf16(
      applied,
      1,
      COLS,
      ROWS,
    );
    expect(renderedText).toBe('一456789AB');
    expect(renderedSelection).toBe(1);
    expect(calculateCaretCellIndex(renderedText, renderedSelection, COLS, ROWS)).toBe(1);
  });

  it('clamps out-of-range selections safely', () => {
    const snap = createBaselineSnapshot('abc', COLS, ROWS);
    const applied = applyCompositionDiff(snap, 'abc');
    const { renderedSelection } = mapDomSelectionToRenderedUtf16(applied, 999, COLS, ROWS);
    expect(renderedSelection).toBe(3);
  });
});

describe('deleteCellBeforeUtf16 / deleteCellAtUtf16（UTF-16 caret のセル単位削除）', () => {
  it('BMP: caret 直前の 1 文字を削除する', () => {
    expect(deleteCellBeforeUtf16('abc', 2)).toEqual({ text: 'ac', caret: 1 });
  });

  it('サロゲートペア 😀 を 1 セルとして削除する', () => {
    expect(deleteCellBeforeUtf16('a😀b', 3)).toEqual({ text: 'ab', caret: 1 });
  });

  it('VS16 結合 ❤️（2 code unit）を丸ごと削除する', () => {
    expect(deleteCellBeforeUtf16('A❤️', 3)).toEqual({ text: 'A', caret: 1 });
  });

  it('肌色修飾子 👍🏽（4 code unit）を丸ごと削除する', () => {
    expect(deleteCellBeforeUtf16('👍🏽A', 4)).toEqual({ text: 'A', caret: 0 });
  });

  it('セグメント内部の caret（サロゲート分断）でもセグメント全体を削除する', () => {
    expect(deleteCellBeforeUtf16('😀', 1)).toEqual({ text: '', caret: 0 });
  });

  it('改行も 1 セグメントとして削除する', () => {
    expect(deleteCellBeforeUtf16('a\nb', 2)).toEqual({ text: 'ab', caret: 1 });
  });

  it('caret 0 / 空文字列では null を返す', () => {
    expect(deleteCellBeforeUtf16('abc', 0)).toBeNull();
    expect(deleteCellBeforeUtf16('', 1)).toBeNull();
  });

  it('deleteCellAtUtf16: 先頭の ❤️ を削除する', () => {
    expect(deleteCellAtUtf16('❤️A', 0)).toEqual({ text: 'A', caret: 0 });
  });

  it('deleteCellAtUtf16: セグメント内部の caret はそのセグメントを削除する', () => {
    expect(deleteCellAtUtf16('a👍🏽b', 3)).toEqual({ text: 'ab', caret: 1 });
  });

  it('deleteCellAtUtf16: 末尾では null を返す', () => {
    expect(deleteCellAtUtf16('abc', 3)).toBeNull();
  });
});

describe('applyIdleEdit / applyDomEdit（非 composition の native 編集の DOM 差分同期）', () => {
  const edit = (
    prev: string,
    dom: string,
    sel: number,
    inputType = '',
    preEditSelection: { start: number; end: number } | null = null,
  ) => applyDomEdit(prev, dom, sel, inputType, preEditSelection, COLS, ROWS);

  it('自動改行だけを選択して Backspace / Delete / cut しても隣接セルは消えない（編集前 selection が非 collapsed）', () => {
    // rendered '123456789\nA' の unit 9（auto '\n'）だけを選択 → native は '\n' を消して DOM '123456789A'
    const selected = { start: 9, end: 10 };
    for (const inputType of ['deleteContentBackward', 'deleteContentForward', 'deleteByCut']) {
      const r = edit('123456789A', '123456789A', 9, inputType, selected);
      expect(r.manual).toBe('123456789A'); // 選択範囲に本文は無かった → 不変
      expect(r.renderedText).toBe('123456789\nA'); // DOM は canonical に戻す
    }
  });

  it('auto + manual の連続改行で auto 側だけを選択して削除しても manual 改行は残る（selection から直接写像）', () => {
    // rendered '123456789\n\nA'（unit 9 = auto, 10 = manual）。(9,10) を選択して削除 → DOM '123456789\nA'。
    // diff は共通 prefix に先頭の '\n' を含めるため manual 側（unit 10）の削除と誤認し、
    // 見た目は同じまま本文の改行が消えていた（Codex 2 巡目）
    for (const inputType of ['deleteContentBackward', 'deleteContentForward', 'deleteByCut']) {
      const r = edit('123456789\nA', '123456789\nA', 9, inputType, { start: 9, end: 10 });
      expect(r.manual).toBe('123456789\nA');
      expect(r.renderedText).toBe('123456789\n\nA');
      expect(r.renderedCaret).toBe(10); // 選択開始位置（auto '\n' の後）
    }
  });

  it('auto + manual の連続改行で manual 側だけを選択して削除すれば manual 改行が消える', () => {
    const r = edit('123456789\nA', '123456789\nA', 10, 'deleteContentBackward', {
      start: 10,
      end: 11,
    });
    expect(r.manual).toBe('123456789A');
    expect(r.renderedText).toBe('123456789\nA');
  });

  it('選択削除でも DOM が「selection だけが消えた形」でなければ diff に倒す（stale な selection）', () => {
    // selection は (9,10) だが実際には 'A' まで消えている
    const r = edit('123456789A', '123456789', 9, 'deleteContentBackward', { start: 9, end: 10 });
    expect(r.manual).toBe('123456789');
  });

  it('編集前 selection が collapsed で削除位置と一致すれば補正する', () => {
    expect(
      edit('123456789A', '123456789A', 9, 'deleteContentBackward', { start: 10, end: 10 }).manual,
    ).toBe('12345678A');
    expect(
      edit('123456789A', '123456789A', 9, 'deleteContentForward', { start: 9, end: 9 }).manual,
    ).toBe('123456789');
  });

  it('編集前 selection が別位置（stale）なら補正せず DOM を戻すだけ（誤削除より無反応を選ぶ）', () => {
    const r = edit('123456789A', '123456789A', 9, 'deleteContentBackward', { start: 5, end: 5 });
    expect(r.manual).toBe('123456789A');
    expect(r.renderedText).toBe('123456789\nA');
  });

  it('文中挿入で auto-break の位置がずれても manual に改行が混入せず caret が挿入直後に残る', () => {
    // 12 文字: rendered 'あいうえおかきくけ\nこさし'。3 文字目に「ん」を native 挿入すると
    // DOM は 'あいんうえおかきくけ\nこさし'（旧 auto-break が col 10 に残留）
    const r = edit('あいうえおかきくけこさし', 'あいんうえおかきくけ\nこさし', 3, 'insertText');
    expect(r.manual).toBe('あいんうえおかきくけこさし');
    expect(r.renderedText).toBe('あいんうえおかきく\nけこさし');
    expect(r.renderedCaret).toBe(3);
  });

  it('行頭 Backspace（native は auto-break だけ消す）を直前セルの削除として補正する', () => {
    // '123456789A' → DOM '123456789\nA'。2 行目先頭で Backspace → DOM '123456789A'
    const r = edit('123456789A', '123456789A', 9, 'deleteContentBackward');
    expect(r.manual).toBe('12345678A');
    expect(r.renderedText).toBe('12345678A');
    expect(r.renderedCaret).toBe(8);
  });

  it('行末 Delete（native は auto-break だけ消す）を当該セルの削除として補正する', () => {
    const r = edit('123456789A', '123456789A', 9, 'deleteContentForward');
    expect(r.manual).toBe('123456789');
    expect(r.renderedCaret).toBe(9);
  });

  it('deleteWordBackward 等の delete* でも auto-break 単独削除は補正する', () => {
    expect(edit('123456789A', '123456789A', 9, 'deleteWordBackward').manual).toBe('12345678A');
  });

  it('inputType が無い削除は補正せず DOM を rendered に戻すだけ（jsdom の素の input）', () => {
    const r = edit('123456789A', '123456789A', 9);
    expect(r.manual).toBe('123456789A');
    expect(r.renderedText).toBe('123456789\nA');
  });

  it('手動改行の Backspace は diff が manual の変化として写像するので補正しない', () => {
    const r = edit('12\n34', '1234', 2, 'deleteContentBackward');
    expect(r.manual).toBe('1234');
    expect(r.renderedCaret).toBe(2);
  });

  it('auto + manual の連続改行 "\\n\\n" で 2 行目の Backspace は空行（manual 改行）を消す', () => {
    // rendered '123456789\n\nA'（unit 9 = auto, 10 = manual）。unit 10 の後で Backspace →
    // DOM '123456789\nA'。共通 prefix が先頭の '\n' を含むため diff は manual 側の削除になる
    // （旧 W3 はセル '9' を消していた。空行が消える方が自然なのでこの挙動を固定する）
    const r = edit('123456789\nA', '123456789\nA', 9, 'deleteContentBackward');
    expect(r.manual).toBe('123456789A');
    expect(r.renderedText).toBe('123456789\nA');
    expect(r.renderedCaret).toBe(10);
  });

  it('auto-break を跨ぐ範囲削除は manual の範囲として写像される', () => {
    // '123456789AB' → DOM '123456789\nAB'。units 8..11（'9\nA'）を選択削除 → '12345678B'
    const r = edit('123456789AB', '12345678B', 8, 'deleteContentBackward');
    expect(r.manual).toBe('12345678B');
    expect(r.renderedCaret).toBe(8);
  });

  it('native の書記素単位削除（絵文字 1 打）をそのまま受け入れる', () => {
    const r = edit('あ😀い', 'あい', 1, 'deleteContentBackward');
    expect(r.manual).toBe('あい');
    expect(r.renderedCaret).toBe(1);
  });

  it('編集前 DOM が未シード（空）だと全文置換と解釈される — W1 の DOM シードが前提', () => {
    expect(edit('abc', '', 0, 'deleteContentBackward').manual).toBe('');
    expect(edit('abc', 'x', 1, 'insertText').manual).toBe('x');
  });

  it('手動改行が rows-1 を超える編集は拒否して prevManual を返し caret を挿入位置に戻す', () => {
    const prev = '1\n2\n3\n4\n5\n6'; // 6 行ちょうど
    const r = edit(prev, '1\n2\n3\n4\n5\n\n6', 11, 'insertLineBreak'); // '5' の後に Enter
    expect(r.manual).toBe(prev);
    expect(r.renderedText).toBe(prev);
    expect(r.renderedCaret).toBe(10);
  });

  it('上限超過のペーストはセル/units 上限で截断し caret を末尾に置く', () => {
    const r = edit('', 'x'.repeat(60), 60, 'insertFromPaste');
    expect(r.manual).toBe('x'.repeat(54));
    expect(r.renderedCaret).toBe(r.renderedText.length);
  });

  it('applyIdleEdit は un-normalized な snapshot（iOS rebase 後）でも auto-break 補正が効く', () => {
    const first = applyCompositionDiff(
      createBaselineSnapshot('123456789AB', COLS, ROWS),
      '一456789\nAB',
    );
    const rebased = {
      domValue: '一456789\nAB', // unit 7 の '\n' は auto（domToManual 非前進）
      manualText: first.manualText,
      domToManualUtf16: first.domToManualUtf16,
    };
    const r = applyIdleEdit(rebased, '一456789AB', 7, 'deleteContentBackward');
    expect(r.manualText).toBe('一45678AB');
    expect(r.manualCaret).toBe(6);
  });
});

describe('truncateManualToUtf16Units / clampManualToGrid の units 上限（サーバー整合）', () => {
  it('上限内は恒等・BMP 54 文字は素通し', () => {
    expect(truncateManualToUtf16Units('abc', 54)).toBe('abc');
    const full = '123456789'.repeat(6);
    expect(clampManualToGrid(full, COLS, ROWS)).toBe(full);
  });

  it('セグメント境界で截断する（結合絵文字を分断しない）', () => {
    expect(truncateManualToUtf16Units('a❤️', 2)).toBe('a'); // ❤️ を半分にしない
    expect(truncateManualToUtf16Units('😀😀', 3)).toBe('😀');
  });

  it('❤️×28（28 セル / 56 units）は clampManualToGrid で 27 個に截断される', () => {
    const hearts28 = '❤️'.repeat(28);
    expect(clampManualToGrid(hearts28, COLS, ROWS)).toBe('❤️'.repeat(27)); // 54 units
  });

  it('😀×27（27 セル / 54 units）は上限ちょうどで保持される', () => {
    const e27 = '😀'.repeat(27);
    expect(clampManualToGrid(e27, COLS, ROWS)).toBe(e27);
  });
});
