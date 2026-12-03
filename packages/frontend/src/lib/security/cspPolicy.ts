/**
 * Single source of truth for the Content-Security-Policy directive string and
 * its companion `Reporting-Endpoints` header value. Consumed by next.config.ts
 * at build / request time, and by tests that assert the regression guards
 * encoded below.
 *
 * ONE policy for EVERY route (Issue #386). Response headers are document-scoped
 * and Next.js client-side navigation keeps the first document's headers, so a
 * route-scoped policy would ride along on soft navigations — the former `/ar`
 * policy (PR #272) was folded into this one: its two deltas are the
 * `'wasm-unsafe-eval'` and `connect-src data:` entries marked below.
 *
 * Whether the header ENFORCES or only REPORTS is decided per deploy stage by
 * `CSP_ENFORCE` in next.config.ts (Issue #137 Phase 2 rollout: staging
 * enforces; production is promoted by flipping the variable, no code change).
 *
 * No 'server-only' marker: next.config.ts is a Node-only build/edge module that
 * cannot reach the browser bundle, and the constants exported here are inert
 * strings — there is no path by which they could leak into client code.
 */

export const CSP_REPORT_PATH = '/api/csp-report' as const;
export const CSP_REPORT_GROUP = 'default' as const;

/**
 * Hosts that MUST NOT appear in `connect-src`. The module-load guard below fails
 * the build loudly if anyone reflexively re-adds one of these to the policy.
 *
 * - Issue #61 keeps Open-Meteo, GSI 国土地理院, and OpenTopoData behind the server
 *   (`/api/weather`, and the elevation lookup inside `/api/signature`) precisely so
 *   the browser never sends GPS+IP+UA to them.
 * - Issue #438: `publicnode.com` is the keyless public RPC that each chain object
 *   carries as its default (PUBLIC_RPC_URLS in lib/chain/chainUtils.ts — a test keeps
 *   this entry in step with it). The browser's chain reads go to Alchemy only, which is
 *   what the privacy policy says; sst.config.ts refuses to deploy a hosted stage without
 *   the browser-side Alchemy key, so a violation report for this host means that key
 *   went missing.
 */
export const FORBIDDEN_CONNECT_HOSTS = [
  'api.open-meteo.com',
  'cyberjapandata2.gsi.go.jp',
  'api.opentopodata.org',
  'publicnode.com',
] as const;

const directives: Record<string, string[]> = {
  'default-src': ["'self'"],
  // 'unsafe-inline' / 'unsafe-eval' stay so Next.js' own hydration scripts and
  // the GoogleTagManager loader continue to run. A later step may nonce-ify via
  // middleware + @next/third-parties' nonce prop.
  'script-src': [
    "'self'",
    "'unsafe-inline'",
    "'unsafe-eval'",
    // The 8th Wall AR engine's WebAssembly (`/ar`). Already implied by
    // 'unsafe-eval' in every browser; kept explicit so the engine keeps running
    // if 'unsafe-eval' is ever dropped (ex-/ar delta, Issue #386).
    "'wasm-unsafe-eval'",
    'www.googletagmanager.com',
    'www.google-analytics.com',
  ],
  // RainbowKit ships an external CSS bundle (no inline), but Tailwind utility
  // classes get inlined by Next during build; keep 'unsafe-inline' for now.
  'style-src': ["'self'", "'unsafe-inline'"],
  // `https:` is intentionally broad: raster basemap providers serve tiles from
  // many subdomains and enumerating them all freezes integration of new map
  // styles. The explicit listings below double as documentation of intent.
  // It is also what permits the 8th Wall engine's xrextras / landing-page UI
  // images (8th.io, cdn.jsdelivr.net) — enumerate those origins first if the
  // wildcard is ever tightened.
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
    // The 8th Wall engine fetches its WASM as a `data:` URI (confirmed by the
    // Gate-1 Report-Only console: "Refused to connect to
    // data:application/octet-stream;base64,…"). Self-contained — no network
    // egress (ex-/ar delta, Issue #386). Gate 1 found no cross-origin engine
    // connect to allow; 8frame's `dpdb.webvr.rocks/dpdb.json` is non-essential
    // and intentionally left blocked.
    'data:',
    '*.alchemy.com',
    '*.infura.io',
    '*.walletconnect.com',
    '*.walletconnect.org',
    'wss://*.walletconnect.com',
    'wss://*.walletconnect.org',
    // MetaMask SDK mobile bridge uses this WebSocket relay.
    'wss://metamask-sdk.api.cx.metamask.io',
    // No api.web3modal.org: only Reown's AppKit modal fetches it, and walletConnectWallet
    // is out of the wallet list (wagmi.ts), so a Report-Only violation here means it is back.
    'api.studio.thegraph.com',
    // The Graph decentralized-network gateway: prod queries the published
    // norosi subgraph through it (Studio stays for dev/Amoy + rollback).
    'gateway.thegraph.com',
    // No keyless public RPC here (Issue #438) — see FORBIDDEN_CONNECT_HOSTS above.
    'tiles.openfreemap.org',
    '*.coinbase.com',
    'www.googletagmanager.com',
    'www.google-analytics.com',
    'region1.google-analytics.com',
    '*.analytics.google.com',
  ],
  'frame-src': ["'self'", 'verify.walletconnect.com', 'verify.walletconnect.org'],
  // The 8th Wall engine spawns blob: workers.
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
        `[NOROSI] CSP connect-src contains forbidden host '${host}' (privacy boundary: Issue #61 / #438).`,
      );
    }
  }
}
assertNoForbiddenHosts();

export const CSP_HEADER_VALUE = Object.entries(directives)
  .map(([directive, values]) => `${directive} ${values.join(' ')}`)
  .join('; ');

export const REPORTING_ENDPOINTS_HEADER_VALUE = `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`;
