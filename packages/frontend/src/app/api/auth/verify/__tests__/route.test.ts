/**
 * @jest-environment node
 *
 * Integration tests for /api/auth/verify (Issue #116, V1-V18).
 *
 * Coverage focus:
 *  - 200 happy path issues a norosi_auth cookie with the right attributes
 *  - IP rate-limit: 429 (over-limit) and 503 (store throw, fail-closed)
 *  - body validation 400s (address, signature, message length/type)
 *  - SIWE parse 400, validateNonce 401, authenticateWallet 401
 *  - SIWE_ALLOWED_DOMAIN: required in production, host header fallback in dev
 *  - verifyNonce (consume) 401 on replay
 *  - wallet rate-limit: 429 and 503 AFTER nonce burn (regression guards
 *    for the "Consumed BEFORE wallet rate limit" security comment)
 *  - defensive guards: authResult.token missing, outer try/catch throw
 *  - bucket-key shapes (auth:ip:* / auth:wallet:*)
 *
 * Mock boundary: same as nonce route — store is mocked one level below
 * checkRateLimit so the real fail-closed wrapper runs. siwe.SiweMessage
 * and the four @/lib/auth functions are mocked because SIWE signature
 * parsing and crypto are not the subject of this test.
 */

import { NextRequest } from 'next/server';
import {
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  applyDeterministicClientIdGuards,
  buildJsonRequest,
  expectRateLimitHeaders,
  mockEnv,
  readJson,
} from '@/test-utils/apiRoute';
import { rateLimitStoreKey } from '@/lib/rateLimit/policies.server';

const mockStoreCheck = jest.fn();
const mockEmitSharedStoreFailure = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();
const mockAuthenticateWallet = jest.fn();
const mockValidateNonce = jest.fn();
const mockVerifyNonce = jest.fn();
const mockGenerateNonce = jest.fn();
const mockVerifyJWT = jest.fn();
const mockSiweMessageCtor = jest.fn();

// A fixed, clearly-future expiry (2100-01-01) that is NOT a Date.now()+ttl value, so
// echoing it proves the route surfaces authResult.expiresAt (the JWT exp) verbatim.
const MOCK_EXPIRES_AT = 4_102_444_800_000;

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));

jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));
jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

jest.mock('@/lib/auth', () => ({
  authenticateWallet: (...args: unknown[]) => mockAuthenticateWallet(...args),
  validateNonce: (...args: unknown[]) => mockValidateNonce(...args),
  verifyNonce: (...args: unknown[]) => mockVerifyNonce(...args),
  generateNonce: (...args: unknown[]) => mockGenerateNonce(...args),
  verifyJWT: (...args: unknown[]) => mockVerifyJWT(...args),
  // The route imports this constant for the cookie maxAge — mirror the real value.
  SESSION_TTL_SECONDS: 3600,
}));

jest.mock('siwe', () => ({
  SiweMessage: jest.fn().mockImplementation((...args: unknown[]) => mockSiweMessageCtor(...args)),
}));

// Route is required AFTER the mock consts above so the jest.mock factories can
// reference them (TDZ) — kept on one line so the disable covers the require.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const verifyRoute = require('@/app/api/auth/verify/route');
const { POST } = verifyRoute as typeof import('@/app/api/auth/verify/route');

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  mockStoreCheck.mockReset();
  mockEmitSharedStoreFailure.mockReset();
  mockEmitRateLimitBlocked.mockReset();
  mockAuthenticateWallet.mockReset();
  mockValidateNonce.mockReset();
  mockVerifyNonce.mockReset();
  mockGenerateNonce.mockReset();
  mockVerifyJWT.mockReset();
  mockSiweMessageCtor.mockReset();

  // Default-success setup for the happy path. Individual tests override
  // these via mockResolvedValueOnce / mockReturnValueOnce as needed.
  mockSiweMessageCtor.mockImplementation(() => ({ nonce: 'siwe-nonce' }));
  mockValidateNonce.mockReturnValue({ valid: true });
  mockVerifyNonce.mockResolvedValue({ valid: true });
  mockAuthenticateWallet.mockResolvedValue({
    valid: true,
    address: '0xabc',
    token: 'jwt-token',
    expiresAt: MOCK_EXPIRES_AT,
  });

  // Silence console.error noise from authentication failure / catch paths.
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

const VALID_BODY = {
  address: '0x' + 'a'.repeat(40),
  signature: '0x' + 'b'.repeat(130),
  message: 'localhost wants you to sign in...',
};

function buildVerifyRequest(body: unknown = VALID_BODY, headers?: Record<string, string>) {
  return buildJsonRequest('POST', 'http://localhost/api/auth/verify', body, { headers });
}

describe('POST /api/auth/verify', () => {
  it('V0: malformed JSON body -> 400 (no body fragment logged, not a 500)', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const marker = 'SENSITIVE_BODY_MARKER';
    // Unquoted marker → invalid JSON whose SyntaxError message embeds the raw body.
    const req = new NextRequest('http://localhost/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `{ "signature": ${marker} }`,
    });

    const res = await POST(req);
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe('VALIDATION_FAILED');
    expect(body.code).toBe('INVALID_REQUEST');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // The malformed-JSON SyntaxError (which embeds the request body) must NOT be logged.
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(marker);
    errorSpy.mockRestore();
  });

  it.each([
    ['null', 'null'],
    ['array', '[1,2,3]'],
    ['number', '42'],
    ['string', '"hi"'],
  ])('V0b: valid JSON that is not an object (%s) -> 400, not 500', async (_label, rawBody) => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    const req = new NextRequest('http://localhost/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
    });

    const res = await POST(req);
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe('VALIDATION_FAILED');
    expect(body.code).toBe('INVALID_REQUEST');
  });

  it('V1: 200 happy path issues norosi_auth cookie (non-prod has no Secure flag)', async () => {
    mockStoreCheck
      .mockResolvedValueOnce({ allowed: true, remaining: 0 }) // ip is the effective tier
      .mockResolvedValueOnce({ allowed: true, remaining: 4 }); // wallet
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body.address).toBe('0xabc');
    // expiresAt is authResult.expiresAt (the JWT exp) verbatim — no re-computed TTL.
    expect(body.expiresAt).toBe(MOCK_EXPIRES_AT);
    expect(typeof body.requestId).toBe('string');

    const cookie = res.cookies.get('norosi_auth');
    expect(cookie?.value).toBe('jwt-token');
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('strict');
    expect(cookie?.path).toBe('/');
    // Cookie maxAge is the JWT's REMAINING lifetime (expiresAt − now): derived from the
    // JWT exp (not a fixed 3600) and RELATIVE (clock-skew-immune, unlike absolute Expires).
    // The far-future MOCK_EXPIRES_AT makes maxAge clearly not a fixed TTL.
    const expectedMaxAge = Math.floor((MOCK_EXPIRES_AT - Date.now()) / 1000);
    expect(Math.abs((cookie?.maxAge ?? 0) - expectedMaxAge)).toBeLessThanOrEqual(5);
    expect(cookie?.maxAge).not.toBe(3600);
    // non-production: Secure attribute must be absent
    expect(cookie?.secure).not.toBe(true);
    expect(res.headers.get('set-cookie')).not.toContain('Secure');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
  });

  it('V2: production sets Secure attribute on the cookie', async () => {
    mockStoreCheck
      .mockResolvedValueOnce({ allowed: true, remaining: 4 })
      .mockResolvedValueOnce({ allowed: true, remaining: 0 }); // wallet is the effective tier
    restoreFns.push(
      mockEnv({ STAGE: 'production', NODE_ENV: 'production', SIWE_ALLOWED_DOMAIN: 'localhost' }),
    );

    const res = await POST(buildVerifyRequest());

    expect(res.status).toBe(200);
    const cookie = res.cookies.get('norosi_auth');
    expect(cookie?.secure).toBe(true);
    expect(res.headers.get('set-cookie')).toContain('Secure');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('wallet');
  });

  it('V3: IP 429 returns Retry-After + requestId', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'RATE_LIMIT_EXCEEDED',
        message: expect.any(String),
        retryAfter: 42,
        timestamp: expect.any(String),
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    );
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'auth-verify', kind: 'ip' },
      body.requestId,
    );
  });

  it('V4: IP store throw -> 503 (fail-closed) and emitSharedStoreFailure fires once', async () => {
    const err = new Error('redis down');
    mockStoreCheck.mockRejectedValueOnce(err);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'SERVICE_UNAVAILABLE',
        message: expect.any(String),
        retryAfter: 60,
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    );
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', err);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'auth-verify', kind: 'ip' },
      body.requestId,
    );
  });

  it('V5: 400 when address is missing / not a string / too long', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    for (const badAddress of [undefined, 123, 'x'.repeat(43)]) {
      const res = await POST(buildVerifyRequest({ ...VALID_BODY, address: badAddress as unknown }));
      const body = await readJson(res);
      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect(body.message).toBe('Valid wallet address required');
      expect(body.code).toBe('INVALID_REQUEST');
    }
  });

  it('V6: 400 when signature is missing or > 200 chars', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    for (const badSig of [undefined, 'x'.repeat(201)]) {
      const res = await POST(buildVerifyRequest({ ...VALID_BODY, signature: badSig as unknown }));
      const body = await readJson(res);
      expect(res.status).toBe(400);
      expect(body.message).toBe('Valid signature required');
      expect(body.code).toBe('INVALID_REQUEST');
    }
  });

  it('V7: 400 when message is missing or > 2000 chars', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    for (const badMsg of [undefined, 'x'.repeat(2001)]) {
      const res = await POST(buildVerifyRequest({ ...VALID_BODY, message: badMsg as unknown }));
      const body = await readJson(res);
      expect(res.status).toBe(400);
      expect(body.message).toBe('Valid message required');
      expect(body.code).toBe('INVALID_REQUEST');
    }
  });

  it('V8: 400 when SiweMessage constructor throws', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockSiweMessageCtor.mockImplementationOnce(() => {
      throw new Error('bad SIWE format');
    });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe('VALIDATION_FAILED');
    expect(body.message).toBe('Invalid SIWE message format');
    expect(body.code).toBe('INVALID_REQUEST');
  });

  it('V9: 401 when validateNonce returns invalid', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockValidateNonce.mockReturnValueOnce({ valid: false, error: 'expired' });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body.error).toBe('NONCE_INVALID');
    expect(body.message).toBe('expired');
    expect(body.code).toBe('NONCE_INVALID');
  });

  it('V9c: an expired nonce keeps error NONCE_INVALID but carries code NONCE_EXPIRED', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockValidateNonce.mockReturnValueOnce({
      valid: false,
      reason: 'expired',
      error: 'Nonce expired',
    });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body).toMatchObject({
      error: 'NONCE_INVALID',
      message: 'Nonce expired',
      code: 'NONCE_EXPIRED',
    });
    expect(mockAuthenticateWallet).not.toHaveBeenCalled();
  });

  it('V9b: validateNonce THROWING (config fault) -> outer 500, NOT a 400 SIWE error', async () => {
    // Regression: a JWT_SECRET config fault surfaces from validateNonce as a throw; it
    // must reach the outer 500 handler, not the SIWE-parse catch (which would report a
    // 400 "Invalid SIWE message format" and mask the server fault as client input).
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockValidateNonce.mockImplementationOnce(() => {
      throw new Error('JWT_SECRET environment variable must be configured');
    });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(body.error).toBe('AUTHENTICATION_ERROR');
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).not.toBe('Invalid SIWE message format');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('V10: production without SIWE_ALLOWED_DOMAIN returns 500 CONFIGURATION_ERROR', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(
      mockEnv({ STAGE: 'production', NODE_ENV: 'production', SIWE_ALLOWED_DOMAIN: undefined }),
    );

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(body.error).toBe('CONFIGURATION_ERROR');
    expect(body.message).toBe('Authentication service is misconfigured');
    expect(body.code).toBe('INTERNAL_ERROR');
  });

  it('V11: dev falls back to Host header when SIWE_ALLOWED_DOMAIN unset', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ NODE_ENV: 'development', SIWE_ALLOWED_DOMAIN: undefined }));

    const res = await POST(buildVerifyRequest(VALID_BODY, { host: 'dev.example:3000' }));

    expect(res.status).toBe(200);
    expect(mockAuthenticateWallet).toHaveBeenCalledTimes(1);
    expect(mockAuthenticateWallet.mock.calls[0][3]).toBe('dev.example:3000');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('both');
  });

  it('V12: 401 when authenticateWallet returns invalid', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockAuthenticateWallet.mockResolvedValueOnce({ valid: false, error: 'bad sig' });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body.error).toBe('AUTHENTICATION_FAILED');
    expect(body.message).toBe('bad sig');
    expect(body.code).toBe('AUTHENTICATION_FAILED');
  });

  it('V13: 401 NONCE_INVALID when verifyNonce (consume) reports replay', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockVerifyNonce.mockResolvedValueOnce({ valid: false, error: 'already used' });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body.error).toBe('NONCE_INVALID');
    expect(body.message).toBe('already used');
    expect(body.code).toBe('NONCE_INVALID');
  });

  it('V13c: a nonce that expires between check and consume carries code NONCE_EXPIRED', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockVerifyNonce.mockResolvedValueOnce({
      valid: false,
      reason: 'expired',
      error: 'Nonce expired',
    });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body).toMatchObject({ error: 'NONCE_INVALID', code: 'NONCE_EXPIRED' });
  });

  it('V13b: nonce store outage (store_unavailable) -> 503 + Retry-After + no-store, NOT a 401', async () => {
    // A shared-store outage affects all clients at once — it must be a fail-closed 503
    // with Retry-After, not a 401 NONCE_INVALID that makes every device re-sign in a loop.
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockVerifyNonce.mockResolvedValueOnce({
      valid: false,
      reason: 'store_unavailable',
      error: 'Nonce store unavailable',
    });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.code).toBe('SERVICE_UNAVAILABLE');
    expect(body.error).not.toBe('NONCE_INVALID');
    expect(res.headers.get('Retry-After')).toBeTruthy();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(typeof body.requestId).toBe('string');
    // Fail-closed: no auth cookie is issued.
    expect(res.cookies.get('norosi_auth')).toBeUndefined();
  });

  it('V14: wallet 429 still burns the nonce (regression guard for the order)', async () => {
    mockStoreCheck
      .mockResolvedValueOnce(ALLOWED_STORE) // ip
      .mockResolvedValueOnce(OVER_LIMIT_STORE); // wallet
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('wallet');
    expect(body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(body.retryAfter).toBe(42);
    // Nonce must have been consumed BEFORE the wallet rate-limit blocked.
    expect(mockVerifyNonce).toHaveBeenCalledTimes(1);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'auth-verify', kind: 'wallet' },
      body.requestId,
    );
  });

  it('V15: wallet store throw -> 503 and nonce is also already burned', async () => {
    const walletErr = new Error('redis down');
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockRejectedValueOnce(walletErr);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.retryAfter).toBe(60);
    expect(mockVerifyNonce).toHaveBeenCalledTimes(1);
    // IP succeeded so emit fired exactly once (for the wallet throw).
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', walletErr);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'auth-verify', kind: 'wallet' },
      body.requestId,
    );
  });

  it('V16: 500 AUTHENTICATION_ERROR when authResult.token is missing (defensive guard)', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    mockAuthenticateWallet.mockResolvedValueOnce({
      valid: true,
      address: '0xabc',
      token: undefined,
    });
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(body.error).toBe('AUTHENTICATION_ERROR');
    expect(body.code).toBe('INTERNAL_ERROR');
  });

  it('V17: 500 AUTHENTICATION_ERROR when authenticateWallet throws', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockAuthenticateWallet.mockRejectedValueOnce(new Error('unexpected boom'));
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(body.error).toBe('AUTHENTICATION_ERROR');
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(typeof body.requestId).toBe('string');
  });

  it('V18: bucket keys are the hashed auth:ip:<ip> + auth:wallet:<address> buckets', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    await POST(buildVerifyRequest());

    expect(mockStoreCheck).toHaveBeenCalledTimes(2);
    expect(mockStoreCheck).toHaveBeenNthCalledWith(
      1,
      rateLimitStoreKey('AUTH_VERIFY_IP', '127.0.0.1'),
      20,
      60000,
    );
    expect(mockStoreCheck).toHaveBeenNthCalledWith(
      2,
      rateLimitStoreKey('AUTH_VERIFY_WALLET', '0xabc'),
      5,
      60000,
    );
  });
});

describe('POST /api/auth/verify — PR1B-AUTH-B1 (no-store + JWT-exp expiresAt)', () => {
  it('VNS1: 200 happy path is Cache-Control: no-store', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));

    const res = await POST(buildVerifyRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('VNS2: 400 validation error is no-store', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);

    const res = await POST(buildVerifyRequest({ ...VALID_BODY, address: 123 as unknown }));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('VNS3: 401 authentication failure is no-store', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));
    mockAuthenticateWallet.mockResolvedValueOnce({ valid: false, error: 'bad sig' });

    const res = await POST(buildVerifyRequest());
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('VNS4: 429 over-limit is no-store', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await POST(buildVerifyRequest());
    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('VNS5: 500 catch is no-store', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));
    mockAuthenticateWallet.mockRejectedValueOnce(new Error('boom'));

    const res = await POST(buildVerifyRequest());
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('VEXP: body.expiresAt echoes authResult.expiresAt (JWT-exp-derived), not a re-computed TTL', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));
    // A fixed value that could never be Date.now() + 1h, so echoing it proves the
    // route uses authResult.expiresAt rather than the computed fallback.
    const jwtExpiresAt = 1_900_000_000_000;
    mockAuthenticateWallet.mockResolvedValueOnce({
      valid: true,
      address: '0xabc',
      token: 'jwt-token',
      expiresAt: jwtExpiresAt,
    });

    const res = await POST(buildVerifyRequest());
    const body = await readJson(res);
    expect(res.status).toBe(200);
    expect(body.expiresAt).toBe(jwtExpiresAt);
  });

  it('VEXP2: a MISSING expiresAt from authenticateWallet -> 500 (no-store) and NO cookie', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));
    mockAuthenticateWallet.mockResolvedValueOnce({
      valid: true,
      address: '0xabc',
      token: 'jwt-token',
      // expiresAt omitted → internal fault: no Date.now() fallback, must 500.
    });

    const res = await POST(buildVerifyRequest());
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.cookies.get('norosi_auth')).toBeUndefined();
  });

  it('VEXP3: an already-PAST expiresAt -> 500 and NO cookie', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    restoreFns.push(mockEnv({ SIWE_ALLOWED_DOMAIN: 'localhost' }));
    mockAuthenticateWallet.mockResolvedValueOnce({
      valid: true,
      address: '0xabc',
      token: 'jwt-token',
      expiresAt: Date.now() - 1000,
    });

    const res = await POST(buildVerifyRequest());
    expect(res.status).toBe(500);
    expect(res.cookies.get('norosi_auth')).toBeUndefined();
  });
});
