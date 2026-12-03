/**
 * Generates contracts/libraries/NOROSIIcons.sol from fonts/Norosi-Regular.otf.
 *
 * The weather icon used to be drawn as a glyph of an embedded WOFF2 font whose
 * hand-pasted base64 was corrupted (Issue #426). V2 draws the same outlines as
 * an SVG <path>, so nothing has to be decoded by the viewer. The path data is
 * never typed by hand: this script derives it from the font, and
 * test/libraries/NOROSIIcons.test.ts re-derives it and compares it with what
 * the compiled contract returns.
 *
 *   cd packages/contracts && pnpm generate:icons
 */
import fs from 'fs';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const opentype = require('opentype.js');

const FONT_PATH = path.join(__dirname, '..', 'fonts', 'Norosi-Regular.otf');
const OUT_PATH = path.join(__dirname, '..', 'contracts', 'libraries', 'NOROSIIcons.sol');

/** colorIndex 0..12 ↔ U+E900..U+E90C. colorIndex 13 (fallback) has no icon by design. */
export const ICON_COUNT = 13;
const FIRST_CODEPOINT = 0xe900;
/** Glyph coordinates are in font units; Fumi.sol scales by ICON_FONT_SIZE / UNITS_PER_EM. */
export const UNITS_PER_EM = 1000;

type Cmd = {
  type: 'M' | 'L' | 'C' | 'Q' | 'Z';
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
};

function int(v: number | undefined, what: string): number {
  if (v === undefined || Math.abs(v - Math.round(v)) > 1e-9) {
    throw new Error(
      `[generate-icons] non-integer glyph coordinate (${what}=${v}); refusing to round`,
    );
  }
  return Math.round(v);
}

/** Join numbers the way SVG allows: a minus sign is its own separator. */
function nums(values: number[]): string {
  return values.map((v, i) => (i > 0 && v >= 0 ? ' ' : '') + v).join('');
}

/**
 * Serialises glyph outlines as SVG path data in font units (y up), using
 * relative commands after each subpath's absolute `M`. Integers only.
 */
export function toPathData(commands: Cmd[]): string {
  let out = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (const c of commands) {
    switch (c.type) {
      case 'M': {
        cx = sx = int(c.x, 'x');
        cy = sy = int(c.y, 'y');
        out += 'M' + nums([cx, cy]);
        break;
      }
      case 'L': {
        const x = int(c.x, 'x');
        const y = int(c.y, 'y');
        if (y === cy) out += 'h' + nums([x - cx]);
        else if (x === cx) out += 'v' + nums([y - cy]);
        else out += 'l' + nums([x - cx, y - cy]);
        cx = x;
        cy = y;
        break;
      }
      case 'C': {
        const x = int(c.x, 'x');
        const y = int(c.y, 'y');
        out +=
          'c' +
          nums([
            int(c.x1, 'x1') - cx,
            int(c.y1, 'y1') - cy,
            int(c.x2, 'x2') - cx,
            int(c.y2, 'y2') - cy,
            x - cx,
            y - cy,
          ]);
        cx = x;
        cy = y;
        break;
      }
      case 'Z': {
        out += 'z';
        cx = sx;
        cy = sy;
        break;
      }
      default:
        throw new Error(
          `[generate-icons] unsupported path command '${c.type}' (expected CFF outlines)`,
        );
    }
  }
  return out;
}

/** Path data for colorIndex 0..12, straight from the font file. */
export function iconPathsFromFont(fontPath: string = FONT_PATH): string[] {
  const buf = fs.readFileSync(fontPath);
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (font.unitsPerEm !== UNITS_PER_EM) {
    throw new Error(
      `[generate-icons] unitsPerEm is ${font.unitsPerEm}, Fumi.sol assumes ${UNITS_PER_EM}`,
    );
  }
  const paths: string[] = [];
  for (let i = 0; i < ICON_COUNT; i++) {
    const glyph = font.charToGlyph(String.fromCodePoint(FIRST_CODEPOINT + i));
    if (!glyph || glyph.index === 0) {
      throw new Error(
        `[generate-icons] font has no glyph for U+${(FIRST_CODEPOINT + i).toString(16)}`,
      );
    }
    const d = toPathData(glyph.path.commands as Cmd[]);
    if (!/^[MhvlczZ0-9 -]+$/.test(d))
      throw new Error('[generate-icons] unexpected character in path data');
    paths.push(d);
  }
  return paths;
}

// Writes NOROSIIcons.sol, which is never edited by hand: run `pnpm generate:icons`, and
// test/libraries/NOROSIIcons.test.ts fails if the file and the font disagree. Its source is
// published on-chain with the contract, so the text below stays timeless NatSpec (no issue
// numbers, paths or history).
export function renderSolidity(paths: string[]): string {
  const branches = paths.map((d, i) => `        if (colorIndex == ${i}) return "${d}";`).join('\n');
  return `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title NOROSIIcons
 * @notice Outlines of the NOROSI weather icons as SVG path data.
 * @dev The outline for colorIndex i is glyph U+E900 + i of the NOROSI typeface.
 *
 *      Coordinates are integer font units (${UNITS_PER_EM} per em, y axis pointing up). The caller
 *      places a glyph with \`transform="matrix(s 0 0 -s x y)"\` where s = fontSize / ${UNITS_PER_EM}
 *      and (x, y) is the text origin on the baseline.
 */
contract NOROSIIcons {
    /// @notice SVG path data for a weather icon.
    /// @param colorIndex Weather/color index. 0–12 have an icon; anything else returns "".
    /// @return Path data (\`d\` attribute), or an empty string when there is no icon.
    // solhint-disable max-line-length
    // prettier-ignore
    function iconPath(uint256 colorIndex) external pure returns (string memory) {
${branches}
        return "";
    }
    // solhint-enable max-line-length
}
`;
}

if (require.main === module) {
  const paths = iconPathsFromFont();
  fs.writeFileSync(OUT_PATH, renderSolidity(paths));
  const total = paths.reduce((n, d) => n + d.length, 0);
  console.log(`[generate-icons] wrote ${path.relative(process.cwd(), OUT_PATH)}`);
  console.log(
    `[generate-icons] ${paths.length} icons, ${total} bytes of path data, largest ${Math.max(...paths.map((d) => d.length))}`,
  );
}
