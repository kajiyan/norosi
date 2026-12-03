#!/usr/bin/env node
// Prints a Markdown review sheet (key | English | 日本語) for the given namespaces, for
// translation PRs: `pnpm --filter @geo-nft/frontend i18n:sheet Shell Common`.
// With no arguments, prints every namespace.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MESSAGES = join(dirname(fileURLToPath(import.meta.url)), '../src/i18n/messages');
const load = (locale, namespace) =>
  JSON.parse(readFileSync(join(MESSAGES, locale, `${namespace}.json`), 'utf8'));

function flatten(tree, prefix = '') {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' ? [[prefix + key, value]] : flatten(value, `${prefix}${key}.`),
  );
}

const cell = (text) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
const all = readdirSync(join(MESSAGES, 'en'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.slice(0, -5));
const namespaces = process.argv.length > 2 ? process.argv.slice(2) : all;

for (const namespace of namespaces) {
  const ja = new Map(flatten(load('ja', namespace)));
  const rows = flatten(load('en', namespace));
  if (rows.length === 0) continue;
  console.log(`### ${namespace}\n\n| key | English | 日本語 |\n| --- | --- | --- |`);
  for (const [key, en] of rows) {
    console.log(`| \`${key}\` | ${cell(en)} | ${cell(ja.get(key) ?? '（なし）')} |`);
  }
  console.log('');
}
