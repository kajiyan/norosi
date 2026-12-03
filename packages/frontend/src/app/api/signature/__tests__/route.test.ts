/**
 * @jest-environment node
 *
 * Integration tests for /api/signature (Issue #116, S1-S24).
 *
 * This is the most heavily mocked of the three routes. Highlights:
 *
 * - `EnvironmentValidator` is mocked OUTRIGHT because `const env = getEnv()`
 *   runs at the very top of POST (before the try block), and the real
 *   implementation calls `process.exit(1)` on validation failure, which
 *   takes the Jest worker down with it.
 *
 * - `viem.createPublicClient` and `viem.http` are both mocked. `http` is
 *   imported directly by the route to build the transport. The mock for
 *   `createPublicClient` returns a stable `{ readContract }` object so the
 *   route's three separate calls (chain-mint `ownerOf` × N, owner check,
 *   nonces fetch) all share the same `mockReadContract` and can be
 *   driven via `mockResolvedValueOnce` chains.
 *
 * - `WeatherService` / `ElevationService` are constructed at module scope.
 *   The class mock has its constructor return the same `mockGet*` jest.fn
 *   on every `new`, so per-test `mockResolvedValueOnce` overrides reach
 *   the singletons captured by the route module.
 *
 * - The real `resolveSignatureTtlSeconds`, `GeographicValidator`, and
 *   `latLngToCell` (h3-js) run unmocked so the deadline test, 400 coord
 *   validation, and h3 hex outputs are exercised end-to-end.
 *
 * - For S1 the deadline is asserted EXACTLY by pinning both `Date.now`
 *   (via jest.spyOn) and `MINT_SIGNATURE_TTL_SECONDS` (via mockEnv).
 */

import { HttpRequestError, maxUint256 } from 'viem';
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
const mockVerifyJWT = jest.fn();
const mockReadContract = jest.fn();
const mockCreatePublicClient = jest.fn();
// Accept any args because the route invokes `http(rpcUrl)` and the
// concrete viem.http signature is intentionally not mirrored here.
const mockHttp: jest.Mock = jest.fn(() => ({ transport: 'mock-http' }));
const mockSignTypedData = jest.fn();
const mockPrivateKeyToAccount = jest.fn();
// Typed to the production signature so fixtures must be a real `WeatherResult`
// (weather ∈ MintColorIndex); only the deliberate out-of-range injection casts.
const mockGetWeatherWithFallback = jest.fn() as jest.MockedFunction<
  WeatherService['getWeatherWithFallback']
>;
const mockGetElevationWithFallback = jest.fn();
// How long each service's Open-Meteo breaker stays open (0 = closed).
const mockWeatherBreakerOpenForMs = jest.fn();
// How long a weather lookup for the request's point would fail at once (open breaker, no fresh answer).
const mockWeatherUnavailableForMs = jest.fn();
const mockElevationBreakerOpenForMs = jest.fn();
// Issue #153 Phase 4: signature observability emitters.
const mockEmitWarmKeyMismatch403 = jest.fn();
const mockEmitLookupUnavailable503 = jest.fn();
const mockEmitSignerVerifyOk = jest.fn();
const mockEmitSignatureReject = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();

const SIGNER_ADDRESS = '0xSignerAddressDeadBeefDeadBeefDeadBeefDe';
const CONTRACT_ADDRESS = '0x' + 'b'.repeat(40);
// Used by S16/S29 to drive authorizedSigner mismatch flows.
const DIFFERENT_ADDRESS = '0x' + 'd'.repeat(40);

// route.ts now (Issue #210) imports `@/lib/signature/verifyReferencedTokens`,
// which begins with `import 'server-only'`. That module throws when loaded
// outside an RSC bundle, so it must be stubbed for the route require below.
jest.mock('server-only', () => ({}));

jest.mock('@/lib/config/EnvironmentValidator', () => ({
  EnvironmentValidator: {
    validate: () => ({
      SIGNER_PRIVATE_KEY: '0x' + 'a'.repeat(64),
      NEXT_PUBLIC_CONTRACT_ADDRESS: CONTRACT_ADDRESS,
      JWT_SECRET: 'x'.repeat(32),
      NODE_ENV: 'test',
    }),
  },
}));

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));

jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));

jest.mock('@/lib/observability/signatureMetrics', () => ({
  emitWarmKeyMismatch403: (...args: unknown[]) => mockEmitWarmKeyMismatch403(...args),
  emitLookupUnavailable503: (...args: unknown[]) => mockEmitLookupUnavailable503(...args),
  emitSignerVerifyOk: (...args: unknown[]) => mockEmitSignerVerifyOk(...args),
  emitSignatureReject: (...args: unknown[]) => mockEmitSignatureReject(...args),
}));

jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

jest.mock('@/lib/auth', () => ({
  verifyJWT: (...args: unknown[]) => mockVerifyJWT(...args),
  authenticateWallet: jest.fn(),
  validateNonce: jest.fn(),
  verifyNonce: jest.fn(),
  generateNonce: jest.fn(),
}));

// Spread the real viem module: route.ts needs the real `isAddressEqual`
// (#226 self-parent check), and the tests need real `HttpRequestError` (S40),
// `maxUint256` (S47-S50), and real error classes for S51's requireActual
// construction. Only `createPublicClient` / `http` are stubbed.
jest.mock('viem', () => {
  const actual = jest.requireActual('viem');
  return {
    ...actual,
    createPublicClient: (...args: unknown[]) => mockCreatePublicClient(...args),
    http: (...args: unknown[]) => mockHttp(...args),
  };
});

jest.mock('viem/accounts', () => ({
  privateKeyToAccount: (...args: unknown[]) => mockPrivateKeyToAccount(...args),
}));

jest.mock('@/lib/weather/WeatherService', () => ({
  WeatherService: jest.fn().mockImplementation(() => ({
    getWeatherWithFallback: mockGetWeatherWithFallback,
    breakerOpenForMs: mockWeatherBreakerOpenForMs,
    unavailableForMs: mockWeatherUnavailableForMs,
  })),
}));

jest.mock('@/lib/elevation/ElevationService', () => ({
  ElevationService: jest.fn().mockImplementation(() => ({
    getElevationWithFallback: mockGetElevationWithFallback,
    breakerOpenForMs: mockElevationBreakerOpenForMs,
  })),
}));

import { SecureErrorHandler } from '@/lib/errors/SecureErrorHandler';
import { parseSignatureResponse } from '@/lib/validation/apiSchemas';
import type { WeatherService } from '@/lib/weather/WeatherService';
import type { MintColorIndex } from '@/lib/weather/weatherCodes';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/signature/route') as typeof import('@/app/api/signature/route');

const AUTH_ADDRESS = '0x' + 'a'.repeat(40);
// A structurally valid 65-byte ECDSA signature (130 hex chars). The client Zod
// hex schema (`/^0x[a-fA-F0-9]+$/`) rejects the old `'0xsig'` placeholder, so the
// fixture must be real hex for `parseSignatureResponse(body)` to succeed.
const VALID_SIGNATURE = `0x${'ab'.repeat(65)}`;
const VALID_BODY = {
  address: AUTH_ADDRESS,
  latitude: 35.6789,
  longitude: 139.7654,
  text: 'hello world',
};

// A ref token minted at VALID_BODY's own coordinates (encodeTokenId), so chain
// mints clear the relay distance cap; '1' would decode to (0°, 0.000001°).
const NEAR_REF_ID = '356789000139765400';

let restoreFns: Array<() => void> = [];

beforeEach(() => {
  restoreFns.push(applyDeterministicClientIdGuards());
  // RPC_URL must be set for the happy path to reach signing.
  restoreFns.push(mockEnv({ RPC_URL: 'http://test.rpc' }));

  mockStoreCheck.mockReset();
  mockEmitSharedStoreFailure.mockReset();
  mockEmitWarmKeyMismatch403.mockReset();
  mockEmitLookupUnavailable503.mockReset();
  mockEmitSignerVerifyOk.mockReset();
  mockEmitSignatureReject.mockReset();
  mockEmitRateLimitBlocked.mockReset();
  mockVerifyJWT.mockReset();
  mockReadContract.mockReset();
  mockCreatePublicClient.mockReset();
  mockHttp.mockClear();
  mockSignTypedData.mockReset();
  mockPrivateKeyToAccount.mockReset();
  mockGetWeatherWithFallback.mockReset();
  mockGetElevationWithFallback.mockReset();

  // Stable readContract reference across every createPublicClient call.
  mockCreatePublicClient.mockReturnValue({ readContract: mockReadContract });

  // Default-success setup for the happy path; individual tests override.
  mockPrivateKeyToAccount.mockReturnValue({
    address: SIGNER_ADDRESS,
    signTypedData: mockSignTypedData,
  });
  mockSignTypedData.mockResolvedValue(VALID_SIGNATURE);
  mockVerifyJWT.mockResolvedValue({ valid: true, address: AUTH_ADDRESS });
  mockGetWeatherWithFallback.mockResolvedValue({ weather: 1, source: 'api' });
  mockGetElevationWithFallback.mockResolvedValue({ elevation: 10, source: 'gsi' });
  mockWeatherBreakerOpenForMs.mockReset().mockReturnValue(0);
  mockWeatherUnavailableForMs.mockReset().mockResolvedValue(0);
  mockElevationBreakerOpenForMs.mockReset().mockReturnValue(0);

  // Silence noisy console.error/console.warn from the route's catch branches
  // and rate-limit / service fallbacks.
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  for (const restore of restoreFns.reverse()) restore();
  restoreFns = [];
  jest.restoreAllMocks();
});

function buildSigRequest(
  body: unknown = VALID_BODY,
  options?: { cookies?: Record<string, string> },
) {
  return buildJsonRequest('POST', 'http://localhost/api/signature', body, {
    cookies: options?.cookies ?? { norosi_auth: 'jwt-token' },
  });
}

/** Convenience for basic-mint default-success RPC ordering: authorizedSigner then nonces. */
function primeBasicMintRpc(): void {
  mockReadContract
    .mockResolvedValueOnce(SIGNER_ADDRESS) // authorizedSigner()
    .mockResolvedValueOnce(BigInt(0)); // nonces()
}

describe('POST /api/signature', () => {
  it('S1: 200 happy basic mint — signature + deadline pinned exactly via Date.now+TTL', async () => {
    mockStoreCheck
      .mockResolvedValueOnce({ allowed: true, remaining: 0 }) // ip is the effective tier
      .mockResolvedValueOnce({ allowed: true, remaining: 4 }); // wallet
    primeBasicMintRpc();
    const fixedNowMs = 1_716_796_800_000;
    jest.spyOn(Date, 'now').mockReturnValue(fixedNowMs);
    restoreFns.push(mockEnv({ MINT_SIGNATURE_TTL_SECONDS: '300' }));

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // PR1B-2b: header mirrors the body requestId (one UUID per request) so the
    // client can recover a searchable incident ID from an unreadable body.
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(body.signature).toBe(VALID_SIGNATURE);
    expect(body.deadline).toBe(String(Math.floor(fixedNowMs / 1000) + 300));
    expect(body.nonce).toBe('0');
    expect(typeof body.h3Values).toBe('object');
    const h3 = body.h3Values as Record<string, string>;
    expect(h3.h3r6).toMatch(/^[0-9a-f]+$/);
    expect(h3.h3r8).toMatch(/^[0-9a-f]+$/);
    expect(h3.h3r10).toMatch(/^[0-9a-f]+$/);
    expect(h3.h3r12).toMatch(/^[0-9a-f]+$/);
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
  });

  it('S1b: both tiers exhausted together → X-RateLimit-Scope both; weather colorIndex signed as-is', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    primeBasicMintRpc();
    mockGetWeatherWithFallback.mockResolvedValue({ weather: 7, source: 'api' });

    const res = await POST(buildSigRequest(VALID_BODY));
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body.computedColorIndex).toBe(7);
    expect(body.colorIndexSource).toBe('api');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('both');
  });

  it('S1c: wallet is the effective tier → X-RateLimit-Scope wallet', async () => {
    mockStoreCheck
      .mockResolvedValueOnce({ allowed: true, remaining: 4 })
      .mockResolvedValueOnce({ allowed: true, remaining: 0 }); // wallet is the effective tier
    primeBasicMintRpc();
    mockGetWeatherWithFallback.mockResolvedValue({ weather: 7, source: 'api' });

    const res = await POST(buildSigRequest(VALID_BODY));
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body.computedColorIndex).toBe(7);
    expect(body.colorIndexSource).toBe('api');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('wallet');
  });

  // PR1A: colorIndex is always a valid MintColorIndex (0..13) in BOTH the signed
  // EIP-712 message and the response, even if a producer emits out of range.
  it('S1d: out-of-range weather colorIndex is coerced to 2 in both signed message and response', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    primeBasicMintRpc();
    // Simulate an upstream invariant violation: a raw/unmapped value > 13. Only this
    // deliberate injection casts; production/mock types stay intact.
    mockGetWeatherWithFallback.mockResolvedValue({
      weather: 61 as unknown as MintColorIndex,
      source: 'api',
    });

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(200);
    // Response now satisfies the client Zod schema (max 13) — no more "Invalid input".
    expect(parseSignatureResponse(body).success).toBe(true);
    expect(body.computedColorIndex).toBe(2);
    // The signed message carries the SAME clamped value.
    const arg = mockSignTypedData.mock.calls[0][0] as { message: { colorIndex: bigint } };
    expect(arg.message.colorIndex).toBe(BigInt(2));
    expect(arg.message.colorIndex).toBe(BigInt(body.computedColorIndex as number));
    // Coercion is logged EXACTLY once, with a CLOSED PII-free payload — exact match so a
    // future wallet/coords/raw-value addition (or an extra call/arg) fails this test.
    expect(jest.mocked(console.error).mock.calls).toEqual([
      [
        '[signature] colorIndex out of range; coerced to safe residual',
        { requestId: body.requestId, source: 'api' },
      ],
    ]);
  });

  it.each<MintColorIndex>([0, 12])(
    'S1e: in-range weather colorIndex %i passes through (signed === response)',
    async (weather) => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      primeBasicMintRpc();
      mockGetWeatherWithFallback.mockResolvedValue({ weather, source: 'api' });

      const res = await POST(buildSigRequest());
      const body = await readJson(res);

      expect(res.status).toBe(200);
      expect(parseSignatureResponse(body).success).toBe(true);
      expect(body.computedColorIndex).toBe(weather);
      const arg = mockSignTypedData.mock.calls[0][0] as { message: { colorIndex: bigint } };
      expect(arg.message.colorIndex).toBe(BigInt(weather));
      // In-range value → no coercion and no other error on the happy path.
      expect(jest.mocked(console.error)).not.toHaveBeenCalled();
      expect(mockEmitLookupUnavailable503).not.toHaveBeenCalled();
    },
  );

  // A stand-in would stay on the token for good, at coordinates that cannot be minted twice:
  // the mint is refused before any gas is spent, and the client offers the retry.
  it.each([
    ['the weather could not be fetched', { weather: 13, source: 'seasonal_default' }, false],
    ['the elevation could not be fetched', undefined, true],
  ] as const)(
    'S1m: nothing is signed when %s (503, retry in 30 s)',
    async (_label, weather, noElevation) => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      primeBasicMintRpc();
      if (weather) mockGetWeatherWithFallback.mockResolvedValue(weather);
      if (noElevation) mockGetElevationWithFallback.mockResolvedValue(null);

      const res = await POST(buildSigRequest());
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.error).toBe('SERVICE_UNAVAILABLE');
      expect(res.headers.get('Retry-After')).toBe('30');
      expect(mockEmitLookupUnavailable503).toHaveBeenCalledWith({ requestId: body.requestId });
      expect(mockSignTypedData).not.toHaveBeenCalled();
      // Closed fields only: no coordinates, no wallet.
      expect(jest.mocked(console.error).mock.calls).toEqual([
        [
          '[signature] Weather or elevation unavailable; not signing',
          {
            requestId: body.requestId,
            weatherSource: weather?.source ?? 'api',
            elevationSource: noElevation ? 'unavailable' : 'gsi',
          },
        ],
      ]);
    },
  );

  it('S1n: while the weather breaker is open, nothing is looked up or signed; the wait is what is left of it', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    primeBasicMintRpc();
    mockWeatherUnavailableForMs.mockResolvedValue(42_300);

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('43');
    expect(mockEmitLookupUnavailable503).toHaveBeenCalledWith({ requestId: body.requestId });
    // Asked for this request's point: a fresh answer for its cell would have let it through.
    expect(mockWeatherUnavailableForMs).toHaveBeenCalledWith(
      VALID_BODY.latitude,
      VALID_BODY.longitude,
    );
    // The weather would have answered 13 at once; the elevation lookup is not waited for.
    expect(mockGetWeatherWithFallback).not.toHaveBeenCalled();
    expect(mockGetElevationWithFallback).not.toHaveBeenCalled();
    expect(mockSignTypedData).not.toHaveBeenCalled();
    expect(jest.mocked(console.error).mock.calls).toEqual([
      [
        '[signature] Weather unavailable (breaker open); not signing',
        { requestId: body.requestId },
      ],
    ]);
  });

  it.each([
    ['weather', 'the weather breaker', 60_000, 0, '60'],
    ['elevation', 'the elevation breaker', 0, 45_000, '45'],
    ['weather', 'only the elevation breaker (not this failure)', 0, 45_000, '30'],
  ] as const)(
    'S1o: a %s failure waits out %s: Retry-After %s',
    async (failing, _label, weatherOpenMs, elevationOpenMs, retryAfter) => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      primeBasicMintRpc();
      if (failing === 'weather') {
        mockGetWeatherWithFallback.mockResolvedValue({ weather: 13, source: 'seasonal_default' });
      } else {
        mockGetElevationWithFallback.mockResolvedValue(null);
      }
      // Closed when the request starts (the pre-check passes); this lookup's failure may be what
      // opened it.
      mockWeatherBreakerOpenForMs.mockReturnValue(weatherOpenMs);
      mockElevationBreakerOpenForMs.mockReturnValue(elevationOpenMs);

      const res = await POST(buildSigRequest());

      expect(res.status).toBe(503);
      expect(res.headers.get('Retry-After')).toBe(retryAfter);
      expect(mockEmitLookupUnavailable503).toHaveBeenCalledTimes(1);
      expect(mockSignTypedData).not.toHaveBeenCalled();
    },
  );

  // The route gives its lookups 13 s from the start of the request. A lookup the budget cuts
  // short answers with a stand-in (no elevation, weather 13), which is never signed (S1m).
  describe('the time budget', () => {
    const BUDGET_MS = 13_000;
    /** The first step (the rate-limit store) answers only after `ms`. */
    const slowFirstStep = (ms: number) =>
      mockStoreCheck
        .mockImplementationOnce(
          () => new Promise((resolve) => setTimeout(() => resolve(ALLOWED_STORE), ms)),
        )
        .mockResolvedValueOnce(ALLOWED_STORE);

    beforeEach(() => {
      jest.useFakeTimers();
      primeBasicMintRpc();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('S1f: when the steps before left under 3 s, nothing is looked up or signed (503, retry soon)', async () => {
      slowFirstStep(11_000); // 2 s of the budget are left

      const pending = POST(buildSigRequest());
      await jest.advanceTimersByTimeAsync(11_000);
      const res = await pending;
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.error).toBe('SERVICE_UNAVAILABLE');
      // The slowness was ours: the client may retry in seconds, not the default minute.
      expect(res.headers.get('Retry-After')).toBe('5');
      expect(mockEmitLookupUnavailable503).not.toHaveBeenCalled(); // our slowness, not an outage
      // The services were not asked, so their breakers cannot count this against them.
      expect(mockGetElevationWithFallback).not.toHaveBeenCalled();
      expect(mockGetWeatherWithFallback).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
      expect(jest.mocked(console.error).mock.calls).toEqual([
        ['[signature] Time budget exceeded before the lookups', { requestId: body.requestId }],
      ]);
    });

    it('S1g: a request that needed 9 s before the lookups still gets them (the budget is not 10 s)', async () => {
      slowFirstStep(9_000); // 4 s left: under the old 10 s budget this request had 1 s

      const pending = POST(buildSigRequest());
      await jest.advanceTimersByTimeAsync(9_000);
      const res = await pending;
      const body = await readJson(res);

      expect(res.status).toBe(200);
      expect(mockGetElevationWithFallback).toHaveBeenCalledTimes(1);
      expect(mockGetWeatherWithFallback).toHaveBeenCalledTimes(1);
      expect(body.computedColorIndex).toBe(1); // what Open-Meteo answered, not a stand-in
    });

    it('S1h: elevation and weather are looked up together, each with the whole remaining budget', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      let answerElevation!: (v: { elevation: number; source: string }) => void;
      mockGetElevationWithFallback.mockImplementation(
        () => new Promise((resolve) => (answerElevation = resolve)),
      );

      const pending = POST(buildSigRequest());
      await jest.advanceTimersByTimeAsync(0);
      // The weather lookup has started although elevation has not answered yet: one after
      // the other, a slow elevation service used to leave the weather lookup no time at all.
      expect(mockGetElevationWithFallback).toHaveBeenCalledTimes(1);
      expect(mockGetWeatherWithFallback).toHaveBeenCalledTimes(1);

      answerElevation({ elevation: 10, source: 'gsi' });
      const res = await pending;
      expect(res.status).toBe(200);
    });

    it('S1i: a service that has not answered when the budget ends had its chance — the mint is refused, not signed with its stand-in', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      // What the real WeatherService returns when its lookup is ended by the caller's signal
      // with nothing cached. It had the whole budget: this is "the weather could not be fetched".
      mockGetWeatherWithFallback.mockImplementation(async (_lat, _lon, signal) => {
        await new Promise<void>((resolve) =>
          signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
        return { weather: 13, source: 'seasonal_default' };
      });

      const pending = POST(buildSigRequest());
      await jest.advanceTimersByTimeAsync(BUDGET_MS - 1);
      expect(mockSignTypedData).not.toHaveBeenCalled(); // still waiting for the weather
      await jest.advanceTimersByTimeAsync(1);
      const res = await pending;

      expect(res.status).toBe(503);
      expect(res.headers.get('Retry-After')).toBe('30');
      expect(mockEmitLookupUnavailable503).toHaveBeenCalledTimes(1);
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it('S1j: both contract reads keep one retry of their own (tries of 2 s)', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      const res = await POST(buildSigRequest());

      expect(res.status).toBe(200);
      // authorizedSigner() before the lookups and nonces() after them. One retry absorbs a
      // single failed call; viem's default is four tries of 10 s.
      expect(mockHttp.mock.calls.map((call) => call[1])).toEqual([
        { timeout: 2_000, retryCount: 1 },
        { timeout: 2_000, retryCount: 1 },
      ]);
    });

    // The transport's options do not bound a read (viem waits out a Retry-After header before
    // its retry, without a limit). The route's own deadline does, whatever the read is doing.
    it('S1k: a signer read that does not come back is given up on after 4 s (503), and its late failure is harmless', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      mockReadContract.mockReset();
      // …and when it does come back, 30 s later, it fails.
      mockReadContract.mockImplementationOnce(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error('late 429')), 30_000)),
      );

      let settled = false;
      const pending = POST(buildSigRequest()).finally(() => {
        settled = true;
      });
      await jest.advanceTimersByTimeAsync(3_999);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const res = await pending;
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.message).toBe('Unable to verify signer authority. Please try again.');
      expect(mockSignTypedData).not.toHaveBeenCalled();
      expect(jest.mocked(console.error).mock.calls).toEqual([
        [
          '[signature] Signer verification failed',
          { requestId: body.requestId, errorName: 'RpcReadDeadline' },
        ],
      ]);
      // The abandoned read fails after the response was sent: nothing may throw.
      await jest.advanceTimersByTimeAsync(30_000);
    });

    it('S1l: a nonce read that does not come back is given up on after 4 s (503), nothing signed', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      mockReadContract.mockReset();
      mockReadContract
        .mockResolvedValueOnce(SIGNER_ADDRESS) // authorizedSigner()
        .mockImplementationOnce(() => new Promise(() => {})); // nonces() never answers

      const pending = POST(buildSigRequest());
      await jest.advanceTimersByTimeAsync(4_000);
      const res = await pending;
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.message).toBe('Unable to fetch nonce from blockchain. Please try again.');
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });
  });

  it('S2: IP 429', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'signature', kind: 'ip' },
      expect.any(String),
    );
  });

  it('S3: IP store throw -> 503 (fail-closed) and emit fires once', async () => {
    const err = new Error('redis down');
    mockStoreCheck.mockRejectedValueOnce(err);

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.retryAfter).toBe(60);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', err);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'signature', kind: 'ip' },
      expect.any(String),
    );
  });

  it('S4: 401 when norosi_auth cookie is missing', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);

    const res = await POST(buildSigRequest(VALID_BODY, { cookies: {} }));
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // PR1B-2b: the 401's requestId is also mirrored into the header.
    expect(res.headers.get('X-Request-Id')).toBe(body.requestId);
    expect(body.error).toBe('AUTHENTICATION_FAILED');
    expect(body.message).toBe('Valid authentication token required');
  });

  it('S5: 401 when verifyJWT reports invalid', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockVerifyJWT.mockResolvedValueOnce({ valid: false });

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body.message).toBe('Authentication token is invalid or expired');
  });

  it('S6: wallet 429', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('wallet');
    expect(body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(body.retryAfter).toBe(42);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'signature', kind: 'wallet' },
      expect.any(String),
    );
  });

  it('S7: wallet store throw -> 503; emit fires once', async () => {
    const err = new Error('redis down (wallet)');
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockRejectedValueOnce(err);

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.retryAfter).toBe(60);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith('rate-limit-check', err);
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'signature', kind: 'wallet' },
      expect.any(String),
    );
  });

  it('S8: 401 when body.address (lower-cased) does not match the JWT address', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    mockVerifyJWT.mockResolvedValueOnce({ valid: true, address: '0xdead' });

    const res = await POST(buildSigRequest({ ...VALID_BODY, address: '0xBEEF' }));
    const body = await readJson(res);

    expect(res.status).toBe(401);
    expect(body.message).toBe('Token address does not match request address');
  });

  it('S9: 400 when address is missing / not a string', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const res = await POST(buildSigRequest({ ...VALID_BODY, address: undefined as unknown }));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe('VALIDATION_FAILED');
  });

  it('S10: 400 with details[] when latitude is out of range (real GeographicValidator)', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const res = await POST(buildSigRequest({ ...VALID_BODY, latitude: 999 }));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.message).toBe('Invalid coordinates');
    expect(Array.isArray(body.details)).toBe(true);
  });

  it('S11: 400 when text > 54 chars', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const res = await POST(buildSigRequest({ ...VALID_BODY, text: 'a'.repeat(55) }));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.message).toBe('Text must be 54 characters or less');
  });

  it.each([
    ['NUL', 'a\u0000b'],
    ['U+0008 (last before tab)', 'a\u0008b'],
    ['vertical tab', 'a\u000bb'],
    ['form feed', 'a\u000cb'],
    ['U+000E (first after CR)', 'a\u000eb'],
    ['ESC', 'a\u001bb'],
    ['U+001F (last C0)', 'a\u001fb'],
    ['U+FFFE', 'a\ufffeb'],
    ['U+FFFF', 'a\uffffb'],
    ['unpaired high surrogate', 'a\ud83db'],
    ['unpaired low surrogate', 'a\ude00b'],
  ])('S11b: 400 when text contains an XML-illegal character (%s)', async (_label, text) => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const res = await POST(buildSigRequest({ ...VALID_BODY, text }));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.message).toBe('Text contains unsupported control characters');
  });

  it.each([
    ['newline', 'a\nb'],
    ['CR', 'a\rb'],
    ['tab', 'a\tb'],
    ['space (first after C0)', 'a b'],
    ['emoji (a surrogate PAIR)', 'a🌅b'],
    ['U+FFFD (last before U+FFFE)', 'a\ufffdb'],
  ])('S11c: text with %s is signed', async (_label, text) => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
    primeBasicMintRpc();

    const res = await POST(buildSigRequest({ ...VALID_BODY, text }));
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body.signature).toBe(VALID_SIGNATURE);
  });

  it('S12: 400 chain-mint when refAddresses is not an array (but refTokenIds present)', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const res = await POST(buildSigRequest({ ...VALID_BODY, refAddresses: 'x', refTokenIds: [1] }));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect((body.message as string).toLowerCase()).toContain('arrays');
  });

  it('S13: 400 chain-mint when ref array lengths mismatch (exactly-one rule, Issue #226)', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const res = await POST(
      buildSigRequest({
        ...VALID_BODY,
        refAddresses: ['0xA'],
        refTokenIds: [1, 2],
      }),
    );
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect((body.message as string).toLowerCase()).toContain('exactly one');
  });

  it('S14: 400 chain-mint when more than one reference (Issue #226 — was max-10)', async () => {
    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

    const refAddresses = Array.from({ length: 11 }, (_, i) => `0x${String(i).padStart(40, '0')}`);
    const refTokenIds = Array.from({ length: 11 }, (_, i) => i + 1);

    const res = await POST(buildSigRequest({ ...VALID_BODY, refAddresses, refTokenIds }));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect((body.message as string).toLowerCase()).toContain('exactly one');
    expect(mockReadContract).not.toHaveBeenCalled();
  });

  it('S15: 400 chain-mint when ownerOf reverts (referenced token does not exist)', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    mockReadContract.mockRejectedValueOnce(new Error('ERC721: invalid token ID'));

    const res = await POST(
      buildSigRequest({
        ...VALID_BODY,
        // Self-contract address so the count / format / self checks (Issue
        // #210, #226) pass and the ownerOf revert is what produces the 400.
        refAddresses: [CONTRACT_ADDRESS],
        refTokenIds: [NEAR_REF_ID],
      }),
    );
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(body.message as string).toContain('does not exist');
  });

  it('S16: 403 when contract authorizedSigner does not match signer.address', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    mockReadContract.mockResolvedValueOnce(DIFFERENT_ADDRESS); // authorizedSigner()

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(403);
    expect(body.error).toBe('AUTHENTICATION_FAILED');
  });

  it('S17: 503 when authorizedSigner() RPC throws (non-rate-limit 503; no retryAfter)', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    // Any signer-read error (post-#155 there is no fallback) ends at the
    // outer 503 path.
    mockReadContract.mockRejectedValueOnce(new Error('rpc 500'));

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(body.retryAfter).toBeUndefined();
    expect(res.headers.get('Retry-After')).toBeNull();
  });

  it('S18: 503 when nonces() RPC throws (after authorizedSigner check + services succeed)', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    mockReadContract
      .mockResolvedValueOnce(SIGNER_ADDRESS) // authorizedSigner ok
      .mockRejectedValueOnce(new Error('rpc 500')); // nonces fails

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
  });

  it('S19: 503 RPC not configured when RPC_URL is unset (weather/elev still succeed)', async () => {
    // Override the beforeEach RPC_URL setup.
    restoreFns.push(mockEnv({ RPC_URL: undefined }));
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const res = await POST(buildSigRequest());
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.message).toBe('RPC not configured');
      expect(body.retryAfter).toBeUndefined();
      // PR1B-2b: this explicit 503 previously logged NOTHING, so the incident
      // ID shown to the user did not exist anywhere in CloudWatch. The log
      // must carry the same requestId as the response body.
      expect(errorSpy).toHaveBeenCalledWith(
        '[signature] RPC not configured',
        expect.objectContaining({ requestId: body.requestId }),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('S20: chain-mint happy — primaryType=MintWithChain, message contains refAddresses/refTokenIds', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    mockReadContract
      .mockResolvedValueOnce('0x' + 'c'.repeat(40)) // ownerOf for ref token
      .mockResolvedValueOnce(SIGNER_ADDRESS) // authorizedSigner()
      .mockResolvedValueOnce(BigInt(0)); // nonces()

    // Issue #226: the single reference must be the NOROSI contract itself.
    const res = await POST(
      buildSigRequest({
        ...VALID_BODY,
        refAddresses: [CONTRACT_ADDRESS],
        refTokenIds: [NEAR_REF_ID],
      }),
    );

    expect(res.status).toBe(200);
    expect(mockSignTypedData).toHaveBeenCalledTimes(1);
    const arg = mockSignTypedData.mock.calls[0][0] as {
      primaryType: string;
      message: { refAddresses: string[]; refTokenIds: bigint[] };
    };
    expect(arg.primaryType).toBe('MintWithChain');
    expect(arg.message.refAddresses).toEqual([CONTRACT_ADDRESS]);
    expect(arg.message.refTokenIds).toEqual([BigInt(NEAR_REF_ID)]);

    // Issue #210: the ref-verify transport (the FIRST http() call, before the
    // authorizedSigner and nonces clients) must disable retries so a slow ref
    // can't multiply past the time budget.
    expect(mockHttp).toHaveBeenNthCalledWith(
      1,
      'http://test.rpc',
      expect.objectContaining({ retryCount: 0 }),
    );
  });

  it('S21: 429 body shape includes error/message/retryAfter/requestId/timestamp', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expect(body).toEqual(
      expect.objectContaining({
        error: 'RATE_LIMIT_EXCEEDED',
        message: expect.any(String),
        retryAfter: 42,
        timestamp: expect.any(String),
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    );
  });

  it('S22: 503 (wallet store throw) body shape + Retry-After header', async () => {
    mockStoreCheck
      .mockResolvedValueOnce(ALLOWED_STORE)
      .mockRejectedValueOnce(new Error('redis down'));

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'SERVICE_UNAVAILABLE',
        message: expect.any(String),
        retryAfter: 60,
        timestamp: expect.any(String),
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    );
  });

  it('S23: signTypedData throw -> SecureErrorHandler.handleError; status 500 + SERVICE_UNAVAILABLE body', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    primeBasicMintRpc();
    mockSignTypedData.mockRejectedValueOnce(new Error('sign boom'));
    const handleErrorSpy = jest.spyOn(SecureErrorHandler, 'handleError');

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(handleErrorSpy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    // Finding 4: the SecureErrorHandler catch path is also no-store.
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
    expect(typeof body.message).toBe('string');
    expect(typeof body.requestId).toBe('string');
  });

  it('S24: bucket keys are the hashed sig:ip:<ip> + sig:wallet:<authAddress> buckets', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    primeBasicMintRpc();

    await POST(buildSigRequest());

    expect(mockStoreCheck).toHaveBeenCalledTimes(2);
    expect(mockStoreCheck).toHaveBeenNthCalledWith(
      1,
      rateLimitStoreKey('SIGNATURE_IP', '127.0.0.1'),
      20,
      60000,
    );
    expect(mockStoreCheck).toHaveBeenNthCalledWith(
      2,
      rateLimitStoreKey('SIGNATURE_WALLET', AUTH_ADDRESS),
      5,
      60000,
    );
  });

  // ===== authorizedSigner() verification failure path (#151; shim removed in #155) =====
  // Any signer-read error ends at the outer 503 path. S25/S25b/S26 (the pre-#151
  // owner() fallback shim coverage) were deleted with the shim; S51 pins the
  // fail-closed behavior for the old ZeroDataError input.

  it('S27: 503 — authorizedSigner() RPC outage ends at the single catch', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
    // Generic network error → 503. owner() is never read post-#155, so no
    // second readContract value is mocked.
    mockReadContract.mockRejectedValueOnce(new Error('network timeout'));

    const res = await POST(buildSigRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(body.error).toBe('SERVICE_UNAVAILABLE');
  });

  // ===== Issue #153 Phase 4: signature observability metrics =====
  // Hard gates: the alarmed WarmKeyMismatch403 must fire ONLY from the warm-key
  // branch (never from a 401/429/400), the dangerous mismatch must surface as a
  // 403 metric and not hide as a 503, SignerVerifyOk stays as the positive-
  // liveness counter (the #155 gate concluded; the fallback metric was removed
  // with the shim), and the store-unavailable 503 must NOT count as a
  // SignatureReject (it belongs to SharedStoreFailure).
  describe('observability metrics (Issue #153 Phase 4)', () => {
    it('S28: happy success emits SignerVerifyOk only (positive liveness)', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      primeBasicMintRpc();

      const res = await POST(buildSigRequest());

      expect(res.status).toBe(200);
      expect(mockEmitSignerVerifyOk).toHaveBeenCalledTimes(1);
      expect(mockEmitWarmKeyMismatch403).not.toHaveBeenCalled();
      expect(mockEmitSignatureReject).not.toHaveBeenCalled();
    });

    it('S29: warm-key mismatch (returned addr) emits WarmKeyMismatch403, not 503 nor VerifyOk', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      mockReadContract.mockResolvedValueOnce(DIFFERENT_ADDRESS); // authorizedSigner() != signer

      const res = await POST(buildSigRequest());

      expect(res.status).toBe(403);
      expect(mockEmitWarmKeyMismatch403).toHaveBeenCalledTimes(1);
      expect(mockEmitSignerVerifyOk).not.toHaveBeenCalled();
      expect(mockEmitSignatureReject).not.toHaveBeenCalled();
    });

    it('S32: authorizedSigner() RPC throw → 503 emits NO signature security metric', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      mockReadContract.mockRejectedValueOnce(new Error('rpc 500')); // → outer 503

      const res = await POST(buildSigRequest());

      expect(res.status).toBe(503);
      expect(mockEmitWarmKeyMismatch403).not.toHaveBeenCalled();
      expect(mockEmitSignerVerifyOk).not.toHaveBeenCalled();
    });

    it('S33: no-JWT 401 emits SignatureReject(auth), never the alarmed metric', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE); // ip passes; no wallet check reached

      const res = await POST(buildSigRequest(VALID_BODY, { cookies: {} }));

      expect(res.status).toBe(401);
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('auth', {
        requestId: expect.any(String),
      });
      expect(mockEmitWarmKeyMismatch403).not.toHaveBeenCalled();
    });

    it('S34: IP 429 uses only the central rate-limit metric', async () => {
      mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

      const res = await POST(buildSigRequest());

      expect(res.status).toBe(429);
      expect(mockEmitSignatureReject).not.toHaveBeenCalled();
      expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
      expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
        'limit-exceeded',
        { stage: 'test', routeOperation: 'signature', kind: 'ip' },
        expect.any(String),
      );
    });

    it('S35: rate-limit store-unavailable 503 stays out of SignatureReject', async () => {
      mockStoreCheck.mockRejectedValueOnce(new Error('upstash down')); // → store-unavailable 503

      const res = await POST(buildSigRequest());

      expect(res.status).toBe(503);
      expect(mockEmitSignatureReject).not.toHaveBeenCalled();
      expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
      expect(mockEmitRateLimitBlocked).toHaveBeenCalledTimes(1);
    });

    it('S36: validation 400 emits SignatureReject(validation)', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);

      const res = await POST(buildSigRequest({ ...VALID_BODY, text: 42 }));

      expect(res.status).toBe(400);
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('validation', {
        requestId: expect.any(String),
      });
      expect(mockEmitWarmKeyMismatch403).not.toHaveBeenCalled();
    });

    it('S37: address mismatch 401 emits SignatureReject(address-mismatch)', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);

      const res = await POST(buildSigRequest({ ...VALID_BODY, address: '0x' + 'c'.repeat(40) }));

      expect(res.status).toBe(401);
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('address-mismatch', {
        requestId: expect.any(String),
      });
    });
  });

  // Issue #210: chain-mint reference hardening.
  describe('Issue #210 — reference hardening', () => {
    it('S38: 400 chain-mint when a refAddress is not a valid EVM address (no RPC call)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: ['0xA'], // malformed — too short
          refTokenIds: [NEAR_REF_ID],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect((body.message as string).toLowerCase()).toContain('valid ethereum address');
      // Element validation must short-circuit BEFORE any ownerOf RPC call.
      expect(mockReadContract).not.toHaveBeenCalled();
    });

    it('S39: 503 chain-mint when reference verification exceeds the time budget', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
      // Tiny budget + a never-resolving ownerOf → AbortSignal.timeout fires and
      // raceAbort rejects deterministically (resolves only via abort).
      restoreFns.push(mockEnv({ MINT_REF_VERIFY_BUDGET_MS: '20' }));
      mockReadContract.mockImplementation(() => new Promise(() => {}));

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: [CONTRACT_ADDRESS],
          refTokenIds: [NEAR_REF_ID],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.error).toBe('SERVICE_UNAVAILABLE');
      // A budget timeout is a service condition, not a benign reject.
      expect(mockEmitSignatureReject).not.toHaveBeenCalled();
    });

    it('S40: 503 (not terminal 400) when ownerOf hits a transient RPC error', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      // ownerOf is the first readContract call for a chain mint. A provider blip
      // (HTTP 500) must surface as a retryable 503, NOT "token does not exist".
      mockReadContract.mockRejectedValueOnce(
        new HttpRequestError({ status: 500, url: 'http://test.rpc' }),
      );

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: [CONTRACT_ADDRESS],
          refTokenIds: [NEAR_REF_ID],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.error).toBe('SERVICE_UNAVAILABLE');
      expect((body.message as string).toLowerCase()).not.toContain('does not exist');
      expect(mockEmitSignatureReject).not.toHaveBeenCalled();
    });
  });

  // Issue #226: mirror the contract's _extractSingleSelfParent (#59 policy E)
  // — exactly one reference, and it must be the NOROSI contract itself.
  // Anything else would receive an EIP-712 signature guaranteed to revert
  // on-chain (MintRefMustBeSingle / FirstReferenceMustBeSelf).
  describe('Issue #226 — single self-parent enforcement', () => {
    it('S41: 400 chain-mint when both ref arrays are empty (previously signed → on-chain revert)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(buildSigRequest({ ...VALID_BODY, refAddresses: [], refTokenIds: [] }));
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect((body.message as string).toLowerCase()).toContain('exactly one');
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('validation', {
        requestId: expect.any(String),
      });
      expect(mockReadContract).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it('S42: 400 chain-mint with two refs even when every OLD check passes (equal length, self addresses)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: [CONTRACT_ADDRESS, CONTRACT_ADDRESS],
          refTokenIds: ['1', '2'],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect((body.message as string).toLowerCase()).toContain('exactly one');
      expect(mockReadContract).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it('S43: 400 chain-mint when the single ref is not the NOROSI contract (no RPC call)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: ['0x' + 'e'.repeat(40)], // well-formed but foreign
          refTokenIds: [NEAR_REF_ID],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect(body.message as string).toContain('NOROSI contract');
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('validation', {
        requestId: expect.any(String),
      });
      // The self check must fire BEFORE any ownerOf RPC call.
      expect(mockReadContract).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it('S44: 200 when the self ref differs only in casing — payload keeps client bytes', async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      mockReadContract
        .mockResolvedValueOnce('0x' + 'c'.repeat(40)) // ownerOf for ref token
        .mockResolvedValueOnce(SIGNER_ADDRESS) // authorizedSigner()
        .mockResolvedValueOnce(BigInt(0)); // nonces()

      // Uppercase-hex variant of CONTRACT_ADDRESS ('0x' + 'b'.repeat(40)):
      // isAddressEqual must accept it, and the signed payload must keep the
      // client-sent bytes verbatim (no normalization).
      const UPPER_SELF = '0x' + 'B'.repeat(40);
      const res = await POST(
        buildSigRequest({ ...VALID_BODY, refAddresses: [UPPER_SELF], refTokenIds: [NEAR_REF_ID] }),
      );

      expect(res.status).toBe(200);
      expect(mockSignTypedData).toHaveBeenCalledTimes(1);
      const arg = mockSignTypedData.mock.calls[0][0] as {
        primaryType: string;
        message: { refAddresses: string[]; refTokenIds: bigint[] };
      };
      expect(arg.primaryType).toBe('MintWithChain');
      expect(arg.message.refAddresses).toEqual([UPPER_SELF]);
      expect(arg.message.refTokenIds).toEqual([BigInt(NEAR_REF_ID)]);
    });

    it('S45: 400 when refAddresses is sent without refTokenIds (previously signed a plain Mint)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(buildSigRequest({ ...VALID_BODY, refAddresses: [CONTRACT_ADDRESS] }));
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect((body.message as string).toLowerCase()).toContain('provided together');
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('validation', {
        requestId: expect.any(String),
      });
      // The dangerous legacy behavior: this used to fall through to a plain
      // Mint signature, silently dropping the intended parent link.
      expect(mockSignTypedData).not.toHaveBeenCalled();
      expect(mockReadContract).not.toHaveBeenCalled();
    });

    it('S46: 400 when refTokenIds is sent without refAddresses (XOR mirror)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(buildSigRequest({ ...VALID_BODY, refTokenIds: [NEAR_REF_ID] }));
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect((body.message as string).toLowerCase()).toContain('provided together');
      expect(mockSignTypedData).not.toHaveBeenCalled();
      expect(mockReadContract).not.toHaveBeenCalled();
    });
  });

  // Issue #303: refTokenIds[0] format. Non-numeric input previously either
  // masqueraded as a "token does not exist" 400 (BigInt threw inside the
  // verifier's try, RPC_URL set) or crashed to a 500 at payload build
  // (RPC_URL unset). Canonical decimal uint256 strings only.
  describe('Issue #303 — refTokenId format validation', () => {
    it.each([
      ['non-numeric', 'abc'],
      ['decimal fraction', '1.5'],
      ['negative', '-1'],
      ['leading zero', '01'],
      ['79 digits (over length gate)', '1' + '0'.repeat(78)],
      ['78 digits but > maxUint256', (maxUint256 + BigInt(1)).toString()],
    ])('S47: 400 chain-mint when refTokenId is %s (no RPC, no signing)', async (_label, id) => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(
        buildSigRequest({ ...VALID_BODY, refAddresses: [CONTRACT_ADDRESS], refTokenIds: [id] }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect(body.message as string).toContain('canonical decimal uint256');
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('validation', {
        requestId: expect.any(String),
      });
      expect(mockReadContract).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it('S48: 400 chain-mint when refTokenId is a JSON number (canonical strings only)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      // Numbers are rejected: the API contract is string token IDs, and JSON
      // numbers silently lose precision above 2^53.
      const res = await POST(
        buildSigRequest({ ...VALID_BODY, refAddresses: [CONTRACT_ADDRESS], refTokenIds: [1] }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect(body.message as string).toContain('canonical decimal uint256');
      expect(mockReadContract).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it("S49: 200 for tokenId '0' (encodeTokenId(0,0) = 0) — verifier receives bigint", async () => {
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      mockReadContract
        .mockResolvedValueOnce('0x' + 'c'.repeat(40)) // ownerOf for ref token
        .mockResolvedValueOnce(SIGNER_ADDRESS) // authorizedSigner()
        .mockResolvedValueOnce(BigInt(0)); // nonces()

      // Minting next to (0°, 0°) keeps token 0 inside the relay distance cap.
      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          latitude: 0.001,
          longitude: 0.001,
          refAddresses: [CONTRACT_ADDRESS],
          refTokenIds: ['0'],
        }),
      );

      expect(res.status).toBe(200);
      expect(mockSignTypedData).toHaveBeenCalledTimes(1);
      const arg = mockSignTypedData.mock.calls[0][0] as {
        primaryType: string;
        message: { refTokenIds: bigint[] };
      };
      expect(arg.primaryType).toBe('MintWithChain');
      expect(arg.message.refTokenIds).toEqual([BigInt(0)]);
      // Issue #303 structural fix: the verifier now receives bigint token IDs
      // (conversion happens in the route AFTER format validation).
      expect(mockReadContract.mock.calls[0][0]).toEqual(
        expect.objectContaining({ functionName: 'ownerOf', args: [BigInt(0)] }),
      );
    });

    it('S50: maxUint256 exactly passes the format gate, then fails as an unmintable id', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: [CONTRACT_ADDRESS],
          refTokenIds: [maxUint256.toString()],
        }),
      );
      const body = await readJson(res);

      // The existence error (not the format one) proves the 78-digit boundary
      // value cleared the format check; it encodes no coordinates, so the relay
      // distance check rejects it before any ownerOf read.
      expect(res.status).toBe(400);
      expect(body.message as string).toContain('does not exist');
      expect(mockReadContract).not.toHaveBeenCalled();
    });
  });

  // Relay distance cap: the parent's mint position is encoded in its token id,
  // and neither the contract nor (previously) this route bounded the distance.
  describe('relay distance cap', () => {
    it('S52: 400 chain-mint when the ref token is far away (Tokyo → Paris), no RPC, no signing', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
      const PARIS_REF_ID = '488566000002352200'; // encodeTokenId(48.8566°, 2.3522°)

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          refAddresses: [CONTRACT_ADDRESS],
          refTokenIds: [PARIS_REF_ID],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.error).toBe('VALIDATION_FAILED');
      expect(body.message as string).toContain('too far');
      expect(mockEmitSignatureReject).toHaveBeenCalledWith('validation', {
        requestId: expect.any(String),
      });
      expect(mockReadContract).not.toHaveBeenCalled();
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });

    it('S53: 400 for a near-antipodal ref (haversine rounding once produced NaN and passed)', async () => {
      mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
      // (-0.791919°, -40.2346°), ~20,015 km from the claimed (0.791919°, 139.7654°).
      const ANTIPODAL_REF_ID = '300007919190040234600';

      const res = await POST(
        buildSigRequest({
          ...VALID_BODY,
          latitude: 0.791919,
          longitude: 139.7654,
          refAddresses: [CONTRACT_ADDRESS],
          refTokenIds: [ANTIPODAL_REF_ID],
        }),
      );
      const body = await readJson(res);

      expect(res.status).toBe(400);
      expect(body.message as string).toContain('too far');
      expect(mockSignTypedData).not.toHaveBeenCalled();
    });
  });

  // ===== Issue #155 — pre-#151 owner() fallback shim REMOVED =====
  // Removal is gated on the CloudWatch check (SignerOwnerFallback == 0 AND
  // SignerVerifyOk > 0 over ≥7 prod-traffic days; recorded in PR #305).
  // A pre-#151 contract (authorizedSigner() returns
  // 0x → viem throws a wrapped ContractFunctionZeroDataError) must now fail
  // CLOSED at the outer 503 path with NO second owner() read. Reuses the exact
  // wrapped-error construction the deleted S25b pinned (readContract wraps the
  // cause in ContractFunctionExecutionError; the ZeroDataError is reachable
  // only via the cause chain).
  describe('Issue #155 — owner() fallback removed', () => {
    it('S51: wrapped ContractFunctionExecutionError(ZeroDataError) → 503, exactly ONE signer read (no owner() fallback)', async () => {
      const { ContractFunctionZeroDataError, ContractFunctionExecutionError } =
        jest.requireActual('viem');
      const wrapped = new ContractFunctionExecutionError(
        new ContractFunctionZeroDataError({ functionName: 'authorizedSigner' }),
        {
          abi: [
            {
              type: 'function',
              name: 'authorizedSigner',
              stateMutability: 'view',
              inputs: [],
              outputs: [{ name: '', type: 'address' }],
            },
          ],
          contractAddress: '0x0000000000000000000000000000000000000000' as `0x${string}`,
          functionName: 'authorizedSigner',
          args: [],
        },
      );
      mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE).mockResolvedValueOnce(ALLOWED_STORE);
      // Plain mint (VALID_BODY, no refs) so the FIRST readContract call is the
      // authorizedSigner() check — chain mints would put ownerOf first.
      mockReadContract.mockRejectedValueOnce(wrapped);

      const res = await POST(buildSigRequest());
      const body = await readJson(res);

      expect(res.status).toBe(503);
      expect(body.error).toBe('SERVICE_UNAVAILABLE');
      // ONE call total: the authorizedSigner read. A second call would mean an
      // owner() fallback crept back in.
      expect(mockReadContract).toHaveBeenCalledTimes(1);
      expect(mockEmitSignerVerifyOk).not.toHaveBeenCalled();
      expect(mockEmitWarmKeyMismatch403).not.toHaveBeenCalled();
    });
  });
});
