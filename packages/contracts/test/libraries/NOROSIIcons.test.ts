import fs from 'fs';
import path from 'path';
import { expect } from 'chai';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const opentype = require('opentype.js');
import { ethers } from 'hardhat';
import { ICON_COUNT, iconPathsFromFont, renderSolidity } from '../../scripts/generate-icons';
import { assertWellFormedXml } from '../helpers/xml';

/**
 * Issue #426: V1's icon font was a hand-pasted base64 string that differed from
 * the font file by two characters, and the old test only checked "roughly the
 * right length". These tests compare the on-chain data with the font file
 * itself, so a hand edit or a stale generated file cannot pass.
 */
describe('NOROSIIcons', function () {
  const fromFont = iconPathsFromFont();

  it('derives one path per weather icon (colorIndex 0-12) from the font', function () {
    expect(fromFont).to.have.length(ICON_COUNT);
    expect(ICON_COUNT).to.equal(13);
    for (const d of fromFont) {
      expect(d.length).to.be.greaterThan(100);
      expect(d).to.match(/^M-?\d+[ -]\d+/);
    }
    // All 13 outlines are distinct icons.
    expect(new Set(fromFont).size).to.equal(ICON_COUNT);
  });

  it('checked-in NOROSIIcons.sol is exactly what the generator produces from the font', function () {
    const onDisk = fs.readFileSync(
      path.join(__dirname, '..', '..', 'contracts', 'libraries', 'NOROSIIcons.sol'),
      'utf8',
    );
    expect(onDisk).to.equal(renderSolidity(fromFont));
  });

  it('deployed contract returns the font outlines for 0-12 and "" otherwise', async function () {
    const icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    await icons.waitForDeployment();

    for (let i = 0; i < ICON_COUNT; i++) {
      expect(await icons.iconPath(i), `colorIndex ${i}`).to.equal(fromFont[i]);
    }
    expect(await icons.iconPath(13)).to.equal(''); // fallback colour: no icon by design
    expect(await icons.iconPath(14)).to.equal('');
    expect(await icons.iconPath(ethers.MaxUint256)).to.equal('');
  });

  /**
   * Independent of the generator: a minimal SVG path reader (absolute M; relative
   * h / v / l / c; z returns to the subpath start) turns the CONTRACT's string back
   * into absolute coordinates, which must equal the outline opentype.js reads from
   * the font. A wrong relative offset or a wrong `z` reset in generate-icons.ts
   * would pass the comparisons above (same code on both sides) but not this one.
   */
  it('contract path data, read back per the SVG spec, equals the font outline', async function () {
    const icons = await (await ethers.getContractFactory('NOROSIIcons')).deploy();
    await icons.waitForDeployment();
    const buf = fs.readFileSync(path.join(__dirname, '..', '..', 'fonts', 'Norosi-Regular.otf'));
    const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

    for (let i = 0; i < ICON_COUNT; i++) {
      const d: string = await icons.iconPath(i);
      const absolute: string[] = [];
      let x = 0;
      let y = 0;
      let startX = 0;
      let startY = 0;
      for (const [, cmd, argText] of d.matchAll(/([MhvlczZ])([^MhvlczZ]*)/g)) {
        const a = (argText.match(/-?[0-9]+/g) ?? []).map(Number);
        if (cmd === 'M') {
          expect(a).to.have.length(2);
          [x, y] = a;
          [startX, startY] = a;
          absolute.push(`M ${x} ${y}`);
        } else if (cmd === 'h') {
          expect(a).to.have.length(1);
          x += a[0];
          absolute.push(`L ${x} ${y}`);
        } else if (cmd === 'v') {
          expect(a).to.have.length(1);
          y += a[0];
          absolute.push(`L ${x} ${y}`);
        } else if (cmd === 'l') {
          expect(a).to.have.length(2);
          x += a[0];
          y += a[1];
          absolute.push(`L ${x} ${y}`);
        } else if (cmd === 'c') {
          expect(a).to.have.length(6);
          absolute.push(
            `C ${x + a[0]} ${y + a[1]} ${x + a[2]} ${y + a[3]} ${x + a[4]} ${y + a[5]}`,
          );
          x += a[4];
          y += a[5];
        } else {
          expect(a).to.have.length(0);
          x = startX;
          y = startY;
          absolute.push('Z');
        }
      }

      const glyph = font.charToGlyph(String.fromCodePoint(0xe900 + i));
      const expected = (
        glyph.path.commands as Array<Record<string, number> & { type: string }>
      ).map((c) =>
        c.type === 'Z'
          ? 'Z'
          : c.type === 'C'
            ? `C ${c.x1} ${c.y1} ${c.x2} ${c.y2} ${c.x} ${c.y}`
            : `${c.type} ${c.x} ${c.y}`,
      );
      expect(absolute, `colorIndex ${i}`).to.deep.equal(expected);
    }
  });

  it('every path is usable as an SVG path attribute', function () {
    for (const d of fromFont) {
      expect(d).to.match(/^[MhvlczZ0-9 -]+$/); // no quotes / markup → safe inside d="…"
      assertWellFormedXml(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`);
    }
  });
});
