#!/usr/bin/env node
// Generate the OG-image font payload bundled into the @geo-nft/frontend server
// build (Issue #184). Run MANUALLY when the font set changes — NOT in CI/build.
//
//   node scripts/og-fonts/build-embedded-fonts.mjs
//
// Why embedded base64 (not next.config outputFileTracingIncludes):
//   @resvg/resvg-js 2.6.2 (native) ignores SVG @font-face and has no fontBuffers
//   API, so it needs real .otf files on disk passed via `fontFiles`. The deploy
//   build is Turbopack + OpenNext (standalone), and Next 16.2.7 only applies
//   `outputFileTracingIncludes` in the webpack trace path (gated `!== Turbopack`),
//   so a traced font would be silently dropped. Putting the bytes in the JS module
//   graph (this JSON, imported by og-fonts.ts) is bundler-agnostic and guaranteed.
//
// Output (committed):
//   packages/frontend/src/lib/og/fonts.embedded.json  [{ name, base64 }]   (large)
//   packages/frontend/src/lib/og/fonts.meta.json       { NOTO_FAMILY, fonts:[{name,family,sha256,byteLength}] }
//
// Correctness is anchored on the sha256 assertions below, which pin the exact
// bytes whose name-table family + (Norosi) PUA glyphs were verified with
// fontTools (see SOURCES.md). A font swap flips the sha and fails fast.

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Verified family for the Noto faces (fontTools nameID 1, both weights). resvg
// `defaultFontFamily` must equal this; do not hardcode elsewhere.
const NOTO_FAMILY = 'Noto Sans JP';

const NOTO_TAG = 'Sans2.004';
const NOTO_BASE = `https://raw.githubusercontent.com/notofonts/noto-cjk/${NOTO_TAG}/Sans/SubsetOTF/JP`;

/** @type {{name:string,family:string,sha256:string,url?:string,path?:string}[]} */
const FONTS = [
  {
    name: 'NotoSansJP-Regular.otf',
    family: NOTO_FAMILY,
    sha256: 'dff723ba59d57d136764a04b9b2d03205544f7cd785a711442d6d2d085ac5073',
    url: `${NOTO_BASE}/NotoSansJP-Regular.otf`,
  },
  {
    name: 'NotoSansJP-Bold.otf',
    family: NOTO_FAMILY,
    sha256: '1b0edfb500b73a4fa8a4fcaae1bbbd403994e08e73e3e0da37e70d3853f42c5f',
    url: `${NOTO_BASE}/NotoSansJP-Bold.otf`,
  },
  {
    // Already committed in the repo; family 'Norosi', PUA U+E900..E90C (13 glyphs).
    name: 'Norosi-Regular.otf',
    family: 'Norosi',
    sha256: '37cc9db7772fb0cee91422d3cc27a4f266811b23e3d94435cd1fd43c85e08459',
    path: 'packages/contracts/fonts/Norosi-Regular.otf',
  },
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// resvg/fontdb accepts raw SFNT only: OTTO (CFF) or 0x00010000 (TrueType).
function assertSfnt(name, buf) {
  const magic = buf.subarray(0, 4);
  const isOtto = magic.toString('latin1') === 'OTTO';
  const isTtf = magic[0] === 0x00 && magic[1] === 0x01 && magic[2] === 0x00 && magic[3] === 0x00;
  if (!isOtto && !isTtf) {
    throw new Error(
      `${name}: not a raw OTF/TTF (magic ${magic.toString('hex')}). woff/woff2 are rejected by resvg.`,
    );
  }
}

async function loadBytes(font) {
  if (font.path) return readFile(join(ROOT, font.path));
  const res = await fetch(font.url);
  if (!res.ok) throw new Error(`${font.name}: download failed ${res.status} ${font.url}`);
  return Buffer.from(await res.arrayBuffer());
}

const embedded = [];
const meta = { NOTO_FAMILY, fonts: [] };

for (const font of FONTS) {
  const buf = await loadBytes(font);
  const got = sha256(buf);
  if (got !== font.sha256) {
    throw new Error(
      `${font.name}: sha256 mismatch.\n  expected ${font.sha256}\n  got      ${got}\nFont changed — re-verify family/glyphs with fontTools and update SOURCES.md before bumping the sha.`,
    );
  }
  assertSfnt(font.name, buf);
  embedded.push({ name: font.name, base64: buf.toString('base64') });
  meta.fonts.push({ name: font.name, family: font.family, sha256: got, byteLength: buf.length });
  console.log(`ok  ${font.name}  ${buf.length} bytes  family=${font.family}`);
}

const OUT_DIR = join(ROOT, 'packages/frontend/src/lib/og');
await writeFile(join(OUT_DIR, 'fonts.embedded.json'), JSON.stringify(embedded) + '\n');
await writeFile(join(OUT_DIR, 'fonts.meta.json'), JSON.stringify(meta, null, 2) + '\n');
console.log(
  `\nwrote fonts.embedded.json (${embedded.length} fonts) + fonts.meta.json (NOTO_FAMILY=${JSON.stringify(NOTO_FAMILY)})`,
);
