#!/usr/bin/env node
// CI guard (Issue #184): verify the committed OG font payload is well-formed.
// Decodes packages/frontend/src/lib/og/fonts.embedded.json and asserts, against
// fonts.meta.json, that every face is a raw OTF/TTF (resvg rejects woff/woff2) and
// matches the pinned sha256 + byteLength. Fails fast so a corrupt/stale regeneration
// is caught before deploy. Pure Node (reads .json via fs) — engine: node >=18.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OG = join(ROOT, 'packages/frontend/src/lib/og');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const meta = readJson(join(OG, 'fonts.meta.json'));
const embedded = readJson(join(OG, 'fonts.embedded.json'));

const errors = [];
const fail = (m) => errors.push(m);

if (typeof meta.NOTO_FAMILY !== 'string' || !meta.NOTO_FAMILY) fail('meta.NOTO_FAMILY missing');
if (!Array.isArray(meta.fonts) || meta.fonts.length !== 3)
  fail(`meta.fonts must list 3 faces (got ${meta.fonts?.length})`);
if (!Array.isArray(embedded) || embedded.length !== 3)
  fail(`fonts.embedded.json must list 3 faces (got ${embedded?.length})`);

const isSfnt = (buf) => {
  const m = buf.subarray(0, 4);
  return (
    m.toString('latin1') === 'OTTO' ||
    (m[0] === 0x00 && m[1] === 0x01 && m[2] === 0x00 && m[3] === 0x00)
  );
};

for (const f of meta.fonts ?? []) {
  const src = embedded.find((e) => e?.name === f.name);
  if (!src) {
    fail(`${f.name}: absent from fonts.embedded.json`);
    continue;
  }
  let buf;
  try {
    buf = Buffer.from(src.base64, 'base64');
  } catch {
    fail(`${f.name}: base64 decode failed`);
    continue;
  }
  if (!isSfnt(buf)) fail(`${f.name}: not raw OTF/TTF (woff/woff2 rejected by resvg)`);
  if (buf.length !== f.byteLength)
    fail(`${f.name}: byteLength ${buf.length} != meta ${f.byteLength}`);
  const got = sha256(buf);
  if (got !== f.sha256) fail(`${f.name}: sha256 ${got} != meta ${f.sha256}`);
}

if (errors.length) {
  console.error('check-embedded-fonts: FAIL');
  for (const e of errors) console.error('  - ' + e);
  console.error('Regenerate with: node scripts/og-fonts/build-embedded-fonts.mjs');
  process.exit(1);
}
console.log(`check-embedded-fonts: OK (3 faces, NOTO_FAMILY=${JSON.stringify(meta.NOTO_FAMILY)})`);
