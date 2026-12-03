#!/usr/bin/env node
// CI guard (i18n spike): confirm the Next 16 proxy (src/proxy.ts) is in the build and
// in the OpenNext server function that SST deploys. A proxy that builds but is not
// packaged only shows up at runtime as a 500 on every page, and OpenNext swallows
// per-file copy errors, so check each traced file instead of trusting the build.
//
// Run after `pnpm frontend:build` and the OpenNext build (packages/frontend/.open-next).

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = join(ROOT, 'packages/frontend');
const SERVER = join(FRONTEND, '.next/server');
const FUNCTION = join(FRONTEND, '.open-next/server-functions/default');

const failures = [];
const check = (ok, message) => ok || failures.push(message);

const middleware = join(SERVER, 'middleware.js');
const nft = `${middleware}.nft.json`;
check(existsSync(middleware), `missing ${relative(ROOT, middleware)}`);
check(existsSync(nft), `missing ${relative(ROOT, nft)}`);

const manifest = JSON.parse(readFileSync(join(SERVER, 'functions-config-manifest.json'), 'utf8'));
check(manifest.functions?.['/_middleware'], 'functions-config-manifest.json has no /_middleware');

// Every traced file inside .next must be in the Lambda bundle at the same repo path.
if (existsSync(nft)) {
  const traced = JSON.parse(readFileSync(nft, 'utf8')).files ?? [];
  const inNext = [middleware, ...traced.map((file) => resolve(SERVER, file))].filter((file) =>
    file.startsWith(join(FRONTEND, '.next') + '/'),
  );
  for (const file of inNext) {
    const packaged = join(FUNCTION, relative(ROOT, file));
    check(existsSync(packaged), `not packaged: ${relative(ROOT, packaged)}`);
  }
  console.log(`proxy: ${inNext.length} traced .next files checked in the server function`);
}

// next-intl hard-depends on native build tooling it never loads at runtime; it must not
// be traced into the Lambda (~22 MB of binaries).
const natives = execFileSync('find', [
  FUNCTION,
  '-path',
  '*@swc+core*',
  '-o',
  '-path',
  '*@parcel+watcher*',
  '-o',
  '-path',
  '*next-intl-swc-plugin-extractor*',
])
  .toString()
  .trim();
check(!natives, `native build tooling packaged:\n${natives.split('\n').slice(0, 5).join('\n')}`);

console.log(`server function size: ${execFileSync('du', ['-sh', FUNCTION]).toString().trim()}`);

if (failures.length) {
  console.error(`Proxy artifact check failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('Proxy artifact check passed.');
