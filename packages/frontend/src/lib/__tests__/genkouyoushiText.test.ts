import { wrapAndMap, countRenderedCells, computeUnavailableCellCount } from '../genkouyoushiText';

const COLS = 9;
const ROWS = 6;
const TOTAL = COLS * ROWS; // 54

// VS16 heart (U+2764 U+FE0F): 2 UTF-16 units, 1 grid cell（segmentGraphemesForGrid が VS16 を吸着）
const HEART = '❤️';
// 肌色修飾子つき親指 (U+1F44D U+1F3FD): 4 units, 1 cell
const THUMB_SKIN = '\u{1F44D}\u{1F3FD}';
// 日本国旗 (regional indicator U+1F1EF U+1F1F5): 4 units, 2 cells（ZWJ/RI は未吸着＝既知の制限 #296）
const FLAG_JP = '\u{1F1EF}\u{1F1F5}';

const rendered = (manual: string) => wrapAndMap(manual, COLS, ROWS).renderedText;

describe('countRenderedCells', () => {
  it.each<[string, string, number]>([
    ['空文字', '', 0],
    ['54 BMP 満杯 → 54 にクランプ（53 ではない）', 'a'.repeat(54), 54],
    ['53 BMP', 'a'.repeat(53), 53],
    ['❤️×27（VS16 は 1 セル）', HEART.repeat(27), 27],
    ['かな×10 + ❤️×10', 'あ'.repeat(10) + HEART.repeat(10), 20],
    ['手動改行の行消費 + ❤️×20', 'a'.repeat(9) + '\n' + HEART.repeat(20), 38],
    ['行途中の手動改行（A\\nB）', 'A\nB', 10],
    ['rows 溢れ（60 BMP）→ 54 にクランプ', 'a'.repeat(60), 54],
  ])('%s', (_label, manual, expected) => {
    expect(countRenderedCells(rendered(manual), COLS, ROWS)).toBe(expected);
  });

  it('空の手動行は 1 行まるごと（cols セル）消費する', () => {
    // "a" + 空行 + "b" → row1=a(+8 padding), row2=空行(9), row3=b
    expect(countRenderedCells('a\n\nb', COLS, ROWS)).toBe(19);
  });
});

describe('computeUnavailableCellCount', () => {
  // [ラベル, manual, U(=manualText.length を上書きする場合は明示), 期待 unavailable, 期待 firstIndex]
  const firstIndex = (unavailable: number) => TOTAL - unavailable;

  it.each<[string, string, number]>([
    ['空文字 → 0', '', 0],
    ['54 BMP 満杯 → 0', 'a'.repeat(54), 0],
    ['空きマスはあるが埋められる（BMP×10）→ 0', 'a'.repeat(10), 0],
    ['❤️×27（U=54）→ 27（受け入れ基準①）', HEART.repeat(27), 27],
    ['❤️×26（U=52）→ 26', HEART.repeat(26), 26],
    ['❤️×1（U=2）→ 1', HEART.repeat(1), 1],
    ['かな×10 + ❤️×10（U=30, C=20）→ 10', 'あ'.repeat(10) + HEART.repeat(10), 10],
    ['手動改行 + ❤️×20（U=50, C=38）→ 12（基準③）', 'a'.repeat(9) + '\n' + HEART.repeat(20), 12],
  ])('%s', (_label, manual, expectedUnavailable) => {
    const r = rendered(manual);
    const unavailable = computeUnavailableCellCount(r, manual.length, COLS, ROWS);
    expect(unavailable).toBe(expectedUnavailable);
    // firstIndex = 54 - unavailable（赤マスの先頭 index）
    expect(TOTAL - unavailable).toBe(firstIndex(expectedUnavailable));
  });

  it('BMP のみは改行を含んでも赤ゼロ（C >= U が常に成立）', () => {
    for (const manual of [
      'a',
      'a\nb',
      'A\nB',
      'あ'.repeat(30),
      'a\n\n\nb',
      '123456789'.repeat(6),
    ]) {
      expect(computeUnavailableCellCount(rendered(manual), manual.length, COLS, ROWS)).toBe(0);
    }
  });

  describe('IME 変換中などの一時的 over-cap（manualUnitLength > 54）', () => {
    it('U=60・rendered=❤️×27 → 全空きマス（27）を赤に。負値/オーバーフローなし', () => {
      const r = rendered(HEART.repeat(27)); // C=27, emptyTail=27
      expect(computeUnavailableCellCount(r, 60, COLS, ROWS)).toBe(27);
    });
    it('U=56・rendered=54 BMP（満杯）→ 0（空きマスなし）', () => {
      const r = rendered('a'.repeat(54)); // C=54, emptyTail=0
      expect(computeUnavailableCellCount(r, 56, COLS, ROWS)).toBe(0);
    });
  });

  it('maxUnits は明示可能（グリッド上限と別の制約として扱える）', () => {
    // maxUnits を 40 に絞ると BMP でも末尾が赤になる（C=54, emptyTail=0 では出ないので C を減らす）
    const r = rendered('a'.repeat(30)); // C=30, emptyTail=24
    // remainingUnits = 40 - 30 = 10 → unavailable = 24 - 10 = 14
    expect(computeUnavailableCellCount(r, 30, COLS, ROWS, 40)).toBe(14);
  });

  describe('property: 0 <= unavailable <= emptyTail（決定的シードで 5000 ケース）', () => {
    // 決定的 LCG（Math.random は使わない = 再現可能）
    let seed = 0x2f6e2b1;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const ALPHABET = ['a', 'あ', HEART, THUMB_SKIN, FLAG_JP, '\n'];

    it('決して負にならず、空きマス数を超えない', () => {
      for (let n = 0; n < 5000; n++) {
        const len = Math.floor(rand() * 24);
        let manual = '';
        for (let i = 0; i < len; i++) {
          manual += ALPHABET[Math.floor(rand() * ALPHABET.length)];
        }
        const r = rendered(manual);
        const emptyTail = Math.max(0, TOTAL - countRenderedCells(r, COLS, ROWS));
        const unavailable = computeUnavailableCellCount(r, manual.length, COLS, ROWS);
        expect(Number.isInteger(unavailable)).toBe(true);
        expect(unavailable).toBeGreaterThanOrEqual(0);
        expect(unavailable).toBeLessThanOrEqual(emptyTail);
      }
    });
  });
});
