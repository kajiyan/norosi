import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GENKOUYOUSHI_GRID } from '@/components/features/Genkouyoushi/constants';
import { truncateManualToGrid } from '../genkouyoushiIosText';
import { segmentGraphemesForGrid, wrapAndMap } from '../genkouyoushiText';

/**
 * The manuscript paper in the app and the on-chain image must put the same character in the
 * same cell. Both sides are held to ONE table, packages/contracts/test/fixtures/
 * grid-layout-vectors.json: this file checks the app, and
 * packages/contracts/test/Renderer.test.ts ("message layout on the 9×6 grid") checks the
 * image. `·` is a blank cell; trailing blanks are trimmed.
 *
 * VS16 and skin tones share the cell of the character before them on both sides. A ZWJ
 * sequence (family emoji) is one code point per cell on both sides — Issue #301.
 */
const VECTORS: { label: string; message: string; cells: string }[] = JSON.parse(
  readFileSync(
    join(__dirname, '../../../../contracts/test/fixtures/grid-layout-vectors.json'),
    'utf8',
  ),
).vectors;

/** What Genkouyoushi.tsx puts in its 54 cells for a message (same steps as the component). */
function appCells(message: string): string {
  const { cols, rows } = GENKOUYOUSHI_GRID;
  // The input layer normalises CRLF / CR to LF and clamps the text to the grid before minting.
  // Every message in the shared table fits the grid, so the clamp must leave it alone.
  const normalised = message.replace(/\r\n?/g, '\n');
  const manual = truncateManualToGrid(normalised, cols, rows);
  expect(manual).toBe(normalised);
  const lines = wrapAndMap(manual, cols, rows).renderedText.split('\n');
  const cells: string[] = [];
  for (let row = 0; row < rows; row++) {
    const graphemes = segmentGraphemesForGrid(lines[row] ?? '');
    for (let col = 0; col < cols; col++) cells.push(graphemes[col] ?? '');
  }
  // A space or tab is an empty cell. A modifier (VS16, a skin tone) that follows one sits in
  // that cell, and the image draws it there too.
  return cells
    .map((c) => c.replace(/^[ \t]/, '') || '·')
    .join('')
    .replace(/·+$/, '');
}

describe('manuscript grid: app layout matches the on-chain image layout', () => {
  it('the shared table is not empty', () => {
    expect(VECTORS.length).toBeGreaterThan(10);
  });

  it.each(VECTORS)('$label', ({ message, cells }) => {
    expect(appCells(message)).toBe(cells);
  });
});
