import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * next/link and next/navigation's usePathname/useRouter/redirect ignore the locale prefix:
 * a link would drop /ja, and a pathname check would miss /ja/ar. Use the exports of
 * src/i18n/navigation.ts instead. Listed files have a reason to use the raw ones.
 */
const SRC = resolve(__dirname, '../..');
const ALLOWED = new Set([
  'app/not-found.tsx', // outside [locale]: no locale to keep
  'hooks/usePageViewTracking.ts', // analytics wants the raw path (sanitized later)
]);
const RAW_LINK = /from\s+['"]next\/link['"]/;
const RAW_NAVIGATION =
  /import\s*\{[^}]*\b(?:usePathname|useRouter|redirect)\b[^}]*\}\s*from\s+['"]next\/navigation['"]/;

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '__tests__' || entry === '__mocks__') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, acc);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) acc.push(path);
  }
  return acc;
}

describe('locale-aware navigation imports', () => {
  it('no application file imports next/link or locale-blind next/navigation hooks', () => {
    const offenders = walk(SRC)
      .map((file) => relative(SRC, file))
      .filter((file) => !ALLOWED.has(file))
      .filter((file) => {
        const source = readFileSync(join(SRC, file), 'utf8');
        return RAW_LINK.test(source) || RAW_NAVIGATION.test(source);
      });
    expect(offenders).toEqual([]);
  });
});
