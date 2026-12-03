/** @jest-environment node */
/**
 * PR1B-SIGNAL — POST /api/signals idempotency integration contract.
 *
 * The shared rate-limit store is the only rate-limit mock, so the real
 * checkRateLimitPolicy/rateLimitErrorResponse path remains covered. DynamoDB is
 * mocked at the signalStore boundary; its transaction semantics have a dedicated
 * store test.
 */
import {
  ALLOWED_STORE,
  OVER_LIMIT_STORE,
  applyDeterministicClientIdGuards,
  buildJsonRequest,
  expectRateLimitHeaders,
  readJson,
} from '@/test-utils/apiRoute';
import { rateLimitStoreKey } from '@/lib/rateLimit/policies.server';
import { NextRequest } from 'next/server';
import type { Signal } from '@/types';
import { tokenIdToGraphBytesHex } from '@/utils/tokenId';

jest.mock('server-only', () => ({}));

const mockStoreCheck = jest.fn();
const mockEmitRateLimitBlocked = jest.fn();
jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({ check: mockStoreCheck }),
}));
jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: jest.fn(),
}));
jest.mock('@/lib/observability/rateLimitMetrics', () => ({
  emitRateLimitBlocked: (...args: unknown[]) => mockEmitRateLimitBlocked(...args),
}));

const mockLatLngToCell = jest.fn();
const mockIsValidCell = jest.fn();
jest.mock('h3-js', () => ({
  latLngToCell: (...args: unknown[]) => mockLatLngToCell(...args),
  isValidCell: (...args: unknown[]) => mockIsValidCell(...args),
}));

const mockCreateSignalIdempotently = jest.fn();
const mockFindIdempotentSignal = jest.fn();
const mockGetSignal = jest.fn();
const mockQuerySignalsByH3R8 = jest.fn();
const mockQuerySignalsByH3R6 = jest.fn();

jest.mock('@/lib/dynamodb/signalStore', () => {
  class ExpiredParentError extends Error {}
  class SignalIdempotencyConflictError extends Error {}
  class SignalIdempotencyResultGoneError extends Error {}

  return {
    createSignalIdempotently: (...args: unknown[]) => mockCreateSignalIdempotently(...args),
    findIdempotentSignal: (...args: unknown[]) => mockFindIdempotentSignal(...args),
    getSignal: (...args: unknown[]) => mockGetSignal(...args),
    querySignalsByH3R8: (...args: unknown[]) => mockQuerySignalsByH3R8(...args),
    querySignalsByH3R6: (...args: unknown[]) => mockQuerySignalsByH3R6(...args),
    ExpiredParentError,
    SignalIdempotencyConflictError,
    SignalIdempotencyResultGoneError,
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GET, POST } = require('../route') as typeof import('../route');
const mockedSignalStore = jest.requireMock('@/lib/dynamodb/signalStore') as {
  ExpiredParentError: new () => Error;
  SignalIdempotencyConflictError: new () => Error;
  SignalIdempotencyResultGoneError: new () => Error;
};

const URL = 'http://localhost/api/signals';
const KEY = '123e4567-e89b-42d3-a456-426614174000';
const REQUEST_ID = '11111111-2222-4333-8444-555555555555';
const VALID_BODY = {
  latitude: 35.6789,
  longitude: 139.7654,
  message: 'hello',
};

const SIGNAL: Signal = {
  signalId: 'sig_created',
  latitude: 35_678_900,
  longitude: 139_765_400,
  quadrant: 0,
  h3r6: 'h3-r6',
  h3r8: 'h3-r8',
  h3r10: 'h3-r10',
  h3r12: 'h3-r12',
  message: 'hello',
  colorIndex: 13,
  rootId: 'sig_created',
  rootType: 'signal',
  createdAt: 1_000_000,
  expiresAt: 1_003_600,
};

function request(body: unknown = VALID_BODY, idempotencyKey: string | null = KEY) {
  return buildJsonRequest('POST', URL, body, {
    headers: idempotencyKey === null ? {} : { 'Idempotency-Key': idempotencyKey },
  });
}

describe('POST /api/signals idempotency', () => {
  let restoreEnv: () => void;

  beforeEach(() => {
    jest.clearAllMocks();
    restoreEnv = applyDeterministicClientIdGuards();
    jest.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(REQUEST_ID);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    mockStoreCheck.mockResolvedValue(ALLOWED_STORE);
    mockFindIdempotentSignal.mockResolvedValue(null);
    mockCreateSignalIdempotently.mockResolvedValue({ signal: SIGNAL, replayed: false });
    mockLatLngToCell.mockImplementation(
      (_latitude: number, _longitude: number, resolution: number) => `h3-r${resolution}`,
    );
    mockIsValidCell.mockReturnValue(true);
  });

  afterEach(() => {
    restoreEnv();
    jest.restoreAllMocks();
  });

  it('rate-limits before key validation or any idempotency lookup', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await POST(request(VALID_BODY, null));
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Request-Id')).toBe(REQUEST_ID);
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'RATE_LIMIT_EXCEEDED',
        requestId: REQUEST_ID,
      }),
    );
    expect(mockStoreCheck).toHaveBeenCalledWith(
      rateLimitStoreKey('SIGNAL_CREATE_IP', '127.0.0.1'),
      10,
      3600000,
    );
    expect(mockFindIdempotentSignal).not.toHaveBeenCalled();
    expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'signals-create', kind: 'ip' },
      REQUEST_ID,
    );
  });

  it.each([
    ['missing', null],
    ['malformed', 'not-a-uuid'],
    ['non-v4 UUID', '123e4567-e89b-12d3-a456-426614174000'],
  ])('rejects a %s Idempotency-Key after charging the rate limit', async (_label, key) => {
    const res = await POST(request(VALID_BODY, key));
    const body = await readJson(res);

    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'INVALID_IDEMPOTENCY_KEY',
        code: 'INVALID_IDEMPOTENCY_KEY',
        requestId: REQUEST_ID,
      }),
    );
    expect(mockStoreCheck).toHaveBeenCalledTimes(1);
    expect(mockFindIdempotentSignal).not.toHaveBeenCalled();
    expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
  });

  it('creates a fresh Signal with digested key/canonical payload and no-store headers', async () => {
    const res = await POST(request());
    const body = await readJson(res);

    expect(res.status).toBe(201);
    expect(body).toEqual(SIGNAL);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Request-Id')).toBe(REQUEST_ID);
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('Idempotency-Replayed')).toBeNull();

    expect(mockFindIdempotentSignal).toHaveBeenCalledTimes(1);
    const [keyDigest, payloadHash] = mockFindIdempotentSignal.mock.calls[0] as [string, string];
    expect(keyDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(keyDigest).not.toBe(KEY);
    expect(payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(mockCreateSignalIdempotently).toHaveBeenCalledWith(
      expect.objectContaining({
        latitude: 35_678_900,
        longitude: 139_765_400,
        message: 'hello',
        h3r6: 'h3-r6',
        h3r8: 'h3-r8',
        h3r10: 'h3-r10',
        h3r12: 'h3-r12',
        rootId: '',
        rootType: 'signal',
      }),
      { keyDigest, payloadHash },
    );
  });

  it('returns the prior Signal before mutable parent checks and marks the response replayed', async () => {
    mockFindIdempotentSignal.mockResolvedValueOnce(SIGNAL);
    const replayBody = {
      ...VALID_BODY,
      parentId: 'sig_parent',
      parentType: 'signal',
      parentH3r8: 'valid-parent-cell',
    };

    const res = await POST(request(replayBody));

    expect(res.status).toBe(201);
    expect(await readJson(res)).toEqual(SIGNAL);
    expect(res.headers.get('Idempotency-Replayed')).toBe('true');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mockGetSignal).not.toHaveBeenCalled();
    expect(mockLatLngToCell).not.toHaveBeenCalled();
    expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
  });

  describe('NFT parent relay distance cap', () => {
    // Subgraph Token ids (little-endian Bytes of the tokenId) — what the client sends.
    const NEAR_NFT = tokenIdToGraphBytesHex(BigInt('356789000139765400')); // VALID_BODY's spot
    const PARIS_NFT = tokenIdToGraphBytesHex(BigInt('488566000002352200')); // 48.8566°, 2.3522°
    const ANTIPODAL_NFT = tokenIdToGraphBytesHex(BigInt('300007919190040234600'));
    const ANTIPODAL_FROM = { latitude: 0.791919, longitude: 139.7654 };

    it('accepts an NFT parent within the cap and roots the Signal at it', async () => {
      const res = await POST(request({ ...VALID_BODY, parentId: NEAR_NFT, parentType: 'nft' }));

      expect(res.status).toBe(201);
      expect(mockCreateSignalIdempotently).toHaveBeenCalledWith(
        expect.objectContaining({ parentId: NEAR_NFT, rootId: NEAR_NFT, rootType: 'nft' }),
        expect.anything(),
      );
    });

    it.each([
      [
        'too far away (Tokyo → Paris)',
        PARIS_NFT,
        'Parent NFT is too far away',
        'PARENT_TOO_FAR',
        {},
      ],
      // (-0.791919°, -40.2346°) is ~antipodal to (0.791919°, 139.7654°): haversine
      // rounding once produced NaN there, which compared false against the cap.
      [
        'near-antipodal',
        ANTIPODAL_NFT,
        'Parent NFT is too far away',
        'PARENT_TOO_FAR',
        ANTIPODAL_FROM,
      ],
      ['not a token id', 'token-1', 'parentId must be a NOROSI token id', 'INVALID_REQUEST', {}],
      [
        'not a mintable id',
        '0x' + 'ff'.repeat(16),
        'parentId must be a NOROSI token id',
        'INVALID_REQUEST',
        {},
      ],
    ])(
      'rejects an NFT parent that is %s before any lookup',
      async (_label, parentId, error, code, from) => {
        const res = await POST(request({ ...VALID_BODY, ...from, parentId, parentType: 'nft' }));

        expect(res.status).toBe(400);
        expect(await readJson(res)).toEqual({ error, code, requestId: REQUEST_ID });
        expect(mockFindIdempotentSignal).not.toHaveBeenCalled();
        expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
      },
    );
  });

  it('canonicalizes object property order but changes the hash when payload content changes', async () => {
    const first = { latitude: 35.6789, longitude: 139.7654, message: 'hello' };
    const reordered = { message: 'hello', longitude: 139.7654, latitude: 35.6789 };
    const changed = { latitude: 35.6789, longitude: 139.7654, message: 'different' };

    await POST(request(first));
    await POST(request(reordered));
    await POST(request(changed));

    const calls = mockFindIdempotentSignal.mock.calls as Array<[string, string]>;
    expect(calls).toHaveLength(3);
    expect(calls[0][0]).toBe(calls[1][0]);
    expect(calls[0][1]).toBe(calls[1][1]);
    expect(calls[2][1]).not.toBe(calls[0][1]);
  });

  it.each([
    [
      'conflict',
      () => new mockedSignalStore.SignalIdempotencyConflictError(),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    ],
    [
      'gone result',
      () => new mockedSignalStore.SignalIdempotencyResultGoneError(),
      410,
      'IDEMPOTENCY_RESULT_GONE',
    ],
  ])('maps %s to a closed no-store response', async (_label, makeError, status, errorCode) => {
    mockFindIdempotentSignal.mockRejectedValueOnce(makeError());

    const res = await POST(request());
    const body = await readJson(res);

    expect(res.status).toBe(status);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Request-Id')).toBe(REQUEST_ID);
    expect(body).toEqual(
      expect.objectContaining({
        error: errorCode,
        code: errorCode,
        requestId: REQUEST_ID,
      }),
    );
    expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
  });

  it('returns 500/no-store and logs only requestId + error name', async () => {
    const sensitiveMessage = 'DO_NOT_LOG_THIS_MESSAGE';
    const sensitiveError = new Error(`${KEY} ${sensitiveMessage} 35.678901 139.765401`);
    mockFindIdempotentSignal.mockRejectedValueOnce(sensitiveError);
    const consoleError = jest.mocked(console.error);

    const res = await POST(
      request({
        latitude: 35.678901,
        longitude: 139.765401,
        message: sensitiveMessage,
      }),
    );
    const body = await readJson(res);

    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body).toEqual({
      error: 'Internal server error',
      code: 'INTERNAL_ERROR',
      requestId: REQUEST_ID,
    });
    expect(consoleError).toHaveBeenCalledWith('[POST /api/signals] Error', {
      requestId: REQUEST_ID,
      errorName: 'Error',
    });
    const serializedLog = JSON.stringify(consoleError.mock.calls);
    expect(serializedLog).not.toContain(KEY);
    expect(serializedLog).not.toContain(sensitiveMessage);
    expect(serializedLog).not.toContain('35.678901');
    expect(serializedLog).not.toContain('139.765401');
  });

  it('fails closed with the shared-store 503 contract when allowed quota metadata is malformed', async () => {
    mockStoreCheck.mockResolvedValueOnce({ allowed: true, remaining: Number.NaN });

    const res = await POST(request());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Request-Id')).toBe(REQUEST_ID);
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(body).toEqual(
      expect.objectContaining({
        error: 'SERVICE_UNAVAILABLE',
        requestId: REQUEST_ID,
        retryAfter: 60,
      }),
    );
    expect(mockFindIdempotentSignal).not.toHaveBeenCalled();
    expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
  });

  // #50 PR9b: the app picks its copy by `code`; `error` keeps the English for API clients.
  describe('error codes', () => {
    const SIGNAL_PARENT = {
      ...VALID_BODY,
      parentId: 'sig_parent',
      parentType: 'signal',
      parentH3r8: 'valid-parent-cell',
    };

    it.each([
      ['a blank message', 'EMPTY_MESSAGE', { ...VALID_BODY, message: ' \u200e ' }],
      ['out-of-range coordinates', 'INVALID_REQUEST', { ...VALID_BODY, latitude: 91 }],
      ['a 55-character message', 'INVALID_REQUEST', { ...VALID_BODY, message: 'x'.repeat(55) }],
      ['a non-object body', 'INVALID_REQUEST', [VALID_BODY]],
      ['a parentId without parentType', 'INVALID_REQUEST', { ...VALID_BODY, parentId: 'sig_1' }],
      [
        'an empty parentId',
        'INVALID_REQUEST',
        { ...VALID_BODY, parentId: '', parentType: 'signal' },
      ],
      [
        'an unknown parentType',
        'INVALID_REQUEST',
        { ...VALID_BODY, parentId: 'sig_1', parentType: 'tree' },
      ],
      [
        'a signal parent without parentH3r8',
        'INVALID_REQUEST',
        { ...VALID_BODY, parentId: 'sig_1', parentType: 'signal' },
      ],
    ])('400 for %s carries code %s', async (_label, code, body) => {
      const res = await POST(request(body));

      expect(res.status).toBe(400);
      expect(await readJson(res)).toEqual({
        error: expect.any(String),
        code,
        requestId: REQUEST_ID,
      });
      expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
    });

    it('400 INVALID_REQUEST for a body that is not JSON', async () => {
      const res = await POST(
        new NextRequest(URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': '127.0.0.1',
            'Idempotency-Key': KEY,
          },
          body: '{',
        }),
      );

      expect(res.status).toBe(400);
      expect(await readJson(res)).toEqual({
        error: 'Invalid JSON body',
        code: 'INVALID_REQUEST',
        requestId: REQUEST_ID,
      });
    });

    it('404 PARENT_NOT_FOUND when the signal parent is gone', async () => {
      mockGetSignal.mockResolvedValueOnce(null);

      const res = await POST(request(SIGNAL_PARENT));

      expect(res.status).toBe(404);
      expect(await readJson(res)).toEqual({
        error: 'Parent signal not found or expired',
        code: 'PARENT_NOT_FOUND',
        requestId: REQUEST_ID,
      });
    });

    it('404 PARENT_NOT_FOUND when the parent expires during the write', async () => {
      mockGetSignal.mockResolvedValueOnce({ ...SIGNAL, signalId: 'sig_parent' });
      mockCreateSignalIdempotently.mockRejectedValueOnce(
        new mockedSignalStore.ExpiredParentError(),
      );

      const res = await POST(request(SIGNAL_PARENT));

      expect(res.status).toBe(404);
      expect(await readJson(res)).toMatchObject({ code: 'PARENT_NOT_FOUND' });
    });

    it('400 PARENT_TOO_FAR when the signal parent is beyond the relay cap', async () => {
      // 48.8566°, 2.3522° (Paris) — far beyond the cap from VALID_BODY's Tokyo spot.
      mockGetSignal.mockResolvedValueOnce({
        ...SIGNAL,
        signalId: 'sig_parent',
        latitude: 48_856_600,
        longitude: 2_352_200,
      });

      const res = await POST(request(SIGNAL_PARENT));

      expect(res.status).toBe(400);
      expect(await readJson(res)).toEqual({
        error: 'Parent signal is too far away',
        code: 'PARENT_TOO_FAR',
        requestId: REQUEST_ID,
      });
      expect(mockCreateSignalIdempotently).not.toHaveBeenCalled();
    });
  });
});

describe('GET /api/signals rate-limit contract', () => {
  let restoreEnv: () => void;

  beforeEach(() => {
    jest.clearAllMocks();
    restoreEnv = applyDeterministicClientIdGuards();
    jest.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(REQUEST_ID);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    restoreEnv();
    jest.restoreAllMocks();
  });

  function getRequest() {
    return buildJsonRequest('GET', `${URL}?h3Cells=8928308280fffff&resolution=r8`);
  }

  it('returns a correlated 429 before H3 validation or DynamoDB queries', async () => {
    mockStoreCheck.mockResolvedValueOnce(OVER_LIMIT_STORE);

    const res = await GET(getRequest());
    const body = await readJson(res);

    expect(res.status).toBe(429);
    expectRateLimitHeaders(res, '42');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(REQUEST_ID);
    expect(body.requestId).toBe(REQUEST_ID);
    expect(mockIsValidCell).not.toHaveBeenCalled();
    expect(mockQuerySignalsByH3R8).not.toHaveBeenCalled();
    expect(mockQuerySignalsByH3R6).not.toHaveBeenCalled();
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'limit-exceeded',
      { stage: 'test', routeOperation: 'signals-read', kind: 'ip' },
      REQUEST_ID,
    );
  });

  it('returns a correlated 503 when the shared limiter store is unavailable', async () => {
    mockStoreCheck.mockRejectedValueOnce(new Error('sensitive redis endpoint'));

    const res = await GET(getRequest());
    const body = await readJson(res);

    expect(res.status).toBe(503);
    expectRateLimitHeaders(res, '60');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
    expect(res.headers.get('X-Request-Id')).toBe(REQUEST_ID);
    expect(body.requestId).toBe(REQUEST_ID);
    expect(mockQuerySignalsByH3R8).not.toHaveBeenCalled();
    expect(mockQuerySignalsByH3R6).not.toHaveBeenCalled();
    expect(mockEmitRateLimitBlocked).toHaveBeenCalledWith(
      'store-unavailable',
      { stage: 'test', routeOperation: 'signals-read', kind: 'ip' },
      REQUEST_ID,
    );
  });

  it('returns caller-specific success quota only on a no-store response', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockIsValidCell.mockReturnValue(true);
    mockQuerySignalsByH3R8.mockResolvedValueOnce([SIGNAL]);

    const res = await GET(getRequest());

    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ signals: [SIGNAL] });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Scope')).toBe('ip');
  });

  it('marks post-rate-limit validation failures no-store without success quota metadata', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);

    const res = await GET(
      buildJsonRequest('GET', `${URL}?h3Cells=8928308280fffff&resolution=invalid`),
    );

    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-RateLimit-Remaining')).toBeNull();
    expect(res.headers.get('X-RateLimit-Scope')).toBeNull();
  });

  it('logs an unexpected read failure using only a fixed reason and requestId', async () => {
    mockStoreCheck.mockResolvedValueOnce(ALLOWED_STORE);
    mockIsValidCell.mockReturnValue(true);
    const sensitiveParts = [
      'https://dynamodb.example/query?h3Cells=8928308280fffff',
      'token=DO_NOT_LOG_TOKEN',
      '35.678901',
      '139.765401',
    ];
    mockQuerySignalsByH3R8.mockRejectedValueOnce(new Error(sensitiveParts.join(' ')));
    const consoleError = jest.mocked(console.error);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body).toMatchObject({ error: 'Internal server error', requestId: REQUEST_ID });
    expect(consoleError).toHaveBeenCalledWith('[GET /api/signals] Request failed', {
      requestId: REQUEST_ID,
      reason: 'unexpected_error',
    });
    const serializedLog = JSON.stringify(consoleError.mock.calls);
    for (const sensitivePart of sensitiveParts) {
      expect(serializedLog).not.toContain(sensitivePart);
    }
  });
});
