import { test, expect } from '@playwright/test';

/**
 * E2E coverage for the CSP headers (Issue #137) and the `/api/csp-report`
 * endpoint that browsers POST violations to.
 *
 * Since Issue #386 every route ships the SAME document-scoped headers: Next.js
 * client-side navigation keeps the first document's headers, so a route-scoped
 * policy would ride along on the Map ⇄ AR soft navigation. The header KEY
 * (`Content-Security-Policy` vs `…-Report-Only`) is chosen per deploy stage by
 * `CSP_ENFORCE` at build time, so this spec accepts either — but exactly one.
 *
 * What we assert in a real browser session (Chromium / WebKit / Mobile):
 *   1. Every page response carries exactly one CSP header, byte-identical
 *      across routes, naming `/api/csp-report` via both `report-uri` (legacy)
 *      and `report-to` (modern), plus `Reporting-Endpoints`.
 *   2. The former /ar-only deltas (`'wasm-unsafe-eval'`, `connect-src data:`)
 *      are in that one policy, and no COOP/COEP is shipped anywhere.
 *   3. `X-Robots-Tag: noindex` is the only route-scoped header, on /ar only.
 *   4. `POST /api/csp-report` accepts a synthetic legacy envelope (204) and a
 *      modern Reporting API batch (204).
 *   5. `GET /api/csp-report` returns 405 with `Allow: POST`.
 *   6. `POST` with the wrong content-type is rejected with 415, and a prefix
 *      attack on the media type is also rejected.
 */

// Map (bare + coords share-link landing), a text route, a route with a dynamic
// segment, and the AR route (bare + coords).
const ROUTES = [
  '/',
  '/@35.6,139.7,16z',
  '/privacy',
  '/collection/0x0000000000000000000000000000000000000000',
  '/ar',
  '/ar/@35.6,139.7,16z',
] as const;

const AR_ROUTES = new Set<string>(['/ar', '/ar/@35.6,139.7,16z']);

/** The single CSP header value on a response, whichever key the stage uses. */
function cspOf(headers: Record<string, string>): { key: string; value: string } {
  const present = (['content-security-policy', 'content-security-policy-report-only'] as const)
    .filter((key) => headers[key] !== undefined)
    .map((key) => ({ key, value: headers[key] }));
  expect(present, 'exactly one CSP header key must be present').toHaveLength(1);
  return present[0];
}

test.describe('one CSP for every route (Issue #386), enforce or Report-Only per stage', () => {
  test('all routes ship an identical policy, Reporting-Endpoints, and no COOP/COEP', async ({
    page,
  }) => {
    const seen: { route: string; key: string; value: string }[] = [];

    for (const route of ROUTES) {
      const res = await page.goto(route, { waitUntil: 'domcontentloaded' });
      expect(res, `failed to load ${route}`).not.toBeNull();
      const headers = res!.headers();

      const csp = cspOf(headers);
      seen.push({ route, ...csp });

      expect(csp.value).toContain("default-src 'self'");
      expect(csp.value).toContain('report-uri /api/csp-report');
      expect(csp.value).toContain('report-to default');
      // Wallet + engine regression guards (a missing entry BREAKS under enforcement).
      expect(csp.value).toContain('wss://metamask-sdk.api.cx.metamask.io');
      expect(csp.value).toContain('www.googletagmanager.com');
      expect(csp.value).toContain('*.walletconnect.com');
      expect(csp.value).toContain("'wasm-unsafe-eval'");
      expect(csp.value).toMatch(/connect-src[^;]*\bdata:/);

      // Privacy boundary regression guard (Issue #61). These hosts must never
      // be in `connect-src` because they would let the browser talk to
      // Open-Meteo / GSI / OpenTopoData directly, bypassing the server proxy.
      expect(csp.value).not.toContain('api.open-meteo.com');
      expect(csp.value).not.toContain('cyberjapandata2.gsi.go.jp');
      expect(csp.value).not.toContain('api.opentopodata.org');

      expect(headers['reporting-endpoints'], `Reporting-Endpoints missing on ${route}`).toBe(
        'default="/api/csp-report"',
      );

      // No document-scoped isolation headers anywhere (they used to differ per
      // route and would leak across the Map ⇄ AR soft navigation).
      expect(headers['cross-origin-opener-policy']).toBeUndefined();
      expect(headers['cross-origin-embedder-policy']).toBeUndefined();

      // The AR route is excluded from search results on every environment
      // (user decision): header layer here, meta-tag layer in the route layout.
      if (AR_ROUTES.has(route)) {
        expect(headers['x-robots-tag']).toBe('noindex, nofollow');
      } else {
        expect(headers['x-robots-tag']).toBeUndefined();
      }
    }

    // The dev server under test inherits this process's env, so the KEY must
    // follow CSP_ENFORCE exactly (run with `CSP_ENFORCE=1` to cover enforcing).
    const expectedKey =
      process.env.CSP_ENFORCE === '1'
        ? 'content-security-policy'
        : 'content-security-policy-report-only';
    expect(seen[0].key).toBe(expectedKey);

    // Byte-identical key AND value on every route.
    const [first, ...rest] = seen;
    for (const other of rest) {
      expect(other.key, `${other.route} uses a different CSP header key than ${first.route}`).toBe(
        first.key,
      );
      expect(other.value, `${other.route} CSP differs from ${first.route}`).toBe(first.value);
    }
  });
});

test.describe('/api/csp-report endpoint contract', () => {
  test('accepts a legacy {"csp-report":{...}} envelope and returns 204', async ({ request }) => {
    const res = await request.post('/api/csp-report', {
      headers: { 'content-type': 'application/csp-report' },
      data: {
        'csp-report': {
          'effective-directive': 'script-src',
          'blocked-uri': 'https://evil.example.com/x',
          'document-uri': '/',
          disposition: 'report',
        },
      },
    });
    expect(res.status()).toBe(204);
    expect(res.headers()['cache-control']).toBe('no-store');
  });

  test('accepts a modern Reporting API batch and returns 204', async ({ request }) => {
    const res = await request.post('/api/csp-report', {
      headers: { 'content-type': 'application/reports+json' },
      data: [
        {
          type: 'csp-violation',
          age: 0,
          url: '/',
          body: {
            effectiveDirective: 'connect-src',
            blockedURL: 'https://evil.example.com/',
            disposition: 'report',
          },
        },
      ],
    });
    expect(res.status()).toBe(204);
  });

  test('rejects unsupported content-type with 415', async ({ request }) => {
    const res = await request.post('/api/csp-report', {
      headers: { 'content-type': 'text/plain' },
      data: 'not json',
    });
    expect(res.status()).toBe(415);
  });

  test('rejects prefix-attack media type with 415', async ({ request }) => {
    const res = await request.post('/api/csp-report', {
      headers: { 'content-type': 'application/csp-report-evil' },
      data: { x: 1 },
    });
    expect(res.status()).toBe(415);
  });

  test('GET returns 405 with Allow: POST', async ({ request }) => {
    const res = await request.get('/api/csp-report');
    expect(res.status()).toBe(405);
    expect(res.headers()['allow']).toBe('POST');
  });
});
