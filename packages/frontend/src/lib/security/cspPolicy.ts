/**
 * Single source of truth for the Content-Security-Policy directive string and
 * its companion `Reporting-Endpoints` header value. Consumed by next.config.ts
 * at build / request time, and by tests that assert the regression guards
 * encoded below.
 *
 * Phase 1 (Issue #137): ships as `Content-Security-Policy-Report-Only`. Phase 2
 * promotes prod to `Content-Security-Policy` (enforcement).
 *
 * No 'server-only' marker: next.config.ts is a Node-only build/edge module that
 * cannot reach the browser bundle, and the constants exported here are inert
 * strings — there is no path by which they could leak into client code.
 */

export const CSP_REPORT_PATH = '/api/csp-report' as const;
export const CSP_REPORT_GROUP = 'default' as const;

/**
 * Hosts that MUST NOT appear in `connect-src`. Issue #61 routes Open-Meteo,
 * GSI 国土地理院, and OpenTopoData through server-side proxies (`/api/elevation`,
 * `/api/weather`) precisely so the browser never sends GPS+IP+UA to them. The
 * module-load guard below fails the build loudly if anyone reflexively re-adds
 * one of these to the policy.
 */
export const FORBIDDEN_CONNECT_HOSTS = [
  'api.open-meteo.com',
  'cyberjapandata2.gsi.go.jp',
  'api.opentopodata.org',
] as const;

const directives: Record<string, string[]> = {
  'default-src': ["'self'"],
  // Phase 1 keeps 'unsafe-inline' / 'unsafe-eval' so Next.js' own hydration
  // scripts and the GoogleTagManager loader continue to run. Phase 2 will
  // nonce-ify via middleware + @next/third-parties' nonce prop.
  'script-src': [
    "'self'",
    "'unsafe-inline'",
    "'unsafe-eval'",
    'www.googletagmanager.com',
    'www.google-analytics.com',
  ],
  // RainbowKit ships an external CSS bundle (no inline), but Tailwind utility
  // classes get inlined by Next during build; keep 'unsafe-inline' for now.
  'style-src': ["'self'", "'unsafe-inline'"],
  // `https:` is intentionally broad: raster basemap providers serve tiles from
  // many subdomains and enumerating them all freezes integration of new map
  // styles. The explicit listings below double as documentation of intent.
  'img-src': [
    "'self'",
    'data:',
    'blob:',
    'https:',
    '*.basemaps.cartocdn.com',
    'tiles.openfreemap.org',
  ],
  'font-src': ["'self'", 'data:'],
  'connect-src': [
    "'self'",
    '*.polygon.technology',
    '*.alchemy.com',
    '*.infura.io',
    '*.walletconnect.com',
    '*.walletconnect.org',
    'wss://*.walletconnect.com',
    'wss://*.walletconnect.org',
    // MetaMask SDK mobile bridge uses this WebSocket relay.
    'wss://metamask-sdk.api.cx.metamask.io',
    'api.web3modal.org',
    'api.studio.thegraph.com',
    // The Graph decentralized-network gateway: prod queries the published
    // norosi subgraph through it (Studio stays for dev/Amoy + rollback).
    'gateway.thegraph.com',
    'rpc-amoy.polygon.technology',
    'polygon-rpc.com',
    'tiles.openfreemap.org',
    '*.coinbase.com',
    'www.googletagmanager.com',
    'www.google-analytics.com',
    'region1.google-analytics.com',
    '*.analytics.google.com',
  ],
  'frame-src': ["'self'", 'verify.walletconnect.com', 'verify.walletconnect.org'],
  'worker-src': ["'self'", 'blob:'],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  // Both legacy and modern reporting destinations. Conforming browsers prefer
  // `report-to` and ignore `report-uri` when both are present, so there is no
  // duplicate delivery. `Reporting-Endpoints` is Baseline 2024 but the CSP
  // `report-to` directive is Baseline 2026 — `report-uri` covers the tail.
  'report-uri': [CSP_REPORT_PATH],
  'report-to': [CSP_REPORT_GROUP],
};

function assertNoForbiddenHosts(): void {
  for (const host of FORBIDDEN_CONNECT_HOSTS) {
    if (directives['connect-src'].some((src) => src.includes(host))) {
      throw new Error(
        `[NOROSI] CSP connect-src contains forbidden host '${host}' (Issue #61 boundary).`,
      );
    }
  }
}
assertNoForbiddenHosts();

export const CSP_HEADER_VALUE = Object.entries(directives)
  .map(([directive, values]) => `${directive} ${values.join(' ')}`)
  .join('; ');

export const REPORTING_ENDPOINTS_HEADER_VALUE = `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`;

/**
 * Route-scoped CSP for `/ar`, the 8th Wall AR route (the AR8 constant name
 * records its /ar8-era lineage; migration GO — see
 * packages/frontend/ar8/README.md). `next.config.ts` ships this on
 * `/ar/:path*` ONLY, placed AFTER the global `/:path*` block — as the
 * ENFORCING `Content-Security-Policy` (Phase 7: the policy ran Report-Only
 * through the whole PoC/Gate-6 device programme with zero real violations
 * after the `connect-src data:` addition), PLUS the same value re-sent as
 * `Content-Security-Policy-Report-Only` to OVERRIDE the inherited global
 * Report-Only header — without that, the AR route would carry the narrower global
 * RO policy alongside enforcement and spew reports for the two engine deltas.
 * The GLOBAL policy stays Report-Only (Issue #137 Phase 1) on every route.
 *
 * The AR route still renders the SAME global `ClientLayout` chrome as every other route
 * (fixed header + bottom-bar wallet/mint controls) and the global GTM bootstrap,
 * so this policy is a strict SUPERSET of the global one. If it dropped GTM /
 * WalletConnect / Coinbase / RPC / subgraph / verify-iframe hosts, those would
 * now BREAK under enforcement (Codex review on PR #254).
 *
 * The engine deltas: `'wasm-unsafe-eval'` for the 8th Wall engine's WebAssembly
 * and `connect-src data:` for its data:-URI WASM fetch. They are added HERE
 * (not to the global policy) so unrelated routes don't gain them, and so the
 * route keeps WASM allowed if the Phase 2 nonce migration drops the broader
 * `'unsafe-eval'` from the global `script-src`. The 8th Wall artifacts are
 * self-hosted under `/vendor/8thwall/` (same-origin, so `'self'` covers them).
 */
const ar8Directives: Record<string, string[]> = Object.fromEntries(
  Object.entries(directives).map(([directive, values]) => [directive, [...values]]),
);
// Forward-looking engine delta: allow WebAssembly explicitly on the AR route only.
ar8Directives['script-src'] = [...ar8Directives['script-src'], "'wasm-unsafe-eval'"];
// The engine fetches its WASM as a `data:` URI — confirmed by the Gate-1 Report-Only
// console ("Refused to connect to data:application/octet-stream;base64,…" for the
// XNNPACK / semantics-worker WASM). Allow it on the AR route so the engine still loads once
// this route is enforced. (`data:` is self-contained — no network egress.)
ar8Directives['connect-src'] = [...ar8Directives['connect-src'], 'data:'];

// Phase-1 (Report-Only) runtime-CSP caveats for the 8th Wall engine, to resolve
// BEFORE any Phase-2 enforcement promotion — confirmed against Report-Only telemetry
// during the on-device Gate 1 (iPhone Safari, 2026-06-26):
//   - img-src: the engine's xrextras / landing-page UI images (e.g. 8th.io,
//     cdn.jsdelivr.net) are permitted today ONLY by the global `img-src 'https:'`
//     wildcard. If Phase 2 tightens that off the wildcard, enumerate the 8th Wall
//     UI image origins here first. (Phase-1 sky/cube textures are same-origin.)
//   - connect-src: `'self'` + `data:` (the WASM data: URI, added above). Gate 1
//     confirmed NO cross-origin engine connect we must allow — cdn.8thwall.com / VPS
//     (vps-coverage-api.nianticspatial.com) / Lightship wayspot stayed dormant. The
//     only other reported connect was 8frame's WebVR-polyfill
//     `dpdb.webvr.rocks/dpdb.json`, which is non-essential (8frame works without it)
//     and is intentionally left blocked. The engine spawns blob: workers (covered by
//     `worker-src 'blob:'`); no blob CONNECT was flagged, so `connect-src` keeps none.

// Issue #61 boundary applies to the AR8 policy too (it inherits the global
// connect-src). Fails the build loudly if anyone ever re-adds a forbidden host.
for (const host of FORBIDDEN_CONNECT_HOSTS) {
  if (ar8Directives['connect-src'].some((src) => src.includes(host))) {
    throw new Error(
      `[NOROSI] AR8 CSP connect-src contains forbidden host '${host}' (Issue #61 boundary).`,
    );
  }
}

export const CSP_HEADER_VALUE_AR8 = Object.entries(ar8Directives)
  .map(([directive, values]) => `${directive} ${values.join(' ')}`)
  .join('; ');

/**
 * The Report-Only OVERRIDE value for the AR route: the same AR8 policy MINUS the
 * reporting directives. Its only job is to neutralize the inherited (narrower)
 * global Report-Only header via Next's same-key later-block override — WITHOUT
 * double-reporting: with `report-uri`/`report-to` present on BOTH the AR route's
 * headers, a single blocked resource would POST an `enforce` report AND a
 * `report` report to /api/csp-report, polluting the global Report-Only
 * baseline (`cspMetrics` has no route dimension — Codex P2 on PR #272).
 * Violations there therefore surface exactly once, through the ENFORCING
 * header's reporting.
 */
const ar8RoOverrideDirectives = Object.fromEntries(
  Object.entries(ar8Directives).filter(
    ([directive]) => directive !== 'report-uri' && directive !== 'report-to',
  ),
);
export const CSP_HEADER_VALUE_AR8_RO_OVERRIDE = Object.entries(ar8RoOverrideDirectives)
  .map(([directive, values]) => `${directive} ${values.join(' ')}`)
  .join('; ');
