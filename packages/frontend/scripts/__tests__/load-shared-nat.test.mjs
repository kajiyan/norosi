import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TARGET_ORIGIN,
  TARGET_ROUTE,
  WINDOW_SETTLE_MS,
  LoadGateError,
  parseLoadConfiguration,
  runSharedNatCalibration,
  main,
} from '../load-shared-nat.mjs';

const UUIDS = Array.from(
  { length: 64 },
  (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
);

function headers(values = {}) {
  const normalized = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key.toLowerCase(), String(value)]),
  );
  return { get: (key) => normalized[String(key).toLowerCase()] ?? null };
}

function weatherResponse({ status = 200, remaining = 99, body, index = 0 } = {}) {
  return {
    status,
    headers: headers({ 'x-ratelimit-remaining': remaining }),
    json: async () =>
      body ?? {
        colorIndex: index % 14,
        colorIndexSource: 'cache',
        requestId: UUIDS[index],
      },
  };
}

const VALID_ENV = {
  ALLOW_STAGING_LOAD: '1',
  CONFIRM_SHARED_UPSTASH_HEADROOM: '1',
  LOAD_CLIENTS: '5',
  BASIC_AUTH: 'operator:correct horse battery staple',
};

function validConfiguration(overrides = {}) {
  return parseLoadConfiguration({ ...VALID_ENV, ...overrides });
}

async function expectGateCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof LoadGateError);
    assert.equal(error.code, code);
    return true;
  });
}

test('configuration requires both acknowledgements, an approved rung, and valid Basic auth', () => {
  const cases = [
    [{ ...VALID_ENV, ALLOW_STAGING_LOAD: undefined }, 'STAGING_LOAD_ACK_REQUIRED'],
    [{ ...VALID_ENV, CONFIRM_SHARED_UPSTASH_HEADROOM: 'false' }, 'SHARED_UPSTASH_ACK_REQUIRED'],
    [{ ...VALID_ENV, LOAD_CLIENTS: '51' }, 'LOAD_CLIENTS_INVALID'],
    [{ ...VALID_ENV, LOAD_CLIENTS: '05' }, 'LOAD_CLIENTS_INVALID'],
    [{ ...VALID_ENV, BASIC_AUTH: undefined }, 'BASIC_AUTH_REQUIRED'],
    [{ ...VALID_ENV, BASIC_AUTH: 'missing-separator' }, 'BASIC_AUTH_INVALID'],
    [{ ...VALID_ENV, BASIC_AUTH: 'user:\nsecret' }, 'BASIC_AUTH_INVALID'],
  ];

  for (const [env, expectedCode] of cases) {
    assert.throws(
      () => parseLoadConfiguration(env),
      (error) => error instanceof LoadGateError && error.code === expectedCode,
    );
  }
});

test('configuration accepts GitHub boolean input and never accepts a caller target URL', () => {
  const configuration = parseLoadConfiguration({
    ...VALID_ENV,
    CONFIRM_SHARED_UPSTASH_HEADROOM: 'true',
    BASE_URL: 'https://attacker.example',
  });
  assert.equal(configuration.clients, 5);
  assert.equal(
    configuration.authorization,
    `Basic ${Buffer.from(VALID_ENV.BASIC_AUTH).toString('base64')}`,
  );
  assert.equal(TARGET_ORIGIN, 'https://stg.norosi.xyz');
});

test('configuration accepts only the five staged ramp sizes', () => {
  for (const clients of ['5', '10', '20', '30', '50']) {
    assert.equal(validConfiguration({ LOAD_CLIENTS: clients }).clients, Number(clients));
  }
});

test('successful rung prewarms, waits for expiry, launches all clients together, and checks exact remaining set', async () => {
  const configuration = validConfiguration();
  const waits = [];
  const calls = [];
  const pending = [];
  const shuffledRemaining = [99, 95, 98, 96, 97];
  let measuredStarted = 0;

  const fetchImpl = (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) {
      return Promise.resolve(weatherResponse({ remaining: 73, index: 0 }));
    }

    const measuredIndex = calls.length - 2;
    measuredStarted += 1;
    return new Promise((resolve) => {
      pending.push(() =>
        resolve(
          weatherResponse({
            remaining: shuffledRemaining[measuredIndex],
            index: measuredIndex + 1,
          }),
        ),
      );
      if (measuredStarted === 5) queueMicrotask(() => pending.forEach((release) => release()));
    });
  };

  const summary = await runSharedNatCalibration({
    configuration,
    fetchImpl,
    sleep: async (ms) => waits.push(ms),
    requestTimeoutMs: 1_000,
    burstTimeoutMs: 1_000,
  });

  assert.deepEqual(waits, [WINDOW_SETTLE_MS]);
  assert.equal(calls.length, 6);
  assert.equal(measuredStarted, 5);
  for (const { url, options } of calls) {
    assert.equal(url, `${TARGET_ORIGIN}${TARGET_ROUTE}`);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, configuration.authorization);
    assert.equal(options.headers['content-type'], 'application/json');
  }
  const { latencyMs, ...stableSummary } = summary;
  assert.deepEqual(stableSummary, {
    verdict: 'PASS',
    scope: 'weather_rate_limit',
    target: 'staging',
    route: '/api/weather',
    clients: 5,
    concurrency: 5,
    retries: 0,
    networkRequests: 6,
    status200: 5,
    sources: { api: 0, cache: 5 },
    remaining: { min: 95, max: 99 },
  });
  assert.ok(Number.isFinite(latencyMs.p50) && latencyMs.p50 >= 0);
  assert.ok(Number.isFinite(latencyMs.p95) && latencyMs.p95 >= latencyMs.p50);
  assert.ok(Number.isFinite(latencyMs.max) && latencyMs.max >= latencyMs.p95);
});

test('the 50-client rung starts all 50 measured requests before any response is released', async () => {
  const configuration = validConfiguration({ LOAD_CLIENTS: '50' });
  const releases = [];
  let calls = 0;
  let measuredStarted = 0;

  const fetchImpl = async (_url, _options) => {
    calls += 1;
    if (calls === 1) return weatherResponse({ remaining: 99, index: 0 });

    const measuredIndex = calls - 2;
    measuredStarted += 1;
    return new Promise((resolve) => {
      releases.push(() =>
        resolve(
          weatherResponse({
            remaining: 99 - measuredIndex,
            index: measuredIndex + 1,
          }),
        ),
      );
      if (measuredStarted === 50) {
        queueMicrotask(() => releases.reverse().forEach((release) => release()));
      }
    });
  };

  const summary = await runSharedNatCalibration({
    configuration,
    fetchImpl,
    sleep: async () => {},
    requestTimeoutMs: 1_000,
    burstTimeoutMs: 1_000,
  });

  assert.equal(calls, 51);
  assert.equal(measuredStarted, 50);
  assert.equal(summary.clients, 50);
  assert.equal(summary.concurrency, 50);
  assert.equal(summary.networkRequests, 51);
  assert.deepEqual(summary.remaining, { min: 50, max: 99 });
});

test('429, 503, invalid schema, and malformed remaining header fail closed without retry', async () => {
  const cases = [
    [weatherResponse({ status: 429 }), 'HTTP_429'],
    [weatherResponse({ status: 503 }), 'HTTP_503'],
    [
      weatherResponse({
        body: { colorIndex: 14, colorIndexSource: 'cache', requestId: UUIDS[1] },
      }),
      'RESPONSE_SCHEMA_INVALID',
    ],
    [
      weatherResponse({
        body: {
          colorIndex: 2,
          colorIndexSource: 'seasonal_default',
          requestId: UUIDS[1],
        },
      }),
      'RESPONSE_SCHEMA_INVALID',
    ],
    [weatherResponse({ remaining: '99 ' }), 'RATE_LIMIT_HEADER_INVALID'],
  ];

  for (const [failureResponse, expectedCode] of cases) {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1) return weatherResponse({ remaining: 99, index: 0 });
      if (calls === 2) return failureResponse;
      return weatherResponse({ remaining: 100 - calls, index: calls });
    };

    await expectGateCode(
      runSharedNatCalibration({
        configuration: validConfiguration(),
        fetchImpl,
        sleep: async () => {},
        requestTimeoutMs: 1_000,
        burstTimeoutMs: 1_000,
      }),
      expectedCode,
    );
    assert.equal(calls, 6);
  }
});

test('a measured 503 remains the cause while all sibling requests are aborted', async () => {
  let calls = 0;
  const measuredSignals = [];
  const neverUntilAbort = (_url, options) =>
    new Promise((_, reject) => {
      const fail = () => reject(new Error('aborted sibling detail must stay closed'));
      if (options.signal.aborted) fail();
      else options.signal.addEventListener('abort', fail, { once: true });
    });

  await expectGateCode(
    runSharedNatCalibration({
      configuration: validConfiguration(),
      fetchImpl: (url, options) => {
        calls += 1;
        if (calls === 1) return Promise.resolve(weatherResponse({ remaining: 99 }));
        measuredSignals.push(options.signal);
        if (calls === 2) return Promise.resolve(weatherResponse({ status: 503 }));
        return neverUntilAbort(url, options);
      },
      sleep: async () => {},
      requestTimeoutMs: 1_000,
      burstTimeoutMs: 1_000,
    }),
    'HTTP_503',
  );

  assert.equal(calls, 6);
  assert.equal(measuredSignals.length, 5);
  assert.ok(measuredSignals.every((signal) => signal.aborted));
});

test('missing, duplicate, or background-polluted remaining values fail the fresh-window proof', async () => {
  for (const remainingValues of [
    [95, 96, 97, 98, 98],
    [94, 95, 96, 97, 98],
  ]) {
    let calls = 0;
    await expectGateCode(
      runSharedNatCalibration({
        configuration: validConfiguration(),
        fetchImpl: async () => {
          calls += 1;
          if (calls === 1) return weatherResponse({ remaining: 99, index: 0 });
          return weatherResponse({
            remaining: remainingValues[calls - 2],
            index: calls,
          });
        },
        sleep: async () => {},
        requestTimeoutMs: 1_000,
        burstTimeoutMs: 1_000,
      }),
      'RATE_LIMIT_WINDOW_MISMATCH',
    );
    assert.equal(calls, 6);
  }
});

test('request and whole-burst deadlines abort hung fetches and preserve the first failure code', async () => {
  // Production timers are unref()'d by design. Keep this hermetic test process alive long enough
  // to observe them while the mocked fetch promises are intentionally pending.
  const keepAlive = setTimeout(() => {}, 2_000);
  const neverUntilAbort = (_url, options) =>
    new Promise((_, reject) => {
      const fail = () => reject(new Error('aborted transport detail must stay closed'));
      if (options.signal.aborted) fail();
      else options.signal.addEventListener('abort', fail, { once: true });
    });

  try {
    let calls = 0;
    await expectGateCode(
      runSharedNatCalibration({
        configuration: validConfiguration(),
        fetchImpl: (...args) => {
          calls += 1;
          return neverUntilAbort(...args);
        },
        sleep: async () => {},
        requestTimeoutMs: 10,
        burstTimeoutMs: 100,
      }),
      'REQUEST_TIMEOUT',
    );
    assert.equal(calls, 1);

    calls = 0;
    await expectGateCode(
      runSharedNatCalibration({
        configuration: validConfiguration(),
        fetchImpl: (...args) => {
          calls += 1;
          if (calls === 1) return Promise.resolve(weatherResponse({ remaining: 99 }));
          return neverUntilAbort(...args);
        },
        sleep: async () => {},
        requestTimeoutMs: 500,
        burstTimeoutMs: 10,
      }),
      'BURST_TIMEOUT',
    );
    assert.equal(calls, 6);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('main validates before fetch and emits only a closed, secret-free failure summary', async () => {
  let calls = 0;
  const logs = [];
  const secret = VALID_ENV.BASIC_AUTH;
  const responseSecret = 'server-body-must-not-appear';

  const exitCode = await main({
    env: VALID_ENV,
    fetchImpl: async () => {
      calls += 1;
      throw new Error(`${secret} ${responseSecret}`);
    },
    sleep: async () => {},
    log: {
      log: (value) => logs.push(String(value)),
      error: (value) => logs.push(String(value)),
    },
  });

  assert.equal(exitCode, 3);
  assert.equal(calls, 1);
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), {
    verdict: 'FAIL',
    scope: 'weather_rate_limit',
    target: 'staging',
    route: '/api/weather',
    clients: 5,
    error: 'NETWORK_FAILURE',
  });
  assert.ok(!logs[0].includes(secret));
  assert.ok(!logs[0].includes(responseSecret));
  assert.ok(!logs[0].includes('35.681236'));

  calls = 0;
  const invalidExit = await main({
    env: { ...VALID_ENV, ALLOW_STAGING_LOAD: '0' },
    fetchImpl: async () => {
      calls += 1;
      return weatherResponse();
    },
    log: { log() {}, error() {} },
  });
  assert.equal(invalidExit, 2);
  assert.equal(calls, 0);
});
