/**
 * public/ 直下のエントリ名と「トップレベル公開 URL セグメント」の衝突検知。
 *
 * SST/OpenNext は public/ 直下の各エントリを CloudFront の S3-origin ルーティング
 * 対象にするため、公開 URL と同名のエントリ（例: public/ar8/）はその URL 空間全体
 * （/ar8, /ar8/<coords>）を CDN レベルでシャドウし、S3 の AccessDenied XML を
 * 返す。`next start` は public を exact-file でしか照合しないためローカルでは
 * 再現しない — dev ステージで実際に起きた事故（PR #275 → hotfix #276）の再発防止。
 *
 * 衝突集合は App Router のルートセグメントだけでなく **next.config の
 * redirects() の source セグメントも含む**（Codex P2 on PR #288）: CDN の
 * public/ ルーティングは Next サーバー（= redirect の実行層）より上流なので、
 * リダイレクト元 URL も public/ エントリにシャドウされ得る（2026-10 に旧 /ar8 の
 * リダイレクトを消したので、いまは redirect は無い）。
 */
import * as fs from 'fs';
import * as path from 'path';

import nextConfig from '../../../next.config';
import { locales } from '../../i18n/config';

const FRONTEND_ROOT = path.resolve(__dirname, '../../..');
const PUBLIC_DIR = path.join(FRONTEND_ROOT, 'public');
const APP_DIR = path.join(FRONTEND_ROOT, 'src/app');

const routeSegmentsIn = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    // route group「(name)」と私有フォルダ「_name」は URL セグメントにならない。
    // 動的セグメント「[...]」は任意文字列に一致するため名前比較の対象外
    // （optional catch-all がルートで衝突するのは public 側ではなく設計の問題）。
    .filter((name) => !name.startsWith('(') && !name.startsWith('_') && !name.startsWith('['));

/**
 * App Router のトップレベル・ルートセグメント（URL の最初のパス片になるもの）。
 * ページは app/[locale]/ 配下にあるが、既定言語は接頭辞なしで配信されるため、
 * その子も URL の最初のパス片になる。ロケール名（/en, /ja）自体も同様。
 */
const topLevelRouteSegments = (): string[] => [
  ...routeSegmentsIn(APP_DIR),
  ...routeSegmentsIn(path.join(APP_DIR, '[locale]')),
  ...locales,
];

/** redirects() の source のトップレベルセグメント（`/:path*` 等のパラメータ片は除外）。 */
const topLevelRedirectSourceSegments = async (): Promise<string[]> => {
  const redirects = (await nextConfig.redirects?.()) ?? [];
  return redirects
    .map((r) => r.source.split('/').filter(Boolean)[0])
    .filter((seg): seg is string => !!seg && !seg.startsWith(':'));
};

const topLevelPublicEntries = (): string[] =>
  fs.readdirSync(PUBLIC_DIR, { withFileTypes: true }).map((entry) => entry.name);

describe('public/ vs top-level public URLs (CDN shadowing)', () => {
  it('no top-level public entry shares a name with a route or redirect-source segment', async () => {
    const urls = new Set([...topLevelRouteSegments(), ...(await topLevelRedirectSourceSegments())]);
    const collisions = topLevelPublicEntries().filter((name) => urls.has(name));
    expect(collisions).toEqual([]);
  });

  it('sanity: the incident fixtures are in the collision set', () => {
    // ガードが空振りしないことの確認 — 事故当時の URL を改名した /ar（route）が
    // 集合に居る限り、public/ar を作ればこのスイートが落ちる。
    expect(topLevelRouteSegments()).toContain('ar');
    expect(topLevelRouteSegments()).toContain('api');
    expect(topLevelRouteSegments()).toContain('en');
  });
});
