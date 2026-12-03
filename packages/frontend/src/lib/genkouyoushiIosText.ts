import { GENKOUYOUSHI_GRID } from '@/components/features/Genkouyoushi/constants';
import {
  wrapAndMap,
  stripAutoBreaksFromRendered,
  segmentGraphemesForGrid,
  countNewlines,
  deleteCellBeforeUtf16,
  deleteCellAtUtf16,
} from './genkouyoushiText';

/**
 * iOS composition-safe mode 用の純関数群。
 *
 * 既存の genkouyoushiText.ts は grapheme(code point)添字と UTF-16 添字を混用しているが、
 * iOS 経路では selectionStart / String.slice / diff がすべて UTF-16 で動くため、
 * ここでは **UTF-16 境界(0..length の length+1 個)を添字とする写像**に統一する。
 *
 * 文字単位の保証は「セル・セグメント」（code point + 直前吸着の VS15/16・肌色修飾子 —
 * segmentGraphemesForGrid）まで。ZWJ 連結絵文字を 1 セルに収める保証は対象外（別課題）。
 */

export interface IosWrapMapsUtf16 {
  /** wrapAndMap(manualText).renderedText と同一(テストで恒等性を保証) */
  renderedText: string;
  /** manual の UTF-16 境界 i → rendered の UTF-16 境界。length = manualText.length + 1 */
  manualToRenderedUtf16: number[];
  /** rendered の UTF-16 境界 j → manual の UTF-16 境界。length = renderedText.length + 1 */
  renderedToManualUtf16: number[];
}

/**
 * canonical rendered(wrapAndMap の出力)に対する UTF-16 双方向境界写像を構築する。
 *
 * canonical rendered では「col===cols の位置にある '\n' = auto-break」という分類が
 * 構成上厳密に成立する(auto-break 挿入後は col=0 に戻るため、manual '\n' が
 * col===cols に現れることはない)。任意の(変換途中の)DOM 値にこの分類を適用しては
 * ならない — そのための diff ベース写像が applyCompositionDiff である。
 */
export const buildIosWrapMapsUtf16 = (
  manualText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): IosWrapMapsUtf16 => {
  const renderedText = wrapAndMap(manualText, cols, rows).renderedText;

  const manualToRenderedUtf16: number[] = new Array(manualText.length + 1);
  const renderedToManualUtf16: number[] = new Array(renderedText.length + 1);

  let mPos = 0; // manual 側 UTF-16 位置
  let rPos = 0; // rendered 側 UTF-16 位置
  let col = 0;

  const renderedSegments = segmentGraphemesForGrid(renderedText);
  for (const ch of renderedSegments) {
    const len = ch.length;
    if (ch === '\n') {
      if (col === cols) {
        // auto-break: manual を消費しない。境界 rPos(改行の前)は現 manual 境界へ。
        renderedToManualUtf16[rPos] = mPos;
        rPos += 1;
        col = 0;
        // manual 側境界 mPos は「次の文字」の先頭(=改行の後)で上書きされる
        continue;
      }
      // manual newline
      renderedToManualUtf16[rPos] = mPos;
      manualToRenderedUtf16[mPos] = rPos;
      rPos += 1;
      mPos += 1;
      col = 0;
      continue;
    }
    for (let k = 0; k < len; k++) {
      renderedToManualUtf16[rPos + k] = mPos + k;
      manualToRenderedUtf16[mPos + k] = rPos + k;
    }
    rPos += len;
    mPos += len;
    col += 1;
  }

  renderedToManualUtf16[rPos] = mPos;
  manualToRenderedUtf16[mPos] = rPos;

  // rows 截断で manual 末尾が rendered に載らなかった場合、残り境界は rendered 末尾へ clamp
  for (let i = mPos + 1; i <= manualText.length; i++) {
    manualToRenderedUtf16[i] = rPos;
  }

  return { renderedText, manualToRenderedUtf16, renderedToManualUtf16 };
};

export interface ReplacementDiff {
  /** 共通 prefix の長さ(置換開始位置。両文字列で共通) */
  start: number;
  /** 旧文字列側の置換終了位置(exclusive) */
  oldEnd: number;
  /** 新文字列側の置換終了位置(exclusive) */
  newEnd: number;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * 共通 prefix / suffix を除いた単一置換領域を求める。
 * 境界がサロゲートペアを分断する場合は、共通領域側へ食い込む方向(外側)へスナップする
 * (prefix/suffix は両文字列で同一文字なので、対称に動かしても整合が保たれる)。
 */
export const diffReplacement = (oldStr: string, newStr: string): ReplacementDiff => {
  const oldLen = oldStr.length;
  const newLen = newStr.length;

  let start = 0;
  const minLen = Math.min(oldLen, newLen);
  while (start < minLen && oldStr.charCodeAt(start) === newStr.charCodeAt(start)) {
    start++;
  }

  let oldEnd = oldLen;
  let newEnd = newLen;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldStr.charCodeAt(oldEnd - 1) === newStr.charCodeAt(newEnd - 1)
  ) {
    oldEnd--;
    newEnd--;
  }

  // start がペアの内側(low の直前が high)なら prefix 側へ 1 戻す
  while (
    start > 0 &&
    isHighSurrogate(oldStr.charCodeAt(start - 1)) &&
    (isLowSurrogate(oldStr.charCodeAt(start)) || isLowSurrogate(newStr.charCodeAt(start)))
  ) {
    start--;
  }

  // end がペアの内側(直前が high・直後が low)なら suffix 側へ 1 進める
  while (
    oldEnd < oldLen &&
    newEnd < newLen &&
    isLowSurrogate(oldStr.charCodeAt(oldEnd)) &&
    (isHighSurrogate(oldStr.charCodeAt(oldEnd - 1)) ||
      isHighSurrogate(newStr.charCodeAt(newEnd - 1)))
  ) {
    oldEnd++;
    newEnd++;
  }

  return { start, oldEnd, newEnd };
};

/**
 * baseline snapshot: 「この DOM 値」と「その manual 表現」と「UTF-16 境界写像」。
 * isNormalized=false は DOM 不書込 rebase 直後(domValue ≠ rendered(manualText))を表す。
 */
export interface IosBaselineSnapshot {
  domValue: string;
  manualText: string;
  /** domValue の UTF-16 境界 → manualText の UTF-16 境界。length = domValue.length + 1 */
  domToManualUtf16: number[];
  isNormalized: boolean;
}

/** 通常 idle 用: manual から canonical rendered を DOM 値とする正規化済み snapshot を作る */
export const createBaselineSnapshot = (
  manualText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): IosBaselineSnapshot => {
  const maps = buildIosWrapMapsUtf16(manualText, cols, rows);
  return {
    domValue: maps.renderedText,
    manualText,
    domToManualUtf16: maps.renderedToManualUtf16,
    isNormalized: true,
  };
};

export interface AppliedCompositionDiff {
  /** snapshot.manualText に置換を適用した transient manual */
  manualText: string;
  /** 新 DOM 値の UTF-16 境界 → transient manual の UTF-16 境界(remap。次の snapshot に継承可) */
  domToManualUtf16: number[];
  /** manual 側の置換範囲(参考情報) */
  replacedManualStart: number;
  replacedManualEnd: number;
  insertedUtf16Length: number;
}

/**
 * DOM 座標の置換領域 {start, oldEnd, newEnd} だけを manual に写像して splice する本体。
 * 変更されなかった領域の auto-break は snapshot 写像で識別されるため、文字数が変わる
 * 変換でも自動改行を手動改行と誤認しない。置換領域が分かっている時（選択範囲の削除）は
 * diff を経由せずこちらを直接使う。
 */
export const applyReplacement = (
  snapshot: Pick<IosBaselineSnapshot, 'domValue' | 'manualText' | 'domToManualUtf16'>,
  newDomValue: string,
  { start, oldEnd, newEnd }: ReplacementDiff,
): AppliedCompositionDiff => {
  const clampBoundary = (i: number): number =>
    Math.min(
      Math.max(snapshot.domToManualUtf16[i] ?? snapshot.manualText.length, 0),
      snapshot.manualText.length,
    );

  const manualStart = clampBoundary(start);
  const manualEnd = Math.max(clampBoundary(oldEnd), manualStart);
  const inserted = newDomValue.slice(start, newEnd);

  const manualText =
    snapshot.manualText.slice(0, manualStart) + inserted + snapshot.manualText.slice(manualEnd);

  const insertedLen = newEnd - start;
  const delta = manualStart + insertedLen - manualEnd;

  const domToManualUtf16: number[] = new Array(newDomValue.length + 1);
  for (let i = 0; i <= start; i++) {
    domToManualUtf16[i] = clampBoundary(i);
  }
  for (let k = 1; k <= insertedLen; k++) {
    domToManualUtf16[start + k] = manualStart + k;
  }
  for (let i = oldEnd + 1; i <= snapshot.domValue.length; i++) {
    domToManualUtf16[newEnd + (i - oldEnd)] = clampBoundary(i) + delta;
  }

  return {
    manualText,
    domToManualUtf16,
    replacedManualStart: manualStart,
    replacedManualEnd: manualEnd,
    insertedUtf16Length: insertedLen,
  };
};

/**
 * snapshot(変更前 DOM とその写像)と新 DOM 値の diff（共通 prefix/suffix）から置換領域を
 * 求めて適用する。同じ文字が隣接する箇所では置換位置が一意に決まらない（結果の文字列は
 * 同じでも、auto-break と manual '\n' のように意味が違う文字へ寄ることがある）ため、
 * 置換領域が分かっている削除は applyReplacement を直接使う（applyIdleEdit）。
 */
export const applyCompositionDiff = (
  snapshot: Pick<IosBaselineSnapshot, 'domValue' | 'manualText' | 'domToManualUtf16'>,
  newDomValue: string,
): AppliedCompositionDiff =>
  applyReplacement(snapshot, newDomValue, diffReplacement(snapshot.domValue, newDomValue));

/** textarea の selection（UTF-16 境界）。start === end で collapsed */
export interface SelectionRange {
  start: number;
  end: number;
}

export interface IdleEditResult {
  /** snapshot.manualText に native 編集を適用した transient manual */
  manualText: string;
  /** 編集後 DOM の selectionStart を manualText の UTF-16 境界へ写像したもの */
  manualCaret: number;
  /** 置換が始まった manual 側の位置（拒否時に caret を戻す基準） */
  replacedManualStart: number;
  /** 編集後 DOM の UTF-16 境界 → manualText の UTF-16 境界（補正後は参考値） */
  domToManualUtf16: number[];
}

/**
 * idle（非 composition）の native 編集を snapshot diff で manual へ写像する。
 * 全プラットフォームの「DOM 差分同期」の核（非 iOS の input/compositionend と
 * iOS coordinator の reconcile が共用）。strip の列位置ヒューリスティックは使わない —
 * 編集後の DOM は canonical ではないので「col===cols の '\n' = auto-break」が成立しない。
 *
 * 自動改行だけが消えた削除の補正: 行頭 Backspace / 行末 Delete を native に任せると
 * 人工改行 '\n' だけが消え、diff 上は manual 不変（= 何も起きない）になる。その場合は
 * 隣接セルの削除として解釈し直す（Backspace 系 = 直前セル、*Forward = 当該セル）。
 * inputType が無い経路（jsdom の素の input 等）では補正しない。
 *
 * `preEditSelection`（編集前の textarea selection。keydown / select で記録したもの）が
 * 分かる場合:
 * - 非 collapsed の削除は「消えた範囲 = selection そのもの」なので diff を使わず selection
 *   から直接写像する。diff（共通 prefix/suffix）は同じ文字が隣接すると置換位置を別の文字へ
 *   寄せる — auto '\n' + manual '\n' の auto 側だけを選択削除すると manual 側を消したと
 *   誤認し、手動改行が本文から静かに消える。
 * - 上の補正は collapsed かつ削除位置と一致する時だけ適用する — 自動改行 '\n' だけを
 *   選択して削除した場合は編集後 DOM が collapsed 削除と区別できず、補正すると選択して
 *   いない隣接セルを消してしまうため。
 * null（不明）なら diff + 従来どおりの補正。
 */
export const applyIdleEdit = (
  snapshot: Pick<IosBaselineSnapshot, 'domValue' | 'manualText' | 'domToManualUtf16'>,
  newDomValue: string,
  domSelectionStart: number,
  inputType: string = '',
  preEditSelection: SelectionRange | null = null,
): IdleEditResult => {
  const selectionDeletion =
    preEditSelection !== null &&
    preEditSelection.start < preEditSelection.end &&
    inputType.startsWith('delete') &&
    newDomValue ===
      snapshot.domValue.slice(0, preEditSelection.start) +
        snapshot.domValue.slice(preEditSelection.end)
      ? {
          start: preEditSelection.start,
          oldEnd: preEditSelection.end,
          newEnd: preEditSelection.start,
        }
      : null;
  const applied = selectionDeletion
    ? applyReplacement(snapshot, newDomValue, selectionDeletion)
    : applyCompositionDiff(snapshot, newDomValue);
  let manualText = applied.manualText;
  const clampedSel = Math.min(Math.max(domSelectionStart, 0), applied.domToManualUtf16.length - 1);
  let manualCaret = Math.min(
    applied.domToManualUtf16[clampedSel] ?? manualText.length,
    manualText.length,
  );

  if (manualText === snapshot.manualText && inputType.startsWith('delete')) {
    const { start, oldEnd, newEnd } = diffReplacement(snapshot.domValue, newDomValue);
    const removedOnlyAutoBreak =
      newEnd === start &&
      oldEnd === start + 1 &&
      snapshot.domValue[start] === '\n' &&
      snapshot.domToManualUtf16[start + 1] === snapshot.domToManualUtf16[start];
    const forward = inputType.endsWith('Forward');
    // collapsed Backspace は '\n' の直後（start+1）、collapsed Delete は '\n' の直前（start）に caret があった
    const caretBeforeEdit = forward ? start : start + 1;
    const wasCollapsedHere =
      preEditSelection === null ||
      (preEditSelection.start === preEditSelection.end &&
        preEditSelection.start === caretBeforeEdit);
    if (removedOnlyAutoBreak && wasCollapsedHere) {
      const deletion = forward
        ? deleteCellAtUtf16(manualText, manualCaret)
        : deleteCellBeforeUtf16(manualText, manualCaret);
      if (deletion) {
        manualText = deletion.text;
        manualCaret = deletion.caret;
      }
    }
  }

  return {
    manualText,
    manualCaret,
    replacedManualStart: applied.replacedManualStart,
    domToManualUtf16: applied.domToManualUtf16,
  };
};

/**
 * 54 セル制約への正規化（既存 sanitize イディオム: strip(wrap(manual)) の収束）。
 * wrapAndMap は「手動改行で行数超過」した分だけを截断するため、この収束で
 * グリッドに収まる manual が得られる。composition 中には呼ばず、安全点でのみ使う。
 */
export const sanitizeManualToGrid = (
  manualText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): string => {
  let current = manualText;
  // 通常 1〜2 回で収束する。無限ループ保険として上限を置く。
  for (let i = 0; i < 4; i++) {
    const next = stripAutoBreaksFromRendered(wrapAndMap(current, cols, rows).renderedText, cols);
    if (next === current) break;
    current = next;
  }
  return current;
};

/**
 * 54 セル（cols×rows）に収まるよう manual を code point 走査で截断する。
 *
 * - 手動改行は「その行の残りセル」を消費する（行頭の改行は 1 行 = cols セル）
 * - wrapAndMap は連続文字を截断しない（最終行に溜め込む）ため、iOS で native
 *   maxLength を除去した後のセル上限はこの関数が安全点（reconcile / idle 編集）で担う
 * - 截断はセル・セグメント境界（segmentGraphemesForGrid）で行う — サロゲートペアや
 *   VS16 付き絵文字（🖼️等）を分断しない。ZWJ 連結絵文字の 1 セル保証は対象外
 */
export const truncateManualToGrid = (
  manualText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): string => {
  const totalCells = cols * rows;
  let cells = 0;
  let col = 0;
  let utf16End = 0;

  for (const ch of segmentGraphemesForGrid(manualText)) {
    if (ch === '\n') {
      // 改行は行の残り（行頭なら丸ごと 1 行）を消費して次の行頭へ
      const consumed = col === 0 ? cols : cols - col;
      if (cells + consumed >= totalCells) {
        break; // 最終行での改行はそれ以降を置けないため改行ごと切る
      }
      cells += consumed;
      col = 0;
      utf16End += 1;
      continue;
    }
    if (cells + 1 > totalCells) {
      break;
    }
    cells += 1;
    col += 1;
    if (col === cols) {
      col = 0;
    }
    utf16End += ch.length;
  }

  return manualText.slice(0, utf16End);
};

/** 安全点での正規化 + セル上限の一括適用（reconcile / idle 編集経路用） */
/**
 * UTF-16 単位の上限へセグメント境界で截断する。
 *
 * /api/signature・/api/signals のテキスト上限（`text.length <= 54`）は UTF-16 単位
 * のため、セル数だけで clamp すると結合絵文字（❤️ = 1 セル 2 units 等）を含む
 * テキストがサーバーに弾かれる（mint 時 400）。クライアントはサーバーが受理しない
 * テキストを作らない。BMP のみのテキストでは cells == units なので恒等。
 *
 * 注: デプロイ済みコントラクト（変更不可）は UTF-8 code point ≤ 54 を enforce する
 * （GeoRelationalNFT._setText）。units ≥ code points が常に成り立つため、この
 * units 上限は API とコントラクトの両制約を同時に満たす安全側の截断になる。
 * 帰結として絵文字を含むテキストは 54 セルに届く前に上限へ達する — 意図した仕様
 * （使えないマスの可視化は Issue #294）。
 */
export const truncateManualToUtf16Units = (text: string, maxUnits: number): string => {
  if (text.length <= maxUnits) return text;
  let out = '';
  for (const seg of segmentGraphemesForGrid(text)) {
    if (out.length + seg.length > maxUnits) break;
    out += seg;
  }
  return out;
};

/**
 * 安全点で適用する最終 clamp: 行構造の正規化 + 54 セル截断 + 54 UTF-16 units 截断
 * （units 上限はサーバー/API のテキスト制限。cols*rows = totalCells = 54 と同数）。
 */
export const clampManualToGrid = (
  manualText: string,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): string =>
  truncateManualToUtf16Units(
    truncateManualToGrid(sanitizeManualToGrid(manualText, cols, rows), cols, rows),
    cols * rows,
  );

export interface DomEditResult {
  /** 確定 manual（上限適用後） */
  manual: string;
  /** rendered(manual) — textarea に書き戻す canonical 値 */
  renderedText: string;
  /** renderedText 上の caret（UTF-16 境界） */
  renderedCaret: number;
}

/**
 * 非 iOS の安全点（input / compositionend）用: 「編集前 manual = canonical DOM」を
 * baseline に native 編集を写像し、行数上限は拒否・セル/units 上限は截断して、
 * 書き戻す rendered と caret を返す。
 *
 * 前提: 編集前の DOM が rendered(prevManual) と一致していること（W1 がシードする）。
 * 一致していない DOM（例: 未シードの空 textarea）は全文置換と解釈される。
 *
 * 行数超過（手動改行 > rows-1）は W5 と同じく編集全体を拒否して prevManual を返す —
 * clamp に任せると最終行以降が截断され、入力した末尾が消えるため。
 */
export const applyDomEdit = (
  prevManual: string,
  domValue: string,
  domSelectionStart: number,
  inputType: string = '',
  preEditSelection: SelectionRange | null = null,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): DomEditResult => {
  const snapshot = createBaselineSnapshot(prevManual, cols, rows);
  const edit = applyIdleEdit(snapshot, domValue, domSelectionStart, inputType, preEditSelection);

  let manual: string;
  let manualCaret: number;
  if (countNewlines(edit.manualText) > rows - 1) {
    manual = prevManual;
    manualCaret = Math.min(edit.replacedManualStart, prevManual.length);
  } else {
    manual = clampManualToGrid(edit.manualText, cols, rows);
    manualCaret = Math.min(edit.manualCaret, manual.length);
  }

  const maps = buildIosWrapMapsUtf16(manual, cols, rows);
  return {
    manual,
    renderedText: maps.renderedText,
    renderedCaret: maps.manualToRenderedUtf16[manualCaret] ?? maps.renderedText.length,
  };
};

/**
 * Route B の変換中 caret 用: 「現在 DOM の selection 境界 → 正規化 rendered の境界」の合成写像。
 * domSel → (applied.domToManualUtf16) → manual 境界 → (buildIosWrapMapsUtf16) → rendered 境界。
 */
export const mapDomSelectionToRenderedUtf16 = (
  applied: Pick<AppliedCompositionDiff, 'manualText' | 'domToManualUtf16'>,
  domSelection: number,
  cols: number = GENKOUYOUSHI_GRID.cols,
  rows: number = GENKOUYOUSHI_GRID.rows,
): { renderedText: string; renderedSelection: number } => {
  const maps = buildIosWrapMapsUtf16(applied.manualText, cols, rows);
  const clampedSel = Math.min(Math.max(domSelection, 0), applied.domToManualUtf16.length - 1);
  const manualBoundary = Math.min(
    applied.domToManualUtf16[clampedSel] ?? applied.manualText.length,
    applied.manualText.length,
  );
  const renderedSelection = maps.manualToRenderedUtf16[manualBoundary] ?? maps.renderedText.length;
  return { renderedText: maps.renderedText, renderedSelection };
};
