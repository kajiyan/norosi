import { test, expect } from '@playwright/test';

/**
 * E2E coverage for Issue #137 Phase 1 — CSP Report-Only headers and the
 * `/api/csp-report` endpoint that browsers POST violations to.
 *
 * What we assert in a real browser session (Chromium / WebKit / Mobile):
 *   1. Every page response carries both `Content-Security-Policy-Report-Only`
 *      and `Reporting-Endpoints`, and the CSP value names the `/api/csp-report`
 *      endpoint via both `report-uri` (legacy) and `report-to` (modern).
 *   2. The enforcing `Content-Security-Policy` header is NOT shipped yet
 *      (Phase 2 will promote it).
 *   3. `POST /api/csp-report` accepts a synthetic legacy envelope (204) and a
 *      modern Reporting API batch (204).
 *   4. `GET /api/csp-report` returns 405 with `Allow: POST`.
 *   5. `POST` with the wrong content-type is rejected with 415, and a prefix
 *      attack on the media type is also rejected.
 */

const ROUTES_THAT_MUST_CARRY_CSP = ['/', '/privacy'] as const;

test.describe('CSP Report-Only headers ship on every page', () => {
  for (const route of ROUTES_THAT_MUST_CARRY_CSP) {
    test(`${route} ships Content-Security-Policy-Report-Only and Reporting-Endpoints`, async ({
      page,
    }) => {
      const res = await page.goto(route, { waitUntil: 'domcontentloaded' });
      expect(res, `failed to load ${route}`).not.toBeNull();
      const headers = res!.headers();

      const cspReportOnly = headers['content-security-policy-report-only'];
      expect(cspReportOnly, `Content-Security-Policy-Report-Only missing on ${route}`).toBeTruthy();
      expect(cspReportOnly).toContain('report-uri /api/csp-report');
      expect(cspReportOnly).toContain('report-to default');
      expect(cspReportOnly).toContain("default-src 'self'");
      expect(cspReportOnly).toContain('wss://metamask-sdk.api.cx.metamask.io');

      // Privacy boundary regression guard (Issue #61). These hosts must never
      // be in `connect-src` because they would let the browser talk to
      // Open-Meteo / GSI / OpenTopoData directly, bypassing the server proxy.
      expect(cspReportOnly).not.toContain('api.open-meteo.com');
      expect(cspReportOnly).not.toContain('cyberjapandata2.gsi.go.jp');
      expect(cspReportOnly).not.toContain('api.opentopodata.org');

      const reportingEndpoints = headers['reporting-endpoints'];
      expect(reportingEndpoints, `Reporting-Endpoints missing on ${route}`).toBe(
        'default="/api/csp-report"',
      );

      // Phase 1 ships Report-Only only; enforcement is Phase 2.
      expect(headers['content-security-policy']).toBeUndefined();
    });
  }
});

test.describe('/ar carries its own route-scoped ENFORCING CSP', () => {
  // Phase 7: `next.config.ts` ships `CSP_HEADER_VALUE_AR8` on `/ar8/:path*`
  // (after the global block) as the ENFORCING `Content-Security-Policy`, and
  // RE-SENDS the same value as `Content-Security-Policy-Report-Only` to
  // override the inherited (narrower) global RO policy. The AR8 policy is
  // distinguishable by `'wasm-unsafe-eval'`, which the global policy never
  // contains.
  test('/ar ENFORCES the AR8 policy (wasm-unsafe-eval); enforcement stays scoped to /ar', async ({
    page,
  }) => {
    const ar8 = await page.goto('/ar', { waitUntil: 'domcontentloaded' });
    expect(ar8, 'failed to load /ar').not.toBeNull();
    // ENFORCING header carries the AR8 policy.
    const ar8Enforced = ar8!.headers()['content-security-policy'];
    expect(ar8Enforced, 'AR8 enforcing CSP missing on /ar').toBeTruthy();
    expect(ar8Enforced).toContain("'wasm-unsafe-eval'"); // AR8-specific marker (engine WASM)
    // /ar8 renders the same global ClientLayout chrome (GTM + wallet), so the AR8
    // policy is a SUPERSET of the global one — under ENFORCEMENT these hosts
    // would break outright if dropped.
    expect(ar8Enforced).toContain('www.googletagmanager.com');
    expect(ar8Enforced).toContain('*.walletconnect.com');
    expect(ar8Enforced).toContain('wss://metamask-sdk.api.cx.metamask.io');
    expect(ar8Enforced).toContain('report-uri /api/csp-report');
    expect(ar8Enforced).toContain('report-to default');
    // Issue #61 privacy boundary holds for the AR8 policy too.
    expect(ar8Enforced).not.toContain('api.open-meteo.com');
    expect(ar8Enforced).not.toContain('cyberjapandata2.gsi.go.jp');
    expect(ar8Enforced).not.toContain('api.opentopodata.org');
    // The RO header on /ar8 must ALSO be the AR8 value (the same-key override
    // of the global block) — otherwise the narrower global RO policy would
    // spew reports for the engine deltas alongside enforcement.
    const ar8Ro = ar8!.headers()['content-security-policy-report-only'];
    expect(ar8Ro, 'AR8 Report-Only override missing on /ar').toBeTruthy();
    expect(ar8Ro).toContain("'wasm-unsafe-eval'");
    expect(ar8Ro).toContain('wss://metamask-sdk.api.cx.metamask.io');
    // /ar8 is excluded from search results on every environment (user
    // decision): header layer here, meta-tag layer in the route layout.
    expect(ar8!.headers()['x-robots-tag']).toBe('noindex, nofollow');
    // The override is REPORTING-STRIPPED: a blocked resource must report
    // exactly once (via the enforcing header), never twice.
    expect(ar8Ro).not.toContain('report-uri');
    expect(ar8Ro).not.toContain('report-to');

    // Enforcement must NOT leak outside /ar8 — a sibling route keeps the
    // global Report-Only policy (no wasm-unsafe-eval, no enforcing header).
    const home = await page.goto('/', { waitUntil: 'domcontentloaded' });
    expect(home, 'failed to load /').not.toBeNull();
    const homeCsp = home!.headers()['content-security-policy-report-only'];
    expect(homeCsp, 'global Report-Only CSP missing on /').toBeTruthy();
    expect(homeCsp).not.toContain("'wasm-unsafe-eval'");
    expect(home!.headers()['content-security-policy']).toBeUndefined();

    // The retired /ar8 migration alias 308-redirects back to /ar with coords
    // preserved (see next.config.ts redirects()).
    const arRedirect = await page.request.get('/ar8/@35.6,139.7,16z', { maxRedirects: 0 });
    expect(arRedirect.status()).toBe(308);
    expect(arRedirect.headers()['location']).toContain('/ar/@35.6,139.7,16z');

    // BARE /ar8 must land on clean /ar — pinned because OpenNext's routing
    // layer cannot substitute an EMPTY :path* in the destination (it emitted
    // a literal `/ar/:path*` Location in production), so the bare case has
    // its own exact-match redirect rule.
    const bareRedirect = await page.request.get('/ar8', { maxRedirects: 0 });
    expect(bareRedirect.status()).toBe(308);
    const bareLocation = bareRedirect.headers()['location'] ?? '';
    expect(bareLocation).not.toContain(':path*');
    expect(new URL(bareLocation, 'https://localhost').pathname).toBe('/ar');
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
