#!/usr/bin/env node
// CI guard (i18n): boot the production build and render a few pages, so a failure that
// only happens at request time (proxy, next-intl config alias, missing messages, the
// [locale] root layout) is caught before merge instead of on stg. Also fails if a page
// under [locale] became static: CloudFront would cache it at its unprefixed URL and the
// proxy would never see the request again.
//
// Run after `pnpm frontend:build` with the same env.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages/frontend');
const PORT = 3100;
const BASE = `http://localhost:${PORT}`;

// Japanese is the default (unprefixed); English lives under /en. fetch() sends no Fetch
// Metadata and Accept: */*, so the proxy's language detection leaves these alone.
const PAGES = [
  ['/', 'ja'],
  ['/privacy', 'ja'],
  ['/collection', 'ja'],
  ['/@35.6789,139.7654,16z', 'ja'],
  ['/en', 'en'],
  ['/en/privacy', 'en'],
];

// Redirects the proxy owns: an English browser's outside page load goes to /en, and a
// /ja/… link drops the default locale's prefix.
const PAGE_LOAD = { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
const REDIRECTS = [
  ['/', { ...PAGE_LOAD, 'accept-language': 'en-US,en;q=0.9' }, '/en'],
  ['/privacy', { ...PAGE_LOAD, 'accept-language': 'zh-CN' }, '/en/privacy'],
  ['/ja/privacy', {}, '/privacy'],
];

const failures = [];

const prerendered = Object.keys(
  JSON.parse(readFileSync(join(FRONTEND, '.next/prerender-manifest.json'), 'utf8')).routes,
);
const staticPages = prerendered.filter((route) => /^\/(?:\[locale\]|en|ja)(?:\/|$)/.test(route));
if (staticPages.length) failures.push(`static pages under [locale]: ${staticPages.join(', ')}`);

const server = spawn('npx', ['next', 'start', '-p', String(PORT)], {
  cwd: FRONTEND,
  stdio: ['ignore', 'inherit', 'inherit'],
});

try {
  await waitForServer();
  for (const [path, lang] of PAGES) {
    const response = await fetch(BASE + path, { redirect: 'manual' });
    const html = await response.text();
    if (response.status !== 200) failures.push(`${path}: HTTP ${response.status}`);
    else if (!html.includes(`<html lang="${lang}"`))
      failures.push(`${path}: no <html lang="${lang}">`);
  }
  for (const [path, headers, target] of REDIRECTS) {
    const response = await fetch(BASE + path, { headers, redirect: 'manual' });
    const location = response.headers.get('location');
    const landed = location && new URL(location, BASE).pathname;
    if (![307, 308].includes(response.status) || landed !== target)
      failures.push(
        `${path}: expected a redirect to ${target}, got ${response.status} ${location}`,
      );
  }
} finally {
  server.kill();
}

if (failures.length) {
  console.error(`next start check failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(
  `next start check passed (${PAGES.length} pages, ${REDIRECTS.length} redirects, no static [locale] pages).`,
);

async function waitForServer() {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      await fetch(`${BASE}/api/config`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error('next start did not come up within 60 s');
}
