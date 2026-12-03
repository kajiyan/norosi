import {
  fetchAuthStatus,
  getFreshAuthStatus,
  getFreshAuthStatusForUserAction,
  seedAuthenticated,
  invalidateAuthStatus,
  __resetAuthStatusClientForTests,
} from '../authStatusClient';

const AUTH_META_KEY = 'norosi_auth_meta';
// A well-formed EVM address — classifyStatusBody now rejects non-address strings on the
// authenticated path, so fetch-path fixtures must use a real 0x + 40-hex value.
const VALID_ADDR = '0xabc0000000000000000000000000000000000000';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

function mockStatus(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): jest.Mock {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const fn = jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => normalizedHeaders.get(name.toLowerCase()) ?? null,
    },
    text: async () => JSON.stringify(body),
    json: async () => body,
  });
  global.fetch = fn as never;
  return fn;
}

describe('authStatusClient', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    __resetAuthStatusClientForTests();
    localStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('200 authenticated → authenticated without mutating the cross-tab hint', async () => {
    // Server frame: expires 1h after the server's "now". The client's remaining lifetime
    // must be re-anchored to the CLIENT request-start clock.
    const serverNow = 1_000_000_000_000;
    const serverExp = serverNow + 3_600_000;
    mockStatus(200, {
      authenticated: true,
      address: VALID_ADDR,
      expiresAt: serverExp,
      serverTime: serverNow,
    });

    const before = Date.now();
    const res = await fetchAuthStatus();
    const after = Date.now();

    expect(res.state).toBe('authenticated');
    expect(res.address).toBe(VALID_ADDR);
    // Re-anchored expiry ≈ now + 1h, NOT the raw server epoch (which is in 2001).
    expect(res.expiresAt as number).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(res.expiresAt as number).toBeLessThanOrEqual(after + 3_600_000);

    expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
  });

  it('does not extend the client expiry by response-body latency', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(100_000);
      let resolveBody!: (body: unknown) => void;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve) => {
            resolveBody = resolve;
          }),
      }) as never;

      const pending = fetchAuthStatus(); // local reference = 100_000
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(5_000);
      resolveBody({
        authenticated: true,
        address: VALID_ADDR,
        serverTime: 1_000_000,
        expiresAt: 1_060_000,
      });

      const result = await pending;
      expect(result.expiresAt).toBe(160_000);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not publish authenticated when body latency consumes the remaining lifetime', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(100_000);
      let resolveBody!: (body: unknown) => void;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve) => {
            resolveBody = resolve;
          }),
      }) as never;

      const pending = fetchAuthStatus(); // local expiry would be 102_000
      await Promise.resolve();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(5_000); // body arrives at 105_000
      resolveBody({
        authenticated: true,
        address: VALID_ADDR,
        serverTime: 1_000_000,
        expiresAt: 1_002_000,
      });

      await expect(pending).resolves.toEqual({ state: 'temporarily_unavailable' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('200 authenticated:false → unauthenticated without racing the cross-tab hint', async () => {
    localStorage.setItem(
      AUTH_META_KEY,
      JSON.stringify({ address: VALID_ADDR, expiresAt: Date.now() + 1000 }),
    );
    mockStatus(200, { authenticated: false, authReason: 'expired', serverTime: Date.now() });

    const res = await fetchAuthStatus();

    expect(res.state).toBe('unauthenticated');
    expect(res.authReason).toBe('expired');
    expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
  });

  it.each([429, 500, 503])(
    'HTTP %s → temporarily_unavailable and does NOT clear the hint',
    async (status) => {
      localStorage.setItem(
        AUTH_META_KEY,
        JSON.stringify({ address: VALID_ADDR, expiresAt: Date.now() + 1000 }),
      );
      mockStatus(status, { error: 'X' });

      const res = await fetchAuthStatus();

      expect(res.state).toBe('temporarily_unavailable');
      expect(res.address).toBeUndefined();
      // 429/5xx are transient — the session must be held, the hint kept.
      expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
    },
  );

  it.each([429, 503] as const)(
    'HTTP %s preserves the exact manual-retry metadata',
    async (status) => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(100_000);
        mockStatus(
          status,
          { error: 'RATE_LIMIT_EXCEEDED', retryAfter: 7 },
          { 'Retry-After': '12', 'X-Request-Id': REQUEST_ID },
        );

        const res = await fetchAuthStatus();

        expect(res).toMatchObject({
          state: 'temporarily_unavailable',
          retryIssue: {
            status,
            errorCode: 'RATE_LIMIT_EXCEEDED',
            incident: { source: 'server-header', id: REQUEST_ID },
            requiresManualRetry: true,
            retry: {
              afterSeconds: 12,
              retryAtClientMs: 112_000,
            },
          },
        });
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('keeps a status 429 closed before and after its deadline until an explicit user action', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(200_000);
      const fn = mockStatus(429, { retryAfter: 10 }, { 'X-Request-Id': REQUEST_ID });

      const first = await getFreshAuthStatus();
      expect(first.retryIssue?.retry.retryAtClientMs).toBe(210_000);
      expect(fn).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(9_999);
      await expect(getFreshAuthStatus()).resolves.toEqual(first);
      await expect(fetchAuthStatus()).resolves.toEqual(first);
      expect(fn).toHaveBeenCalledTimes(1);

      // Elapsed time alone is not an action: focus/background callers remain no-op.
      await jest.advanceTimersByTimeAsync(1);
      await expect(getFreshAuthStatus()).resolves.toEqual(first);
      await expect(fetchAuthStatus()).resolves.toEqual(first);
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('allows the explicit status retry at the exact deadline and re-checks the server', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(300_000);
      const fn = jest
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          headers: { get: () => null },
          text: async () => JSON.stringify({ retryAfter: 5 }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            authenticated: true,
            address: VALID_ADDR,
            serverTime: 1_000_000,
            expiresAt: 4_600_000,
          }),
        });
      global.fetch = fn as never;

      const first = await getFreshAuthStatus();
      expect(first.retryIssue?.retry.retryAtClientMs).toBe(305_000);

      await jest.advanceTimersByTimeAsync(4_999);
      await expect(getFreshAuthStatusForUserAction()).resolves.toEqual(first);
      expect(fn).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1);
      const recovered = await getFreshAuthStatusForUserAction();
      expect(fn).toHaveBeenCalledTimes(2);
      expect(recovered).toMatchObject({
        state: 'authenticated',
        address: VALID_ADDR,
        expiresAt: 3_905_000,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('singleflights concurrent explicit status retries after the deadline', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(400_000);
      let resolveRecovery!: (response: unknown) => void;
      const fn = jest
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          headers: { get: () => null },
          text: async () => JSON.stringify({ retryAfter: 1 }),
        })
        .mockImplementationOnce(() => new Promise((resolve) => (resolveRecovery = resolve)));
      global.fetch = fn as never;

      await getFreshAuthStatus();
      await jest.advanceTimersByTimeAsync(1_000);

      const first = getFreshAuthStatusForUserAction();
      const second = getFreshAuthStatusForUserAction();
      expect(second).toBe(first);
      expect(fn).toHaveBeenCalledTimes(2);

      resolveRecovery({
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: false,
          authReason: 'no_session',
          serverTime: Date.now(),
        }),
      });
      await expect(Promise.all([first, second])).resolves.toEqual([
        { state: 'unauthenticated', authReason: 'no_session' },
        { state: 'unauthenticated', authReason: 'no_session' },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('network error → temporarily_unavailable and does NOT fail open to the local hint', async () => {
    // A valid, unexpired local hint is present — the client must NOT report authenticated
    // just because the server was unreachable (the incident root cause).
    localStorage.setItem(
      AUTH_META_KEY,
      JSON.stringify({ address: VALID_ADDR, expiresAt: Date.now() + 3_600_000 }),
    );
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as never;

    const res = await fetchAuthStatus();

    expect(res.state).toBe('temporarily_unavailable');
    expect(res.address).toBeUndefined();
    expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
  });

  it('de-duplicates concurrent requests onto a single fetch', async () => {
    const fn = mockStatus(200, {
      authenticated: true,
      address: VALID_ADDR,
      expiresAt: Date.now() + 3_600_000,
      serverTime: Date.now(),
    });

    const [a, b] = await Promise.all([fetchAuthStatus(), fetchAuthStatus()]);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('getFreshAuthStatus reuses a result within the freshness window, refetches past it', async () => {
    const fn = mockStatus(200, {
      authenticated: true,
      address: VALID_ADDR,
      expiresAt: Date.now() + 3_600_000,
      serverTime: Date.now(),
    });

    await getFreshAuthStatus();
    await getFreshAuthStatus(); // within 30s → cached, no new fetch
    expect(fn).toHaveBeenCalledTimes(1);

    await getFreshAuthStatus(0); // maxAge 0 → forces a refetch
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('seedAuthenticated primes the cache so getFreshAuthStatus does not fetch', async () => {
    const fn = mockStatus(200, { authenticated: false });

    seedAuthenticated(VALID_ADDR, Date.now() + 3_600_000);
    const res = await getFreshAuthStatus();

    expect(res.state).toBe('authenticated');
    expect(res.address).toBe(VALID_ADDR);
    expect(fn).not.toHaveBeenCalled();
  });

  it('invalidateAuthStatus forces the next getFreshAuthStatus to refetch', async () => {
    const fn = mockStatus(200, {
      authenticated: true,
      address: VALID_ADDR,
      expiresAt: Date.now() + 3_600_000,
      serverTime: Date.now(),
    });

    seedAuthenticated(VALID_ADDR, Date.now() + 3_600_000);
    invalidateAuthStatus();
    await getFreshAuthStatus();

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('invalidateAuthStatus does not bypass an IP-scoped status retry gate', async () => {
    const fn = mockStatus(429, { retryAfter: 60 });
    const first = await getFreshAuthStatus();

    invalidateAuthStatus();
    const afterInvalidate = await getFreshAuthStatus();

    expect(afterInvalidate).toEqual(first);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does NOT cache a non-gated transient failure — the next check re-contacts the server', async () => {
    // A brief outage then recovery. The AUTH_UNAVAILABLE prompt tells the user to retry;
    // that retry must actually re-hit the server, not replay a cached failure for 30s.
    const fn = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'X' }) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          address: VALID_ADDR,
          expiresAt: Date.now() + 3_600_000,
          serverTime: Date.now(),
        }),
      });
    global.fetch = fn as never;

    const first = await getFreshAuthStatus();
    expect(first.state).toBe('temporarily_unavailable');

    // Well within the 30s freshness window, but a transient failure was never cached.
    const second = await getFreshAuthStatus();
    expect(fn).toHaveBeenCalledTimes(2);
    expect(second.state).toBe('authenticated');
  });

  it('serves a fresh verify seed without clearing the independent status-route gate', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(500_000);
      const fn = mockStatus(429, { retryAfter: 60 });
      const first = await getFreshAuthStatus();
      expect(first.retryIssue?.retry.retryAtClientMs).toBe(560_000);

      // A successful /verify proves auth and avoids an immediate /status request, but it does
      // not reset the independent /status IP bucket.
      seedAuthenticated(VALID_ADDR, Date.now() + 3_600_000);
      await expect(getFreshAuthStatus()).resolves.toMatchObject({
        state: 'authenticated',
        address: VALID_ADDR,
      });
      expect(fn).toHaveBeenCalledTimes(1);

      // Once the 30s auth cache is stale, the still-active 60s status gate prevents an early GET.
      await jest.advanceTimersByTimeAsync(31_000);
      const held = await getFreshAuthStatusForUserAction();
      expect(held.retryIssue?.retry.retryAtClientMs).toBe(560_000);
      expect(fn).toHaveBeenCalledTimes(1);

      fn.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          address: VALID_ADDR,
          serverTime: Date.now(),
          expiresAt: Date.now() + 3_600_000,
        }),
      });
      await jest.advanceTimersByTimeAsync(29_000);
      await expect(getFreshAuthStatusForUserAction()).resolves.toMatchObject({
        state: 'authenticated',
        address: VALID_ADDR,
      });
      expect(fn).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('records an IP-scoped retry gate even when its auth verdict became stale', async () => {
    let resolveOld!: (response: Response) => void;
    const fn = jest.fn(() => new Promise<Response>((resolve) => (resolveOld = resolve)));
    global.fetch = fn as never;

    const oldRequest = fetchAuthStatus();
    invalidateAuthStatus();
    resolveOld({
      ok: false,
      status: 429,
      headers: { get: () => null },
      text: async () => JSON.stringify({ retryAfter: 60, requestId: REQUEST_ID }),
    } as unknown as Response);
    await expect(oldRequest).resolves.toEqual({ state: 'temporarily_unavailable' });

    const after = await getFreshAuthStatus();
    expect(after.retryIssue).toMatchObject({
      status: 429,
      incident: { source: 'server-body', id: REQUEST_ID },
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does NOT serve a cached authenticated result past its skew-corrected expiry', async () => {
    // A session cached < 30s ago but already lapsed must refetch, not report authenticated.
    const fn = mockStatus(200, {
      authenticated: false,
      authReason: 'expired',
      serverTime: Date.now(),
    });
    seedAuthenticated(VALID_ADDR, Date.now() - 1); // already expired

    const res = await getFreshAuthStatus();

    expect(fn).toHaveBeenCalledTimes(1); // did not trust the expired cache
    expect(res.state).toBe('unauthenticated');
  });

  it('an invalidation mid-flight prevents a stale authenticated response from resurrecting auth', async () => {
    // A valid hint exists; a status GET is in flight when logout clears the hint + invalidates.
    // The pre-logout response must NOT rewrite the hint, must NOT be reported as authoritative,
    // and must NOT repopulate the cache.
    localStorage.setItem(
      AUTH_META_KEY,
      JSON.stringify({ address: VALID_ADDR, expiresAt: Date.now() + 3_600_000 }),
    );
    let resolveFetch!: (r: unknown) => void;
    global.fetch = jest.fn(() => new Promise((res) => (resolveFetch = res))) as never;

    const pending = fetchAuthStatus(); // gen G, network in flight

    // logout races the in-flight status: hint cleared + status invalidated (generation bumps)
    localStorage.removeItem(AUTH_META_KEY);
    invalidateAuthStatus();

    // the pre-logout status now resolves as authenticated
    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({
        authenticated: true,
        address: VALID_ADDR,
        expiresAt: Date.now() + 3_600_000,
        serverTime: Date.now(),
      }),
    });
    const res = await pending;

    // stale response must not rewrite the hint, and must hold rather than report authenticated
    expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
    expect(res.state).toBe('temporarily_unavailable');

    // ...and must not have repopulated the cache: a fresh check re-fetches.
    const fn2 = mockStatus(200, {
      authenticated: false,
      authReason: 'expired',
      serverTime: Date.now(),
    });
    const after = await getFreshAuthStatus();
    expect(fn2).toHaveBeenCalledTimes(1);
    expect(after.state).toBe('unauthenticated');
  });

  it('an old request finishing after invalidate does not detach the newer in-flight request', async () => {
    let resolveOld!: (response: unknown) => void;
    let resolveNew!: (response: unknown) => void;
    const fn = jest
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (resolveOld = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNew = resolve)));
    global.fetch = fn as never;

    const oldRequest = fetchAuthStatus();
    invalidateAuthStatus();
    const newRequest = fetchAuthStatus();

    resolveOld({
      ok: true,
      status: 200,
      json: async () => ({
        authenticated: false,
        authReason: 'no_session',
        serverTime: Date.now(),
      }),
    });
    await expect(oldRequest).resolves.toEqual({ state: 'temporarily_unavailable' });

    // The old promise's finally must not clear the newer shared inFlight slot. A third caller
    // joins request #2 instead of spending another shared-NAT status request.
    const thirdCaller = fetchAuthStatus();
    expect(thirdCaller).toBe(newRequest);
    expect(fn).toHaveBeenCalledTimes(2);

    resolveNew({
      ok: true,
      status: 200,
      json: async () => ({
        authenticated: false,
        authReason: 'expired',
        serverTime: Date.now(),
      }),
    });
    await expect(Promise.all([newRequest, thirdCaller])).resolves.toEqual([
      { state: 'unauthenticated', authReason: 'expired' },
      { state: 'unauthenticated', authReason: 'expired' },
    ]);
  });

  it('aborts a hung status fetch after the timeout and classifies it as temporarily_unavailable', async () => {
    jest.useFakeTimers();
    try {
      // The fetch never settles on its own; it only rejects when the abort signal fires,
      // emulating a half-open connection that the request timeout must break.
      global.fetch = jest.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      ) as never;

      const pending = fetchAuthStatus();
      await jest.advanceTimersByTimeAsync(8_000); // fire the timeout → abort → reject
      const res = await pending;

      expect(res.state).toBe('temporarily_unavailable');
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['an array', []],
    ['a string "false" authenticated', { authenticated: 'false', address: 'not-a-wallet' }],
    [
      'authenticated without an address',
      { authenticated: true, expiresAt: Date.now() + 1000, serverTime: Date.now() },
    ],
    [
      'authenticated with a non-address string',
      {
        authenticated: true,
        address: 'not-a-wallet',
        expiresAt: Date.now() + 1000,
        serverTime: Date.now(),
      },
    ],
    ['authenticated without server clocks', { authenticated: true, address: VALID_ADDR }],
    // Semantic time validation: a non-positive remaining or an overflowing difference is not
    // a trustworthy authenticated verdict (would yield an already-past / Infinity expiry).
    [
      'authenticated with expiresAt <= serverTime',
      { authenticated: true, address: VALID_ADDR, expiresAt: 1000, serverTime: 2000 },
    ],
    [
      'authenticated with an overflowing corrected expiry',
      {
        authenticated: true,
        address: VALID_ADDR,
        expiresAt: Number.MAX_VALUE,
        serverTime: -Number.MAX_VALUE,
      },
    ],
    // A malformed authenticated:false must NOT be treated as an authoritative logout either.
    ['unauthenticated without serverTime', { authenticated: false, authReason: 'expired' }],
    ['unauthenticated without authReason', { authenticated: false, serverTime: Date.now() }],
    [
      'unauthenticated with an out-of-enum authReason',
      { authenticated: false, authReason: 'unknown', serverTime: Date.now() },
    ],
  ])(
    'a malformed 200 body (%s) → temporarily_unavailable, keeps the hint (no crash / no false logout)',
    async (_label, body) => {
      localStorage.setItem(
        AUTH_META_KEY,
        JSON.stringify({ address: VALID_ADDR, expiresAt: Date.now() + 3_600_000 }),
      );
      mockStatus(200, body);

      const res = await fetchAuthStatus();

      expect(res.state).toBe('temporarily_unavailable');
      // A malformed body is NOT an authoritative logout — the hint must survive.
      expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
    },
  );
});
