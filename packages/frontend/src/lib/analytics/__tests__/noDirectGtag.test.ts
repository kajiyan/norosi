import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Regression guard (Issue #156 PR-B): no application call site may bypass the
 * central tracker with a direct `gtag()` call. A direct call skips the
 * production allowlist/sanitizers entirely (MapErrorBoundary used to send raw
 * Error messages that way). All analytics must flow through tracker.track().
 */
const SRC_ROOT = resolve(__dirname, '../../..');

// A real invocation, not the word in prose: `gtag(` optionally reached via
// `window.gtag(` / `.gtag(`. Comments mentioning gtag() in text are matched
// too — keep such prose commentless of the call form or list the file here.
const DIRECT_GTAG_CALL = /\bgtag\s*\(/;

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '__tests__') continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(entry)) acc.push(p);
  }
  return acc;
}

describe('no direct gtag() calls in application code', () => {
  it('every analytics emission goes through the central tracker', () => {
    const offenders = walk(SRC_ROOT).filter((file) => {
      const source = readFileSync(file, 'utf8');
      // Strip line comments so prose like "never a direct gtag() call" passes.
      const withoutComments = source
        .split('\n')
        .map((line) => line.replace(/\/\/.*$/, ''))
        .join('\n')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      return DIRECT_GTAG_CALL.test(withoutComments);
    });

    expect(offenders).toEqual([]);
  });
});
