import { getAccount } from '@wagmi/core';
import { createTestStore } from '@/test-utils/createTestStore';
import { clearWeather, fetchWeather, type FetchWeatherParams } from '@/lib/slices/weatherSlice';
import {
  fetchSignalsForViewport,
  recordSignalViewportRequest,
  type FetchSignalsParams,
} from '@/lib/slices/signalSlice';
import { CLIENT_READ_REQUEST_TIMEOUT_MS } from '@/lib/api/boundedAbort';

// jest.config.mjs maps @wagmi/core to the shared mock.
const mockedGetAccount = getAccount as jest.MockedFunction<typeof getAccount>;
const SERVER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LATER_SERVER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function retryFailure(status: 429 | 503, retryAtClientMs: number, incidentId = SERVER_ID) {
  return {
    status,
    errorCode: status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVICE_UNAVAILABLE',
    message: 'closed',
    incident: { source: 'server-header' as const, id: incidentId },
    requiresManualRetry: true as const,
    retry: {
      afterSeconds: Math.max(1, Math.ceil((retryAtClientMs - Date.now()) / 1000)),
      retryAtClientMs,
      displayAtMs: retryAtClientMs,
    },
  };
}

function networkFailure() {
  return {
    status: null,
    errorCode: null,
    message: 'closed',
    incident: { source: 'client' as const, id: 'client-incident' },
    requiresManualRetry: false as const,
    retry: null,
  };
}

function response(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const normalized = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
    },
    json: jest.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function weatherStore() {
  return createTestStore();
}

function signalStore() {
  return createTestStore();
}

describe('read-service manual retry gates', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-26T13:00:00.000Z'));
    mockedGetAccount.mockReturnValue({
      isConnected: true,
    } as ReturnType<typeof getAccount>);
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('weather: 429 blocks automatic triggers before and after expiry, then allows one manual retry', async () => {
    const store = weatherStore();
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(
          429,
          {
            error: 'RATE_LIMIT_EXCEEDED',
            retryAfter: 10,
            requestId: SERVER_ID,
            timestamp: '2026-07-26T13:00:00.000Z',
          },
          { 'Retry-After': '10', 'X-Request-Id': SERVER_ID },
        ),
      )
      .mockResolvedValueOnce(
        response(200, {
          colorIndex: 4,
          colorIndexSource: 'api',
        }),
      );

    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    await store.dispatch(fetchWeather(args));

    const failure = store.getState().weather.failure;
    expect(failure).toEqual(
      expect.objectContaining({
        status: 429,
        requiresManualRetry: true,
        incident: { source: 'server-header', id: SERVER_ID },
      }),
    );

    await store.dispatch(fetchWeather(args));
    expect(global.fetch).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(10_000);
    await store.dispatch(fetchWeather(args));
    expect(global.fetch).toHaveBeenCalledTimes(1);

    if (!failure?.requiresManualRetry) throw new Error('Expected weather retry gate');
    await store.dispatch(
      fetchWeather({
        ...args,
        manualRetry: true,
        acknowledgedRetryAtClientMs: failure.retry.retryAtClientMs,
      }),
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(store.getState().weather).toEqual(
      expect.objectContaining({
        colorIndex: 4,
        hasFetched: true,
        failure: null,
      }),
    );
  });

  it('weather: clear preserves a manual gate and invalidates an older in-flight completion', () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };

    store.dispatch(fetchWeather.pending('rate-limited', args));
    store.dispatch(
      fetchWeather.rejected(null, 'rate-limited', args, {
        status: 429,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        message: 'closed',
        incident: { source: 'server-header', id: SERVER_ID },
        requiresManualRetry: true,
        retry: {
          afterSeconds: 10,
          retryAtClientMs: Date.now() + 10_000,
          displayAtMs: Date.now() + 10_000,
        },
      }),
    );
    store.dispatch(clearWeather());

    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);

    const staleStore = weatherStore();
    staleStore.dispatch(fetchWeather.pending('old', args));
    staleStore.dispatch(clearWeather());
    staleStore.dispatch(
      fetchWeather.fulfilled(
        {
          colorIndex: 7,
          colorIndexSource: 'api',
          location: { lat: 35, lon: 139 },
          timestamp: Date.now(),
        },
        'old',
        args,
      ),
    );

    expect(staleStore.getState().weather.hasFetched).toBe(false);
    expect(staleStore.getState().weather.colorIndex).toBeNull();
  });

  it('weather: a stale 429 after clear still closes automatic reads', async () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    const retryAt = Date.now() + 10_000;

    store.dispatch(fetchWeather.pending('old', args));
    store.dispatch(clearWeather());
    store.dispatch(
      fetchWeather.rejected(null, 'old', args, {
        status: 429,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        message: 'closed',
        incident: { source: 'server-header', id: SERVER_ID },
        requiresManualRetry: true,
        retry: {
          afterSeconds: 10,
          retryAtClientMs: retryAt,
          displayAtMs: retryAt,
        },
      }),
    );

    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);
    await store.dispatch(fetchWeather(args));
    jest.advanceTimersByTime(10_000);
    await store.dispatch(fetchWeather(args));
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('weather: two manual dispatches while the first is pending make one network request', async () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(
          503,
          { error: 'SERVICE_UNAVAILABLE', retryAfter: 1, requestId: SERVER_ID },
          { 'Retry-After': '1' },
        ),
      );
    await store.dispatch(fetchWeather(args));
    jest.advanceTimersByTime(1_000);
    const gate = store.getState().weather.failure;
    if (!gate?.requiresManualRetry) throw new Error('Expected weather retry gate');

    let resolveFetch!: (value: Response) => void;
    jest.mocked(global.fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const manualArgs = {
      ...args,
      manualRetry: true as const,
      acknowledgedRetryAtClientMs: gate.retry.retryAtClientMs,
    };
    const first = store.dispatch(fetchWeather(manualArgs));
    const second = store.dispatch(fetchWeather(manualArgs));
    expect(global.fetch).toHaveBeenCalledTimes(2);

    resolveFetch(response(200, { colorIndex: 2, colorIndexSource: 'api' }));
    await Promise.all([first, second]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('weather: a refresh replaces "could not be fetched" once it is a minute old, and nothing else', async () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(200, { colorIndex: 13, colorIndexSource: 'seasonal_default' }),
      )
      .mockResolvedValueOnce(response(200, { colorIndex: 0, colorIndexSource: 'api' }));
    await store.dispatch(fetchWeather(args));

    jest.advanceTimersByTime(59_999);
    await store.dispatch(fetchWeather({ ...args, refresh: true }));
    jest.advanceTimersByTime(1);
    // Without the flag (auto-tracking), the answer still holds for the session.
    await store.dispatch(fetchWeather(args));
    expect(global.fetch).toHaveBeenCalledTimes(1);

    await store.dispatch(fetchWeather({ ...args, refresh: true }));
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(store.getState().weather.colorIndex).toBe(0);

    jest.advanceTimersByTime(60_000);
    await store.dispatch(fetchWeather({ ...args, refresh: true }));
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('weather: a refresh never crosses a 429 gate', async () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(200, { colorIndex: 13, colorIndexSource: 'seasonal_default' }),
      )
      .mockResolvedValueOnce(
        response(429, { error: 'RATE_LIMIT_EXCEEDED' }, { 'Retry-After': '10' }),
      );
    await store.dispatch(fetchWeather(args));
    jest.advanceTimersByTime(60_000);
    await store.dispatch(fetchWeather({ ...args, refresh: true }));
    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);

    jest.advanceTimersByTime(60_000);
    await store.dispatch(fetchWeather({ ...args, refresh: true }));
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('signals: remembers the latest viewport while gated and retries only that intent manually', async () => {
    const store = signalStore();
    const first: FetchSignalsParams = { h3Cells: ['old'], resolution: 'r6' };
    const latest = { h3Cells: ['new-a', 'new-b'], resolution: 'r8' as const };

    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(
        response(
          429,
          { error: 'RATE_LIMIT_EXCEEDED', retryAfter: 10, requestId: SERVER_ID },
          { 'Retry-After': '10' },
        ),
      )
      .mockResolvedValueOnce(response(200, { signals: [] }));

    store.dispatch(recordSignalViewportRequest(first));
    await store.dispatch(fetchSignalsForViewport(first));
    store.dispatch(recordSignalViewportRequest(latest));

    await store.dispatch(fetchSignalsForViewport(latest));
    expect(global.fetch).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(10_000);
    await store.dispatch(fetchSignalsForViewport(latest));
    expect(global.fetch).toHaveBeenCalledTimes(1);

    const remembered = store.getState().signal.latestViewportRequest;
    expect(remembered).toEqual(latest);
    const gate = store.getState().signal.failure;
    if (!gate?.requiresManualRetry) throw new Error('Expected signals retry gate');
    await store.dispatch(
      fetchSignalsForViewport({
        ...remembered!,
        manualRetry: true,
        acknowledgedRetryAtClientMs: gate.retry.retryAtClientMs,
      }),
    );

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(jest.mocked(global.fetch).mock.calls[1][0]).toContain('h3Cells=new-a%2Cnew-b');
    expect(store.getState().signal.failure).toBeNull();
  });

  it('signals: a stale fulfilled response cannot clear a newer retry gate', () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };

    store.dispatch(fetchSignalsForViewport.pending('old', args));
    store.dispatch(fetchSignalsForViewport.pending('new', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'new', args, {
        status: 503,
        errorCode: 'SERVICE_UNAVAILABLE',
        message: 'closed',
        incident: { source: 'server-body', id: SERVER_ID },
        requiresManualRetry: true,
        retry: {
          afterSeconds: 60,
          retryAtClientMs: Date.now() + 60_000,
          displayAtMs: Date.now() + 60_000,
        },
      }),
    );
    store.dispatch(fetchSignalsForViewport.fulfilled([], 'old', args));

    expect(store.getState().signal.failure?.requiresManualRetry).toBe(true);
  });

  it('signals: a stale 429 survives the newer request completing', () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };
    const retryAt = Date.now() + 10_000;

    store.dispatch(fetchSignalsForViewport.pending('old', args));
    store.dispatch(fetchSignalsForViewport.pending('new', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'old', args, {
        status: 429,
        errorCode: 'RATE_LIMIT_EXCEEDED',
        message: 'closed',
        incident: { source: 'server-header', id: SERVER_ID },
        requiresManualRetry: true,
        retry: {
          afterSeconds: 10,
          retryAtClientMs: retryAt,
          displayAtMs: retryAt,
        },
      }),
    );
    store.dispatch(fetchSignalsForViewport.fulfilled([], 'new', args));

    expect(store.getState().signal.failure?.requiresManualRetry).toBe(true);
    expect(store.getState().signal.activeRequestId).toBeNull();
  });

  it('signals: a stale 503 still closes automatic reads', async () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };
    const retryAt = Date.now() + 60_000;

    store.dispatch(fetchSignalsForViewport.pending('old', args));
    store.dispatch(fetchSignalsForViewport.pending('new', args));
    store.dispatch(fetchSignalsForViewport.fulfilled([], 'new', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'old', args, {
        status: 503,
        errorCode: 'SERVICE_UNAVAILABLE',
        message: 'closed',
        incident: { source: 'server-body', id: SERVER_ID },
        requiresManualRetry: true,
        retry: {
          afterSeconds: 60,
          retryAtClientMs: retryAt,
          displayAtMs: retryAt,
        },
      }),
    );

    await store.dispatch(fetchSignalsForViewport(args));
    jest.advanceTimersByTime(60_000);
    await store.dispatch(fetchSignalsForViewport(args));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(store.getState().signal.failure?.requiresManualRetry).toBe(true);
  });

  it.each([
    ['short then long', [10_000, 60_000]],
    ['long then short', [60_000, 10_000]],
  ])('signals: %s stale gates retain the longest deadline', (_label, offsets) => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };
    store.dispatch(fetchSignalsForViewport.pending('current', args));

    for (const [index, offset] of offsets.entries()) {
      const incidentId = offset === 60_000 ? LATER_SERVER_ID : SERVER_ID;
      store.dispatch(
        fetchSignalsForViewport.rejected(
          null,
          `stale-${index}`,
          args,
          retryFailure(offset === 60_000 ? 503 : 429, Date.now() + offset, incidentId),
        ),
      );
    }

    const failure = store.getState().signal.failure;
    expect(failure?.requiresManualRetry).toBe(true);
    if (failure?.requiresManualRetry) {
      expect(failure.retry.retryAtClientMs).toBe(Date.now() + 60_000);
      expect(failure.incident.id).toBe(LATER_SERVER_ID);
    }
    expect(store.getState().signal.activeRequestId).toBe('current');
  });

  it('signals: an active generic failure cannot erase a stale server gate', () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };

    store.dispatch(fetchSignalsForViewport.pending('old', args));
    store.dispatch(fetchSignalsForViewport.pending('current', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'old', args, retryFailure(429, Date.now() + 10_000)),
    );
    store.dispatch(fetchSignalsForViewport.rejected(null, 'current', args, networkFailure()));

    expect(store.getState().signal.failure?.requiresManualRetry).toBe(true);
    expect(store.getState().signal.activeRequestId).toBeNull();
  });

  it('weather: a newer automatic success cannot erase a stale gate, but a later manual success can', async () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    const retryAt = Date.now() + 10_000;

    store.dispatch(fetchWeather.pending('old', args));
    store.dispatch(clearWeather());
    store.dispatch(fetchWeather.pending('new', args));
    store.dispatch(fetchWeather.rejected(null, 'old', args, retryFailure(429, retryAt)));
    store.dispatch(
      fetchWeather.fulfilled(
        {
          colorIndex: 3,
          colorIndexSource: 'api',
          location: { lat: 35, lon: 139 },
          timestamp: Date.now(),
        },
        'new',
        args,
      ),
    );

    expect(store.getState().weather.hasFetched).toBe(true);
    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);

    jest.advanceTimersByTime(10_000);
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(response(200, { colorIndex: 4, colorIndexSource: 'api' }));
    await store.dispatch(
      fetchWeather({
        ...args,
        manualRetry: true,
        acknowledgedRetryAtClientMs: retryAt,
      }),
    );

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(store.getState().weather.failure).toBeNull();
    expect(store.getState().weather.colorIndex).toBe(4);
  });

  it('weather: a generic manual retry failure preserves the prior gate', () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    const retryAt = Date.now();
    const manualArgs = {
      ...args,
      manualRetry: true as const,
      acknowledgedRetryAtClientMs: retryAt,
    };

    store.dispatch(fetchWeather.pending('limited', args));
    store.dispatch(fetchWeather.rejected(null, 'limited', args, retryFailure(503, retryAt)));
    store.dispatch(fetchWeather.pending('manual', manualArgs));
    store.dispatch(fetchWeather.rejected(null, 'manual', manualArgs, networkFailure()));

    expect(store.getState().weather.failure?.requiresManualRetry).toBe(true);
    expect(store.getState().weather.failure?.incident.id).toBe(SERVER_ID);
  });

  it('weather: clear ignores a stale generic failure', () => {
    const weather = weatherStore();
    const weatherArgs: FetchWeatherParams = { lat: 35, lon: 139 };
    weather.dispatch(fetchWeather.pending('weather-old', weatherArgs));
    weather.dispatch(clearWeather());
    weather.dispatch(fetchWeather.rejected(null, 'weather-old', weatherArgs, networkFailure()));
    expect(weather.getState().weather.failure).toBeNull();
  });

  it('signals: an explicit retry supersedes a hung automatic request after another request raises a gate', async () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };
    const retryAt = Date.now() + 10_000;

    store.dispatch(fetchSignalsForViewport.pending('limited', args));
    store.dispatch(fetchSignalsForViewport.pending('hung-auto', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'limited', args, retryFailure(429, retryAt)),
    );
    expect(store.getState().signal.activeRequestId).toBe('hung-auto');
    expect(store.getState().signal.activeManualRequestId).toBeNull();

    jest.advanceTimersByTime(10_000);
    let resolveFetch!: (value: Response) => void;
    jest.mocked(global.fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const manualArgs = {
      ...args,
      manualRetry: true as const,
      acknowledgedRetryAtClientMs: retryAt,
    };
    const first = store.dispatch(fetchSignalsForViewport(manualArgs));
    const second = store.dispatch(fetchSignalsForViewport(manualArgs));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(store.getState().signal.activeManualRequestId).not.toBeNull();
    resolveFetch(response(200, { signals: [] }));
    await Promise.all([first, second]);

    expect(store.getState().signal.failure).toBeNull();
    expect(store.getState().signal.activeRequestId).toBeNull();
    expect(store.getState().signal.activeManualRequestId).toBeNull();
  });

  it('signals: a click acknowledging an older gate cannot cross a newer gate', () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };
    const oldDeadline = Date.now() + 10_000;
    const currentDeadline = Date.now() + 60_000;

    store.dispatch(fetchSignalsForViewport.pending('limited', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(
        null,
        'limited',
        args,
        retryFailure(503, currentDeadline, LATER_SERVER_ID),
      ),
    );
    jest.advanceTimersByTime(60_000);

    void store.dispatch(
      fetchSignalsForViewport({
        ...args,
        manualRetry: true,
        acknowledgedRetryAtClientMs: oldDeadline,
      }),
    );

    expect(global.fetch).not.toHaveBeenCalled();
    expect(store.getState().signal.failure?.requiresManualRetry).toBe(true);
  });

  it('signals: manual success does not clear a newer gate observed while retrying', () => {
    const store = signalStore();
    const args: FetchSignalsParams = { h3Cells: ['cell'], resolution: 'r6' };
    const firstDeadline = Date.now();
    const newerDeadline = Date.now() + 60_000;
    const manualArgs = {
      ...args,
      manualRetry: true as const,
      acknowledgedRetryAtClientMs: firstDeadline,
    };

    store.dispatch(fetchSignalsForViewport.pending('limited', args));
    store.dispatch(
      fetchSignalsForViewport.rejected(null, 'limited', args, retryFailure(429, firstDeadline)),
    );
    store.dispatch(fetchSignalsForViewport.pending('manual', manualArgs));
    store.dispatch(
      fetchSignalsForViewport.rejected(
        null,
        'older-auto',
        args,
        retryFailure(503, newerDeadline, LATER_SERVER_ID),
      ),
    );
    store.dispatch(fetchSignalsForViewport.fulfilled([], 'manual', manualArgs));

    const failure = store.getState().signal.failure;
    expect(failure?.requiresManualRetry).toBe(true);
    if (failure?.requiresManualRetry) {
      expect(failure.retry.retryAtClientMs).toBe(newerDeadline);
      expect(failure.incident.id).toBe(LATER_SERVER_ID);
    }
  });

  it('weather: manual success does not clear a newer gate observed while retrying', () => {
    const store = weatherStore();
    const args: FetchWeatherParams = { lat: 35, lon: 139 };
    const firstDeadline = Date.now();
    const newerDeadline = Date.now() + 60_000;
    const manualArgs = {
      ...args,
      manualRetry: true as const,
      acknowledgedRetryAtClientMs: firstDeadline,
    };

    store.dispatch(fetchWeather.pending('limited', args));
    store.dispatch(fetchWeather.rejected(null, 'limited', args, retryFailure(429, firstDeadline)));
    store.dispatch(fetchWeather.pending('manual', manualArgs));
    store.dispatch(
      fetchWeather.rejected(
        null,
        'older-auto',
        args,
        retryFailure(503, newerDeadline, LATER_SERVER_ID),
      ),
    );
    store.dispatch(
      fetchWeather.fulfilled(
        {
          colorIndex: 4,
          colorIndexSource: 'api',
          location: { lat: 35, lon: 139 },
          timestamp: Date.now(),
        },
        'manual',
        manualArgs,
      ),
    );

    const failure = store.getState().weather.failure;
    expect(failure?.requiresManualRetry).toBe(true);
    if (failure?.requiresManualRetry) {
      expect(failure.retry.retryAtClientMs).toBe(newerDeadline);
      expect(failure.incident.id).toBe(LATER_SERVER_ID);
    }
  });

  it.each(['weather', 'signals'] as const)(
    '%s: a timed-out manual request preserves the gate and unlocks another explicit attempt',
    async (service) => {
      const store = service === 'weather' ? weatherStore() : signalStore();
      const retryAt = Date.now();
      const args =
        service === 'weather'
          ? ({ lat: 35, lon: 139 } satisfies FetchWeatherParams)
          : ({ h3Cells: ['cell'], resolution: 'r6' } satisfies FetchSignalsParams);

      if (service === 'weather') {
        const weather = store as ReturnType<typeof weatherStore>;
        const weatherArgs = args as FetchWeatherParams;
        weather.dispatch(fetchWeather.pending('limited', weatherArgs));
        weather.dispatch(
          fetchWeather.rejected(null, 'limited', weatherArgs, retryFailure(429, retryAt)),
        );
      } else {
        const signals = store as ReturnType<typeof signalStore>;
        const signalArgs = args as FetchSignalsParams;
        signals.dispatch(fetchSignalsForViewport.pending('limited', signalArgs));
        signals.dispatch(
          fetchSignalsForViewport.rejected(null, 'limited', signalArgs, retryFailure(429, retryAt)),
        );
      }

      jest.mocked(global.fetch).mockImplementationOnce((_input, init) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          );
        });
      });

      const request =
        service === 'weather'
          ? (store as ReturnType<typeof weatherStore>).dispatch(
              fetchWeather({
                ...(args as FetchWeatherParams),
                manualRetry: true,
                acknowledgedRetryAtClientMs: retryAt,
              }),
            )
          : (store as ReturnType<typeof signalStore>).dispatch(
              fetchSignalsForViewport({
                ...(args as FetchSignalsParams),
                manualRetry: true,
                acknowledgedRetryAtClientMs: retryAt,
              }),
            );

      jest.advanceTimersByTime(CLIENT_READ_REQUEST_TIMEOUT_MS);
      await request;

      const state = store.getState();
      const readState = service === 'weather' ? state.weather : state.signal;
      expect(readState.failure?.requiresManualRetry).toBe(true);
      expect(readState.activeManualRequestId).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    },
  );
});
