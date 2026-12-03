import { GENKOUYOUSHI_GRID } from '@/components/features/Genkouyoushi/constants';

export interface WrapResult {
  renderedText: string;
}

/**
 * グリッドのセル単位分割。
 *
 * 基本は code point 単位（Array.from 相当）だが、単独では不可視の
 * 「直前の文字を修飾する code point」——異体字セレクタ VS15/VS16（U+FE0E/U+FE0F）と
 * 絵文字肌色修飾子（U+1F3FB–U+1F3FF）——は直前のセグメントへ吸着させる。
 * これにより 🖼️（U+1F5BC+VS16）や ❤️・👍🏽 が「絵文字 + 空白セル」に割れない。
 * ZWJ 連結絵文字（👨‍👩‍👧 等）は引き続き複数セル（既知の制限・別課題）。
 */
const COMBINES_INTO_PREVIOUS_RE = /^[\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}]$/u;

export const segmentGraphemesForGrid = (text: string): string[] => {
  const segments: string[] = [];
  for (const cp of text) {
    const last = segments.length > 0 ? segments[segments.length - 1] : null;
    if (last !== null && last !== '\n' && COMBINES_INTO_PREVIOUS_RE.test(cp)) {
      segments[segments.length - 1] = last + cp;
    } else {
      segments.push(cp);
    }
  }
  return segments;
};

export interface CellDeletionResult {
  text: string;
  /** 削除後の UTF-16 caret 位置 */
  caret: number;
}

/**
 * UTF-16 caret の直前のセル（セグメント）を丸ごと削除する（Backspace 相当）。
 * caret がセグメント内部（サロゲート分断等）に落ちた場合も、そのセグメント全体を削除する。
 * 削除対象がなければ null。
 */
export const deleteCellBeforeUtf16 = (text: string, caret: number): CellDeletionResult | null => {
  if (caret <= 0 || text.length === 0) return null;
  let offset = 0;
  for (const seg of segmentGraphemesForGrid(text)) {
    const next = offset + seg.length;
    if (next >= caret) {
      return { text: text.slice(0, offset) + text.slice(next), caret: offset };
    }
    offset = next;
  }
  return null;
};

/**
 * UTF-16 caret 位置のセル（セグメント）を丸ごと削除する（Delete 相当）。
 * caret がセグメント内部に落ちた場合はそのセグメント全体を削除する。
 * 削除対象がなければ null。
 */
export const deleteCellAtUtf16 = (text: string, caret: number): CellDeletionResult | null => {
  if (caret >= text.length) return null;
  let offset = 0;
  for (const seg of segmentGraphemesForGrid(text)) {
    const next = offset + seg.length;
    if (caret < next) {
      return { text: text.slice(0, offset) + text.slice(next), caret: offset };
    }
    offset = next;
  }
  return null;
};

export const wrapAndMap = (
  manualText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): WrapResult => {
  const rendered: string[] = [];

  let renderedLineCount = 1;
  let col = 0;

  const graphemes = segmentGraphemesForGrid(manualText);

  for (let i = 0; i < graphemes.length; i++) {
    const ch = graphemes[i];

    if (ch === '\n') {
      // manual newline
      rendered.push('\n');
      col = 0;
      renderedLineCount++;
      if (renderedLineCount > rows) break;
      continue;
    }

    // normal grapheme
    rendered.push(ch);
    col++;

    // auto wrap at column boundary
    if (col === cols) {
      // ただし、最後の文字の場合は改行を追加しない（削除リフロー対応）
      if (renderedLineCount < rows && i < graphemes.length - 1) {
        rendered.push('\n');
        renderedLineCount++;
      }
      col = 0;
      if (renderedLineCount > rows) break;
    }
  }

  // Truncate to rows limit (safety) - 移植元と完全に同じ処理
  let out = rendered.join('');
  const lines = out.split('\n');
  if (lines.length > rows) {
    out = lines.slice(0, rows).join('\n');
  }

  return { renderedText: out };
};

export const stripAutoBreaksFromRendered = (
  renderedText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
): string => {
  let col = 0;
  let result = '';

  for (const ch of segmentGraphemesForGrid(renderedText)) {
    if (ch === '\n') {
      if (col === cols) {
        // auto wrap -> drop (移植元と同じ処理)
        col = 0;
      } else {
        // manual newline -> keep (移植元と同じ処理)
        result += '\n';
        col = 0;
      }
    } else {
      result += ch;
      col++;
      if (col === cols) {
        // expecting an auto break in rendered, next loop will see it and drop
        // (移植元の重要なコメントと処理)
      }
    }
  }

  return result;
};

export const calculateCaretCellIndex = (
  renderedText: string,
  selectionStart: number,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): number => {
  const textBeforeCursor = renderedText.substring(0, selectionStart);
  const lines = textBeforeCursor.split('\n');
  let cellIndex = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const graphemes = segmentGraphemesForGrid(line);
    cellIndex += graphemes.length;

    if (lineIndex < lines.length - 1) {
      const remainder = graphemes.length % cols;

      if (remainder === 0) {
        if (graphemes.length === 0) {
          cellIndex += cols;
        }
        // 完全に埋まった行は次の行の開始位置に既にいるため何もしない
      } else {
        cellIndex += cols - remainder;
      }
    }
  }

  return Math.min(cellIndex, cols * rows - 1);
};

/**
 * 表示テキストが占有するグリッドセル数（改行の行消費込み、0..cols*rows）。
 *
 * 行消費規則は calculateCaretCellIndex と同一（手動改行は行の残りを消費、空の手動行は
 * 1 行まるごと消費）だが、こちらは「末尾セル数」を数えるためカーソル位置ではなく全行を
 * 走査し、上限を cols*rows（= 54）へクランプする。calculateCaretCellIndex の
 * `cols*rows - 1`（= 53）クランプはキャレット位置用で、満杯グリッド（54 セル）を 53 と
 * 誤カウントして #294 の使用不可マスに誤検知の赤を出すため流用できない。
 */
export const countRenderedCells = (
  renderedText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): number => {
  const lines = renderedText.split('\n');
  let cells = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const graphemes = segmentGraphemesForGrid(lines[lineIndex]);
    cells += graphemes.length;

    if (lineIndex < lines.length - 1) {
      const remainder = graphemes.length % cols;
      if (remainder === 0) {
        if (graphemes.length === 0) {
          cells += cols; // 空の手動行は 1 行まるごと消費
        }
      } else {
        cells += cols - remainder; // 部分行は次の行境界まで切り上げ
      }
    }
  }

  return Math.min(cells, cols * rows);
};

/**
 * UTF-16 units 上限によりもう埋められない末尾セル数（Issue #294）。
 *
 * VS16 絵文字（❤️ = 1 セル 2 units）等は 1 マスで複数 units を消費するため、54 セルが
 * 埋まる前に 54 units 上限（/api/signature・/api/signals・オンチェーン code point ≤ 54）へ
 * 到達する。そのとき残る「空きだが埋められない末尾マス」を数える。
 *
 * `maxUnits` はサーバ/コントラクトの UTF-16 上限。グリッド上限 cols*rows と偶然一致（共に
 * 54）するが意味は別の制約なので明示パラメータにする。BMP のみのテキストでは常に
 * used(C) >= manualUnitLength(U) が成り立ち戻り値は 0（空きマスがあっても赤は出ない）。
 */
export const computeUnavailableCellCount = (
  renderedText: string,
  manualUnitLength: number,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
  maxUnits: number = cols * rows,
): number => {
  const used = countRenderedCells(renderedText, cols, rows);
  const emptyTail = Math.max(0, cols * rows - used);
  const remainingUnits = maxUnits - manualUnitLength;
  return Math.max(0, emptyTail - Math.max(0, remainingUnits));
};

export const countNewlines = (text: string): number => (text.match(/\n/g) || []).length;

/**
 * Extracts the manual-only string (ユーザーが入力した改行のみを保持) from a textarea value
 * that may contain automatic line breaks inserted at the column boundary.
 *
 * This function removes "auto-breaks" (automatic line breaks inserted at column boundaries)
 * and preserves only "manual-breaks" (user-inserted line breaks).
 *
 * @param renderedText - Text with both manual and automatic line breaks
 * @param cols - Number of columns per row (default: 9)
 * @returns Text with only manual line breaks
 *
 * @example
 * // Input: "123456789\nあいうえお" (9 chars + auto-break + 5 chars)
 * // Output: "123456789あいうえお" (manual text without auto-breaks)
 */
export const getManualFromRendered = (
  renderedText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
): string => stripAutoBreaksFromRendered(renderedText, cols);

/**
 * Advanced utility to extract manual text with additional metadata
 *
 * @param renderedText - Text with both manual and automatic line breaks
 * @param cols - Number of columns per row
 * @param rows - Number of rows
 * @returns Object with manual text and analysis data
 */
export const extractManualTextWithMetadata = (
  renderedText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
) => {
  const manualText = stripAutoBreaksFromRendered(renderedText, cols);
  const wrapped = wrapAndMap(manualText, cols, rows);

  return {
    manualText,
    renderedText: wrapped.renderedText,
    autoBreaksCount: countNewlines(wrapped.renderedText) - countNewlines(manualText),
    manualBreaksCount: countNewlines(manualText),
    totalCells: segmentGraphemesForGrid(manualText.replace(/\n/g, '')).length,
    isValidForGrid: segmentGraphemesForGrid(manualText.replace(/\n/g, '')).length <= cols * rows,
    hasAutoBreaks: wrapped.renderedText !== manualText,
  };
};

/**
 * Debug utilities for development and testing
 */
export const debugGenkouyoushi = {
  /**
   * Log the current state of manual/rendered text with detailed breakdown
   */
  logState: (
    label: string,
    manualText: string,
    renderedText: string,
    cols: number = GENKOUYOUSHI_GRID.cols,
    rows: number = GENKOUYOUSHI_GRID.rows,
  ) => {
    const metadata = extractManualTextWithMetadata(renderedText, cols, rows);
    console.group(`🟨 Genkouyoushi Debug: ${label}`);
    console.log('📝 Manual Text:', JSON.stringify(manualText));
    console.log('🖥️ Rendered Text:', JSON.stringify(renderedText));
    console.log('📊 Metadata:', metadata);
    console.log('🔀 Manual → Rendered Match:', metadata.manualText === manualText);
    console.log('⚡ Has Auto-breaks:', metadata.hasAutoBreaks);
    console.groupEnd();
  },

  /**
   * Test the deletion reflow scenario described by the user
   */
  testDeletionReflow: (
    cols: number = GENKOUYOUSHI_GRID.cols,
    rows: number = GENKOUYOUSHI_GRID.rows,
  ) => {
    console.group('🧪 Testing Deletion Reflow Scenario');

    // Initial state: "123456789あいうえお" (manual)
    const initialManual = '123456789あいうえお';
    const initialWrapped = wrapAndMap(initialManual, cols, rows);
    console.log('1️⃣ Initial State:');
    console.log('   Manual:', JSON.stringify(initialManual));
    console.log('   Rendered:', JSON.stringify(initialWrapped.renderedText));

    // Expected rendered: "123456789\nあいうえお"
    const expectedRendered = '123456789\nあいうえお';
    console.log('   Expected Rendered:', JSON.stringify(expectedRendered));
    console.log('   ✅ Matches Expected:', initialWrapped.renderedText === expectedRendered);

    // Simulate deletion of first character "1"
    const afterDeletionManual = initialManual.slice(1); // "23456789あいうえお"
    const afterDeletionWrapped = wrapAndMap(afterDeletionManual, cols, rows);
    console.log('2️⃣ After Deleting "1":');
    console.log('   Manual:', JSON.stringify(afterDeletionManual));
    console.log('   Rendered:', JSON.stringify(afterDeletionWrapped.renderedText));

    // Expected after deletion: "23456789あ\nいうえお"
    const expectedAfterDeletion = '23456789あ\nいうえお';
    console.log('   Expected Rendered:', JSON.stringify(expectedAfterDeletion));
    console.log(
      '   ✅ Correct Reflow:',
      afterDeletionWrapped.renderedText === expectedAfterDeletion,
    );

    console.groupEnd();
    return {
      initialCorrect: initialWrapped.renderedText === expectedRendered,
      reflowCorrect: afterDeletionWrapped.renderedText === expectedAfterDeletion,
    };
  },

  /**
   * Create a test scenario for manual testing in browser
   */
  createTestScenario: (cols: number = GENKOUYOUSHI_GRID.cols) => {
    const chars = '123456789'.slice(0, cols);
    const japaneseChars = 'あいうえお';
    return {
      testText: chars + japaneseChars,
      instructions: [
        `1. Paste this text: "${chars}${japaneseChars}"`,
        `2. You should see: "${chars}\\n${japaneseChars}"`,
        `3. Delete the first character "${chars[0]}"`,
        `4. You should see: "${chars.slice(1)}${japaneseChars[0]}\\n${japaneseChars.slice(1)}"`,
        '5. Check console for debug output',
      ],
    };
  },
};
