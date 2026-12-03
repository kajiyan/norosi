/**
 * @jest-environment node
 */
import {
  buildJsonRequest,
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  readJson,
  expectRateLimitHeaders,
  applyDeterministicClientIdGuards,
} from '@/test-utils/apiRoute';
import { rateLimitStoreKey } from '@/lib/rateLimit/policies.server';

// --- Mocks (hoisted) -------------------------------------------------------

const mockStoreCheck = jest.fn();
jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));

const mockEmitSharedStoreFailure = jest.fn();
jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));

const mockGetCachedImage = jest.fn();
const mockPutCachedImage = jest.fn();
const mockIsS3Enabled = jest.fn();
jest.mock('@/lib/og/s3-cache', () => ({
  getCachedImage: (...args: unknown[]) => mockGetCachedImage(...args),
  putCachedImage: (...args: unknown[]) => mockPutCachedImage(...args),
  isS3Enabled: (...args: unknown[]) => mockIsS3Enabled(...args),
}));

const mockGenerateOgImage = jest.fn();
// Error classes defined inside the factory (Jest forbids out-of-scope refs that
// don't start with `mock`); the route imports the SAME classes from this mock,
// and the test imports them below for `instanceof`-style assertions.
jest.mock('@/lib/og/generate-og-image', () => {
  class OgTokenNotFoundError extends Error {
    constructor(message?: string) {
      super(message);
      this.name = 'OgTokenNotFoundError';
    }
  }
  class OgTransientError extends Error {
    constructor(message?: string) {
      super(message);
      this.name = 'OgTransientError';
    }
  }
  return {
    generateOgImage: (...args: unknown[]) => mockGenerateOgImage(...args),
    OgTokenNotFoundError,
    OgTransientError,
  };
});

// Load after the mock vars above are initialized (jest.mock factories close over
// them), so these go through require() rather than hoisted ES imports. Block
// disable keeps the directive attached even if Prettier wraps the long lines.
/* eslint-disable @typescript-eslint/no-require-imports */
const ogImageModule =
  require('@/lib/og/generate-og-image') as typeof import('@/lib/og/generate-og-image');
const { OgTokenNotFoundError, OgTransientError } = ogImageModule;
const routeModule =
  require('@/app/api/og/[tokenId]/route') as typeof import('@/app/api/og/[tokenId]/route');
const { GET } = routeModule;
/* eslint-enable @typescript-eslint/no-require-imports */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function callGet(tokenId: string) {
  return GET(buildJsonRequest('GET', `http://localhost/api/og/${tokenId}`), {
    params: Promise.resolve({ tokenId }),
  });
}

function expectNoQuotaHeaders(response: Response): void {
  expect(response.headers.get('X-RateLimit-Remaining')).toBeNull();
  expect(response.headers.get('X-RateLimit-Scope')).toBeNull();
}

describe('GET /api/og/[tokenId]', () => {
  let restoreFns: Array<() => void> = [];

  beforeEach(() => {
    restoreFns.push(applyDeterministicClientIdGuards());

    mockStoreCheck.mockReset();
    mockEmitSharedStoreFailure.mockReset();
    mockGetCachedImage.mockReset();
    mockPutCachedImage.mockReset();
    mockIsS3Enabled.mockReset();
    mockGenerateOgImage.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    // Default happy path: rate limit allowed, S3 enabled, cache miss, PNG generated.
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
    mockIsS3Enabled.mockReturnValue(true);
    mockGetCachedImage.mockResolvedValue(null);
    mockGenerateOgImage.mockResolvedValue(PNG);
    mockPutCachedImage.mockReturnValue(undefined);
  });

  afterEach(() => {
    for (const restore of restoreFns.reverse()) restore();
    restoreFns = [];
    jest.restoreAllMocks();
  });

  // --- Input validation (before any RPC/render/S3) -------------------------

  it('400 on non-numeric tokenId; no cache lookup or generation', async () => {
    const res = await callGet('12a3');
    expect(res.status).toBe(400);
    expect(mockGetCachedImage).not.toHaveBeenCalled();
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('400 on tokenId longer than 21 digits', async () => {
    const res = await callGet('1'.repeat(22));
    expect(res.status).toBe(400);
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('400 on a structurally-invalid 21-digit tokenId (quadrant > 3)', async () => {
    const bad = (BigInt(4) * BigInt(10) ** BigInt(20)).toString(); // 21 digits, quadrant 4
    const res = await callGet(bad);
    expect(res.status).toBe(400);
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('400 on a sign-bit/zero-magnitude tokenId encodeTokenId cannot produce (no RPC)', async () => {
    const res = await callGet('100000000000000000123'); // quadrant 1 (lat<0) with |lat| = 0
    expect(res.status).toBe(400);
    expect(mockGetCachedImage).not.toHaveBeenCalled();
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('canonicalizes leading-zero tokenId to "123" for cache + generate + put', async () => {
    const res = await callGet('00123');
    expect(res.status).toBe(200);
    expect(mockGetCachedImage).toHaveBeenCalledWith('123');
    expect(mockGenerateOgImage).toHaveBeenCalledWith('123');
    expect(mockPutCachedImage).toHaveBeenCalledWith('123', expect.anything());
  });

  // --- Rate limiting -------------------------------------------------------

  it('429 + no-store when the tier-1 (overall) limit is exceeded', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE); // tier-1
    const res = await callGet('123');
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(mockGetCachedImage).not.toHaveBeenCalled();
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('503 + no-store when the tier-1 store throws (fail-closed) and emits once', async () => {
    const err = new Error('redis down');
    mockStoreCheck.mockRejectedValueOnce(err); // tier-1
    const res = await callGet('123');
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', err);
  });

  it('429 + no-store when the tier-2 (generation) limit is exceeded; no generation', async () => {
    mockStoreCheck.mockReset();
    mockStoreCheck
      .mockResolvedValueOnce(ALLOWED_STORE) // tier-1
      .mockResolvedValueOnce(OVER_LIMIT_STORE); // tier-2
    const res = await callGet('123');

    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('503 + no-store + no generation when the tier-2 store throws', async () => {
    const err = new Error('redis down 2');
    mockStoreCheck.mockReset();
    mockStoreCheck
      .mockResolvedValueOnce(ALLOWED_STORE) // tier-1
      .mockRejectedValueOnce(err); // tier-2
    const res = await callGet('123');

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', err);
  });

  // --- Cache hit / miss ----------------------------------------------------

  it('200 + immutable headers on an S3 cache hit (no generation)', async () => {
    mockGetCachedImage.mockResolvedValueOnce(Buffer.from([1, 2, 3]));
    const res = await callGet('123');

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expectNoQuotaHeaders(res);
    expect(mockGenerateOgImage).not.toHaveBeenCalled();
  });

  it('200 on cache miss: generates, caches, and enforces the two-tier rate-limit contract', async () => {
    const res = await callGet('123');

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expectNoQuotaHeaders(res);
    expect(mockGenerateOgImage).toHaveBeenCalledTimes(1);
    expect(mockPutCachedImage).toHaveBeenCalledTimes(1);
    // Two-tier contract: og:ip first (overall), then og:gen:ip (generation).
    expect(mockStoreCheck.mock.calls[0]).toEqual([
      rateLimitStoreKey('OG_OVERALL_IP', '127.0.0.1'),
      60,
      60000,
    ]);
    expect(mockStoreCheck.mock.calls[1]).toEqual([
      rateLimitStoreKey('OG_GENERATION_IP', '127.0.0.1'),
      20,
      60000,
    ]);
  });

  it('uses a short max-age (no S3) when S3 is disabled', async () => {
    mockIsS3Enabled.mockReturnValue(false);
    const res = await callGet('123');

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expectNoQuotaHeaders(res);
    expect(mockGetCachedImage).not.toHaveBeenCalled();
    expect(mockPutCachedImage).not.toHaveBeenCalled();
  });

  // --- Generation error mapping --------------------------------------------

  it('404 + cacheable negative headers when the token does not exist', async () => {
    mockGenerateOgImage.mockRejectedValueOnce(new OgTokenNotFoundError('Token 123 does not exist'));
    const res = await callGet('123');

    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=600, s-maxage=600');
    expectNoQuotaHeaders(res);
  });

  it('503 + no-store + Retry-After on a transient generation error', async () => {
    const errorSpy = jest.spyOn(console, 'error');
    mockGenerateOgImage.mockRejectedValueOnce(new OgTransientError('timeout'));
    const res = await callGet('123');

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('60');
    // PR-A (Issue #156): the log is EXACTLY a fixed message + error name — no
    // tokenId (it reversibly encodes coordinates), no Error object/message.
    expect(errorSpy).toHaveBeenCalledWith(
      'OG image generation transient failure:',
      'OgTransientError',
    );
  });

  it('500 + no-store on an unexpected generation error', async () => {
    const errorSpy = jest.spyOn(console, 'error');
    mockGenerateOgImage.mockRejectedValueOnce(new Error('boom'));
    const res = await callGet('123');

    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // PR-A (Issue #156): fixed message + error name only (see above).
    expect(errorSpy).toHaveBeenCalledWith('OG image generation failed:', 'Error');
  });
});
