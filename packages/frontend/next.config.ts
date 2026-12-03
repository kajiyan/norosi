import type { NextConfig } from 'next';
import {
  CSP_HEADER_VALUE,
  CSP_HEADER_VALUE_AR8,
  CSP_HEADER_VALUE_AR8_RO_OVERRIDE,
  REPORTING_ENDPOINTS_HEADER_VALUE,
} from './src/lib/security/cspPolicy';

// NOTE: ヘッダーはルートごとに異なる。
// - Base Account SDK を使うページ（ウォレット接続）: COOP を same-origin-allow-popups に設定
//   → keys.coinbase.com へのポップアップ認証を許可
// - /ar8（8th Wall AR）: ルートスコープの enforcing CSP（cspPolicy.ts）
// - 旧 /ar（ONNX sky-seg、COOP same-origin + COEP require-corp の COI ルート）は
//   8th Wall 移行完了で撤去済み — 実装は git tag `onnx-skyseg-final` 参照。
//   /ar は下の redirects() で /ar8 へ 307。
const nextConfig: NextConfig = {
  compress: true,
  // NOTE: Next.js 16 removed eslint config from next.config.ts
  // ESLint is now run separately via `pnpm lint`

  // Next.js 16 blocks cross-origin requests to dev resources (/_next/*) by default,
  // which breaks accessing `pnpm dev:ssl` from a phone on the LAN (e.g. real-device
  // iOS Safari verification via https://<mac-ip>:3443). Allow extra dev origins via a
  // comma-separated env var — dev-only (ignored by `next build`), no effect on prod.
  //   ALLOWED_DEV_ORIGINS=192.168.11.20 pnpm dev:ssl
  ...(process.env.ALLOWED_DEV_ORIGINS
    ? { allowedDevOrigins: process.env.ALLOWED_DEV_ORIGINS.split(',').map((s) => s.trim()) }
    : {}),

  // Temporarily disable React Strict Mode for WebGL debugging
  // Strict Mode causes double mounting which can affect WebGL contexts
  reactStrictMode: false,

  // Native Node.js addons that must not be bundled (Turbopack/webpack)
  serverExternalPackages: ['@resvg/resvg-js'],

  // Next.js 16 uses Turbopack by default. Empty config silences the warning
  // when webpack config exists but turbopack config is not needed.
  turbopack: {},

  async headers() {
    // Security headers applied to all routes
    const securityHeaders = [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=()' },
      // 全 asset に CORP `same-origin` を明示（PR #98 ハードニング）。cross-origin
      // からのリソース読み込みを厳格拒否する。（当初は旧 /ar の COEP require-corp
      // 配下の worker spawn 要件も兼ねていた — Issue #99、現在は撤去済み。）
      { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
      // Issue #137 Phase 1: ship a Content-Security-Policy in Report-Only mode
      // so the browser POSTs violations to `/api/csp-report` without blocking
      // anything. Phase 2 promotes prod to the enforcing `Content-Security-Policy`
      // header. Both `report-uri` (legacy `report-uri` directive) and
      // `report-to` (modern Reporting API) destinations are configured by
      // `lib/security/cspPolicy.ts`; conforming browsers prefer `report-to` and
      // ignore `report-uri` so there is no duplicate delivery.
      { key: 'Content-Security-Policy-Report-Only', value: CSP_HEADER_VALUE },
      { key: 'Reporting-Endpoints', value: REPORTING_ENDPOINTS_HEADER_VALUE },
    ];

    return [
      // Global security headers for all routes
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      // Base Account SDK 互換: メインページ、ミントページなど（ウォレット接続が必要）
      {
        source: '/',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'credentialless' },
        ],
      },
      {
        source: '/mint/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'credentialless' },
        ],
      },
      // （旧 ONNX 実装の COI ブロック — COOP same-origin + COEP require-corp、
      // /models/skyseg と /_next/static への worker COEP 継承 — は 8th Wall 移行完了
      // で撤去。実装と経緯は git tag `onnx-skyseg-final` と Issues #80/#99 参照。）
      // `/ar` — the 8th Wall AR route (lived at /ar8 during the migration;
      // renamed back to /ar after the ONNX retirement — /ar8 redirects here).
      // Route-scoped CSP kept SEPARATE from the global policy so the engine's
      // needs never widen CSP on other routes. Phase 7: ENFORCING here — the
      // AR8 policy ran Report-Only through the whole PoC/Gate-6 device
      // programme with zero real violations after the `connect-src data:`
      // addition. TWO headers by design:
      //  - `Content-Security-Policy` (new key, so it simply ADDS): enforce.
      //  - `Content-Security-Policy-Report-Only` (SAME key as the global
      //    block; this block sits AFTER it, so Next's later-same-key override
      //    applies): re-sent with the AR8 REPORTING-STRIPPED value to
      //    neutralize the inherited global RO policy, which is NARROWER (no
      //    wasm-unsafe-eval / connect-src data:) and would otherwise spew
      //    reports on /ar8. The override intentionally has NO
      //    report-uri/report-to so a blocked resource reports exactly ONCE
      //    (via the enforcing header), not twice (Codex P2 on PR #272).
      // The GLOBAL policy stays Report-Only everywhere else (Issue #137
      // Phase 1). See packages/frontend/ar8/README.md and cspPolicy.ts.
      // Soft-nav leak guard: headers are DOCUMENT-scoped, so the /ar8 page
      // converts chrome soft-navs that LEAVE the route into hard navigations
      // (useHardExitFromAr8) — the enforcing policy never rides into routes
      // that are meant to stay Report-Only.
      //
      // NOTE: no COOP/COEP override — Gate 0/1 validated the engine WITHOUT
      // cross-origin isolation (no SharedArrayBuffer requirement).
      {
        source: '/ar/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: CSP_HEADER_VALUE_AR8 },
          { key: 'Content-Security-Policy-Report-Only', value: CSP_HEADER_VALUE_AR8_RO_OVERRIDE },
          // Keep the AR route out of search results on every environment
          // (header layer; the route layout's robots metadata is the meta-tag
          // layer).
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // 8th Wall 移行期の暫定 URL。移行完了で AR ルートは /ar に戻したため、
      // /ar8 のブックマーク・履歴・旧リンクを coords ごと /ar へ送る。
      // /ar8 を再利用する計画は無いので **permanent (308)**。
      // （移行中の /ar → /ar8 の 307 は、この改名を見越して temporary にして
      // あった — ブラウザに恒久キャッシュされないため、ここで安全に反転できる。）
      //
      // 素の /ar8（セグメント無し）は **exact ルールで別に持つ**: OpenNext の
      // ルーティング層は destination の「空の :path*」を置換できず、Location が
      // リテラル `/ar/:path*` になる（`next start` は正しく `/ar` にするため
      // ローカル/e2e では再現しない — 本番で実測・ユーザー報告）。exact ルールを
      // 先に置けば空ケースがワイルドカードに到達しない。
      {
        source: '/ar8',
        destination: '/ar',
        permanent: true,
      },
      {
        source: '/ar8/:path*',
        destination: '/ar/:path*',
        permanent: true,
      },
    ];
  },
  webpack: (config, { isServer }) => {
    // Fix for WalletConnect/MetaMask SDK - mock browser APIs during SSR
    if (isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        // Mock indexedDB and other browser APIs for SSR
        'fake-indexeddb': false,
      };
    }

    // External packages that should not be bundled for SSR
    if (isServer) {
      config.externals.push({
        // Prevent SSR issues with optional dependencies
        'pino-pretty': 'pino-pretty',
        '@react-native-async-storage/async-storage': '@react-native-async-storage/async-storage',
      });
    }

    return config;
  },
};

export default nextConfig;
