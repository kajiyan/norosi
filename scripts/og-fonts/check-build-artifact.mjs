#!/usr/bin/env node
// CI/deploy guard (Issue #184): confirm the lazily-imported font payload actually
// landed in the built server bundle. og-fonts.ts loads fonts.embedded.json via a
// dynamic `import()`; if a bundler/packaging change ever dropped that chunk, the OG
// route would render tofu only at runtime. This greps the build output for a unique
// marker from the embedded base64 and fails if absent.
//
// Checks every build root that exists, so the SAME script validates both:
//   - packages/frontend/.next/server     (after `pnpm frontend:build` — CI)
//   - packages/frontend/.open-next        (after `sst deploy` / OpenNext packaging —
//                                          the actual Lambda artifact; deploy workflow)
// The marker is a `/`- and `+`-free [A-Za-z0-9]{48,} run so bundler `\/` escaping
// cannot cause a false miss.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EMBEDDED = join(ROOT, 'packages/frontend/src/lib/og/fonts.embedded.json');

const CANDIDATE_ROOTS = [
  join(ROOT, 'packages/frontend/.next/server'),
  join(ROOT, 'packages/frontend/.open-next'),
];

// Pick a stable, `/`- and `+`-free marker from the first font's base64.
function pickMarker() {
  const fonts = JSON.parse(readFileSync(EMBEDDED, 'utf8'));
  const b64 = fonts?.[0]?.base64;
  if (!b64) throw new Error('fonts.embedded.json has no base64 content');
  const runs = b64.match(/[A-Za-z0-9]{48,}/g);
  if (!runs || !runs.length) throw new Error('could not derive a /+-free marker from base64');
  // A run from the middle of the longest match avoids font header bytes.
  return runs.sort((a, b) => b.length - a.length)[0].slice(8, 56);
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const p = join(dir, name);
    if (isDir(p)) yield* walk(p);
    else yield p;
  }
}

function containsMarker(root, marker) {
  for (const file of walk(root)) {
    let content;
    try {
      content = readFileSync(file, 'latin1');
    } catch {
      continue;
    }
    if (content.includes(marker)) return file;
  }
  return null;
}

const existing = CANDIDATE_ROOTS.filter(isDir);
if (existing.length === 0) {
  console.error('check-build-artifact: FAIL — no build output found (.next/server or .open-next).');
  console.error('  Run `pnpm frontend:build` (CI) or `sst deploy` (deploy) first.');
  process.exit(1);
}

const marker = pickMarker();
const missing = [];
const hits = [];
for (const root of existing) {
  const hit = containsMarker(root, marker);
  if (hit) hits.push(relative(ROOT, hit));
  else missing.push(relative(ROOT, root));
}

if (missing.length) {
  console.error('check-build-artifact: FAIL — embedded font marker not found in:');
  for (const m of missing) console.error(`  - ${m}`);
  console.error('  The fonts.embedded.json dynamic-import chunk was not bundled; OG fonts');
  console.error('  would be missing at runtime.');
  process.exit(1);
}

console.log('check-build-artifact: OK — font payload present in build output:');
for (const h of hits) console.log(`  - ${h}`);
