/**
 * @jest-environment node
 *
 * Integration tests for /api/csp-report (Issue #137 Phase 1).
 *
 * Mock boundary mirrors /api/auth/nonce/__tests__/route.test.ts:
 *   - `@/lib/stores.getRateLimitStore()` is mocked so `check` returns the
 *     allowed / over-limit / store-throw shape the test chooses.
 *   - `@/lib/rateLimit.checkRateLimit` runs as the REAL fail-closed wrapper.
 *   - `@/lib/observability/emfMetrics.emitSharedStoreFailure` is spied to
 *     confirm the route does NOT pollute the SharedStore alarm stream when
 *     the store is fine.
 *   - CSP violations and central rate-limit impact metrics are spied separately
 *     so one blocked request cannot be double-counted as a CSP violation.
 */

import { NextRequest } from 'next/server';
import {
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  applyDeterministicClientIdGuards,
} from '@/test-utils/apiRoute';

const mockStoreCheck = jest.fn();
const mockEmitCspViolation = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();
const mockEmitSharedStoreFailure = jest.fn();

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));

jest.mock('@/lib/observability/cspMetrics', () => ({
  emitCspViolation: (...args: unknown[]) => mockEmitCspViolation(...args),
}));

jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));

const { GET, POST } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/app/api/csp-report/route') as typeof import('@/app/api/csp-report/route');

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  mockStoreCheck.mockReset();
  mockEmitCspViolation.mockReset();
  mockEmitRateLimitBlocked.mockReset();
  mockEmitSharedStoreFailure.mockReset();
  // Default to an allowed rate-limit unless a test overrides.
  mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

function buildCspReportRequest(args: {
  body?: string | object;
  contentType?: string;
  contentLength?: string;
}): NextRequest {
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1' });
  if (args.contentType !== undefined) headers.set('content-type', args.contentType);
  if (args.contentLength !== undefined) headers.set('content-length', args.contentLength);

  let body: string | undefined;
  if (typeof args.body === 'string') {
    body = args.body;
  } else if (args.body !== undefined) {
    body = JSON.stringify(args.body);
  }

  return new NextRequest('http://localhost/api/csp-report', {
    method: 'POST',
    headers,
    body,
  });
}

// --------------------------------------------------------------- success paths
describe('POST /api/csp-report — success paths', () => {
  it('accepts a legacy {"csp-report":{...}} envelope and emits one CSP metric', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report',
        body: {
          'csp-report': {
            'effective-directive': 'script-src',
            'blocked-uri': 'https://evil.example/x',
            'document-uri': 'http://localhost/',
            disposition: 'report',
          },
        },
      }),
    );

    expect(res.status).toBe(204);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(mockEmitCspViolation).toHaveBeenCalledTimes(1);
    expect(mockEmitCspViolation).toHaveBeenCalledWith({
      mode: 'report',
      directive: 'script-src',
      blockedUri: 'https://evil.example/x',
    });
    expect(mockEmitRateLimitBlocked).not.toHaveBeenCalled();
  });

  it('accepts a modern Reporting API batch and emits one metric per csp-violation entry', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/reports+json',
        body: [
          {
            type: 'csp-violation',
            body: {
              effectiveDirective: 'connect-src',
              blockedURL: 'https://x.example/',
              disposition: 'enforce',
            },
          },
          {
            type: 'csp-violation',
            body: {
              effectiveDirective: 'img-src',
              blockedURL: 'data:',
              disposition: 'report',
            },
          },
        ],
      }),
    );

    expect(res.status).toBe(204);
    expect(mockEmitCspViolation).toHaveBeenCalledTimes(2);
  });

  it('tolerates the application/json content-type variant', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/json',
        body: {
          'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'inline' },
        },
      }),
    );
    expect(res.status).toBe(204);
    expect(mockEmitCspViolation).toHaveBeenCalledTimes(1);
  });

  it('tolerates content-type with parameters (e.g. ;charset=utf-8)', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report; charset=utf-8',
        body: { 'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'inline' } },
      }),
    );
    expect(res.status).toBe(204);
  });

  it('returns 204 with zero metric emits when the body parses to an unknown shape', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report',
        body: { foo: 'bar' },
      }),
    );
    expect(res.status).toBe(204);
    expect(mockEmitCspViolation).not.toHaveBeenCalled();
  });

  it('caps emit fanout per request at MAX_REPORTS_PER_BATCH', async () => {
    const tooMany = Array.from({ length: 25 }, () => ({
      type: 'csp-violation',
      body: { effectiveDirective: 'img-src', blockedURL: 'inline' },
    }));
    const res = await POST(
      buildCspReportRequest({ contentType: 'application/reports+json', body: tooMany }),
    );
    expect(res.status).toBe(204);
    expect(mockEmitCspViolation).toHaveBeenCalledTimes(20);
  });
});

// --------------------------------------------------------- rejection paths
describe('POST /api/csp-report — rejection paths', () => {
  it('rejects unsupported content-type with 415 and emits nothing', async () => {
    const res = await POST(buildCspReportRequest({ contentType: 'text/plain', body: 'not json' }));
    expect(res.status).toBe(415);
    expect(mockEmitCspViolation).not.toHaveBeenCalled();
  });

  it('rejects prefix-attack content-type (application/csp-report-evil) with 415', async () => {
    const res = await POST(
      buildCspReportRequest({ contentType: 'application/csp-report-evil', body: { x: 1 } }),
    );
    expect(res.status).toBe(415);
  });

  it('rejects Content-Length > 64 KiB with 413 without parsing', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report',
        contentLength: String(64 * 1024 + 1),
        body: { 'csp-report': {} },
      }),
    );
    expect(res.status).toBe(413);
    expect(mockEmitCspViolation).not.toHaveBeenCalled();
  });

  it('aborts when the streaming body exceeds 64 KiB even with no Content-Length', async () => {
    // Build a body just over the cap.
    const oversize = 'x'.repeat(64 * 1024 + 100);
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report',
        body: oversize, // raw string body, not JSON.stringified
      }),
    );
    expect(res.status).toBe(413);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/json',
        body: '{ not json',
      }),
    );
    expect(res.status).toBe(400);
    expect(mockEmitCspViolation).not.toHaveBeenCalled();
  });

  it('returns 429 + Retry-After and emits exactly one rate-limited metric on true over-limit', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report',
        body: { 'csp-report': { 'effective-directive': 'script-src', 'blocked-uri': 'inline' } },
      }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'csp-report', kind: 'ip' },
      expect.any(String),
    );
    // Crucially, do not also emit a CSP violation for the same request.
    expect(mockEmitCspViolation).not.toHaveBeenCalled();
    // And do not pollute the SharedStore stream when the store is fine.
    expect(mockEmitSharedStoreFailure).not.toHaveBeenCalled();
  });

  it('returns 503 + does NOT emit a CSP metric when the rate-limit store is unavailable', async () => {
    // Force checkRateLimit's fail-closed path (store throws → reason='store-unavailable').
    mockStoreCheck.mockRejectedValueOnce(new Error('upstash down'));
    const res = await POST(
      buildCspReportRequest({
        contentType: 'application/csp-report',
        body: { 'csp-report': { 'effective-directive': 'script-src', 'blocked-uri': 'inline' } },
      }),
    );
    expect(res.status).toBe(503);
    // Upstash failure goes to the SharedStore alarm stream (via the real
    // checkRateLimit wrapper), while the central route-impact metric records
    // the HTTP 503 without classifying it as a CSP violation.
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'csp-report', kind: 'ip' },
      expect.any(String),
    );
    expect(mockEmitCspViolation).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------ Other HTTP verbs
describe('GET /api/csp-report', () => {
  it('returns 405 with Allow: POST', async () => {
    const res = await GET();
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});
