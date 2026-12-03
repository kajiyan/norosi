import path from 'node:path';
import type { NextConfig } from 'next';
import { locales } from './src/i18n/config';
import { CSP_HEADER_VALUE, REPORTING_ENDPOINTS_HEADER_VALUE } from './src/lib/security/cspPolicy';

// NOTE: document スコープのヘッダー（CSP / COOP / COEP）は全ルートで同一にする
// （Issue #386）。Next.js のクライアント遷移は最初の document のヘッダーを引き継ぐ
// ため、ルートごとに違うと Map ⇄ AR のソフトナビで漏れる。
// - 旧 /ar（ONNX sky-seg）の COOP same-origin + COEP require-corp と、8th Wall 版
//   /ar のルート限定 enforcing CSP（PR #272）はどちらも撤去済み。前者は git tag
//   `onnx-skyseg-final`、後者のデルタは cspPolicy.ts の global ポリシーに畳んだ。
// - COOP/COEP は付けない。Base Account SDK は COOP `same-origin` のときだけ
//   ポップアップ認証に失敗し、ヘッダー無し（unsafe-none）は許容する（座標 URL や
//   /collection はもともと無しで動いていた）。
//
// CSP の enforce / Report-Only は `CSP_ENFORCE`（ビルド時に評価）で切り替える
// （Issue #137 Phase 2 の段階導入: staging は enforce、production は GitHub の
// 環境変数を '1' にして再デプロイ = flip。packages/infra/sst.config.ts 参照）。
const CSP_HEADER_KEY =
  process.env.CSP_ENFORCE === '1'
    ? 'Content-Security-Policy'
    : 'Content-Security-Policy-Report-Only';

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

  // next-intl reads its request config through the `next-intl/config` alias. Its
  // plugin would add this, but it loads native modules (@swc/core) on every build;
  // the webpack hook below sets the same alias for `next build --webpack`.
  turbopack: {
    resolveAlias: { 'next-intl/config': './src/i18n/request.ts' },
  },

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
      // One CSP for every route (lib/security/cspPolicy.ts); the KEY decides
      // enforce vs Report-Only per stage (CSP_HEADER_KEY above). Violations are
      // POSTed to `/api/csp-report` either way. Both `report-uri` (legacy) and
      // `report-to` (modern Reporting API) destinations are configured by the
      // policy; conforming browsers prefer `report-to` and ignore `report-uri`
      // so there is no duplicate delivery.
      { key: CSP_HEADER_KEY, value: CSP_HEADER_VALUE },
      { key: 'Reporting-Endpoints', value: REPORTING_ENDPOINTS_HEADER_VALUE },
    ];

    return [
      // Global security headers for all routes
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      // `/ar` (8th Wall AR). Headers match the pre-rewrite URL, so locale-prefixed copies are
      // required. Only a crawler directive — no document-scoped security header
      // may differ from the rest of the app (see the NOTE at the top).
      ...['/ar/:path*', ...locales.map((locale) => `/${locale}/ar/:path*`)].map((source) => ({
        source,
        headers: [
          // Keep the AR route out of search results on every environment
          // (header layer; the route layout's robots metadata is the meta-tag
          // layer).
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      })),
    ];
  },
  webpack: (config, { isServer }) => {
    config.resolve.alias['next-intl/config'] = path.join(__dirname, 'src/i18n/request.ts');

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
