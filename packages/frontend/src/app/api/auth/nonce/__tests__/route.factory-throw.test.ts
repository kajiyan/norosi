/**
 * @jest-environment node
 *
 * Smoke test for the alternate fail-closed path on /api/auth/nonce (N9):
 * the `getRateLimitStore()` *factory* itself throws (not just `.check`).
 *
 * Lives in its own file because the module-level `jest.mock('@/lib/stores', ...)`
 * here would conflict with the sibling route.test.ts factory that returns a
 * working `{ check }` object.
 *
 * Issue #116 explicitly calls out `mock getRateLimitStore -> throw` as the
 * fail-closed reproduction in its acceptance criteria. The real
 * `checkRateLimit` wrapper's try/catch covers both the factory throw and
 * the `.check()` rejection paths.
 */

import {
  applyDeterministicClientIdGuards,
  buildJsonRequest,
  expectRateLimitHeaders,
  readJson,
} from '@/test-utils/apiRoute';

const mockGenerateNonce = jest.fn();
const mockEmitSharedStoreFailure = jest.fn();

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => {
    throw new Error('factory boom');
  },
}));

jest.mock('@/lib/auth', () => ({
  generateNonce: (...args: unknown[]) => mockGenerateNonce(...args),
}));

jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));

const { GET } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/app/api/auth/nonce/route') as typeof import('@/app/api/auth/nonce/route');

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  mockGenerateNonce.mockReset();
  mockEmitSharedStoreFailure.mockReset();
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

describe('GET /api/auth/nonce (factory throw)', () => {
  it('N9: returns 503 + emits sharedStoreFailure when getRateLimitStore() throws', async () => {
    const res = await GET(buildJsonRequest('GET', 'http://localhost/api/auth/nonce'));
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'SERVICE_UNAVAILABLE',
        message: 'Service temporarily unavailable. Please retry shortly.',
        retryAfter: 60,
        requestId: expect.any(String),
        timestamp: expect.any(String),
      }),
    );
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', expect.any(Error));
    // Factory threw before generateNonce could run.
    expect(mockGenerateNonce).not.toHaveBeenCalled();
  });
});
