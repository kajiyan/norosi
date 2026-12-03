#!/usr/bin/env node
/**
 * Bounded staging calibration for the shared-NAT experiment gate.
 *
 * This deliberately exercises only POST /api/weather. It does not create wallets, authenticate,
 * write signals, request mint vouchers, or submit transactions. The target, client counts, retry
 * policy, and request budget are fixed so this cannot become an ad-hoc general-purpose load tool.
 *
 * Required environment:
 *   ALLOW_STAGING_LOAD=1
 *   CONFIRM_SHARED_UPSTASH_HEADROOM=1
 *   LOAD_CLIENTS=5|10|20|30|50
 *   BASIC_AUTH=user:password
 */

import { pathToFileURL } from 'node:url';

export const TARGET_ORIGIN = 'https://stg.norosi.xyz';
export const TARGET_ROUTE = '/api/weather';
export const ALLOWED_CLIENT_COUNTS = Object.freeze([5, 10, 20, 30, 50]);
export const EXPECTED_DEV_LIMIT = 100;
export const WINDOW_SETTLE_MS = 61_000;
export const REQUEST_TIMEOUT_MS = 12_000;
export const BURST_TIMEOUT_MS = 30_000;

// Fixed, non-personal synthetic coordinate. It is intentionally never included in output.
const WEATHER_BODY = Object.freeze({ latitude: 35.681236, longitude: 139.767125 });
// The fallback (source `seasonal_default`: colorIndex 13, "no weather recorded") is valid
// product behavior, but not a healthy downstream calibration.
const ALLOWED_SOURCES = new Set(['api', 'cache']);
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class LoadGateError extends Error {
  constructor(code, kind = 'runtime') {
    super(code);
    this.name = 'LoadGateError';
    this.code = code;
    this.kind = kind;
  }
}

function acknowledged(value) {
  return value === '1' || value === 'true';
}

function parseBasicCredential(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new LoadGateError('BASIC_AUTH_REQUIRED', 'configuration');
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new LoadGateError('BASIC_AUTH_INVALID', 'configuration');
  }
  const separator = value.indexOf(':');
  if (separator <= 0 || separator === value.length - 1) {
    throw new LoadGateError('BASIC_AUTH_INVALID', 'configuration');
  }
  return `Basic ${Buffer.from(value, 'utf8').toString('base64')}`;
}

/**
 * Parse and fail closed before any network call. No caller-controlled URL or concurrency value
 * is accepted; one invocation is exactly one approved rung.
 */
export function parseLoadConfiguration(env) {
  if (!acknowledged(env.ALLOW_STAGING_LOAD)) {
    throw new LoadGateError('STAGING_LOAD_ACK_REQUIRED', 'configuration');
  }
  if (!acknowledged(env.CONFIRM_SHARED_UPSTASH_HEADROOM)) {
    throw new LoadGateError('SHARED_UPSTASH_ACK_REQUIRED', 'configuration');
  }

  const rawClients = env.LOAD_CLIENTS;
  if (!/^(5|10|20|30|50)$/.test(rawClients ?? '')) {
    throw new LoadGateError('LOAD_CLIENTS_INVALID', 'configuration');
  }
  const clients = Number(rawClients);

  return {
    clients,
    authorization: parseBasicCredential(env.BASIC_AUTH),
  };
}

function armTimer(callback, timeoutMs) {
  const timer = setTimeout(callback, timeoutMs);
  timer.unref?.();
  return timer;
}

function safeFailure(error) {
  return error instanceof LoadGateError
    ? error
    : new LoadGateError('UNEXPECTED_RUNNER_FAILURE', 'runtime');
}

async function requestWeather({ fetchImpl, authorization, parentSignal, now, requestTimeoutMs }) {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort();

  if (parentSignal?.aborted) {
    controller.abort();
  } else {
    parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  }

  const timer = armTimer(() => {
    timedOut = true;
    controller.abort();
  }, requestTimeoutMs);
  const startedAt = now();

  try {
    let response;
    try {
      response = await fetchImpl(`${TARGET_ORIGIN}${TARGET_ROUTE}`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization,
          'content-type': 'application/json',
        },
        body: JSON.stringify(WEATHER_BODY),
        signal: controller.signal,
      });
    } catch {
      if (timedOut) throw new LoadGateError('REQUEST_TIMEOUT');
      if (parentSignal?.aborted) throw new LoadGateError('BURST_ABORTED');
      throw new LoadGateError('NETWORK_FAILURE');
    }

    if (!Number.isInteger(response?.status) || response.status !== 200) {
      const status =
        Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599
          ? response.status
          : 'UNEXPECTED';
      // We intentionally do not inspect an error body (it may contain unsafe detail), but still
      // abort this request so undici releases the unread body/socket promptly.
      controller.abort();
      throw new LoadGateError(`HTTP_${status}`);
    }

    let body;
    try {
      body = await response.json();
    } catch {
      if (timedOut) throw new LoadGateError('REQUEST_TIMEOUT');
      if (parentSignal?.aborted) throw new LoadGateError('BURST_ABORTED');
      throw new LoadGateError('RESPONSE_JSON_INVALID');
    }

    if (
      !Number.isInteger(body?.colorIndex) ||
      body.colorIndex < 0 ||
      body.colorIndex > 13 ||
      !ALLOWED_SOURCES.has(body?.colorIndexSource) ||
      !UUID_V4_RE.test(body?.requestId ?? '')
    ) {
      throw new LoadGateError('RESPONSE_SCHEMA_INVALID');
    }

    const rawRemaining = response.headers?.get?.('x-ratelimit-remaining');
    if (!/^(0|[1-9]\d*)$/.test(rawRemaining ?? '')) {
      throw new LoadGateError('RATE_LIMIT_HEADER_INVALID');
    }
    const remaining = Number(rawRemaining);
    if (!Number.isSafeInteger(remaining) || remaining > EXPECTED_DEV_LIMIT) {
      throw new LoadGateError('RATE_LIMIT_HEADER_INVALID');
    }

    return {
      latencyMs: Math.max(0, now() - startedAt),
      remaining,
      source: body.colorIndexSource,
    };
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

function percentile(sortedValues, percentileValue) {
  const index = Math.max(0, Math.ceil(sortedValues.length * percentileValue) - 1);
  return sortedValues[index];
}

function assertFreshDevWindow(results, clients) {
  const actual = results.map((result) => result.remaining).sort((a, b) => a - b);
  const expected = Array.from(
    { length: clients },
    (_, index) => EXPECTED_DEV_LIMIT - clients + index,
  );
  if (
    actual.length !== expected.length ||
    actual.some((value, index) => value !== expected[index])
  ) {
    throw new LoadGateError('RATE_LIMIT_WINDOW_MISMATCH');
  }
}

/**
 * One prewarm call starts a known fixed window. Waiting 61 seconds lets it expire; the measured
 * requests are then launched as one simultaneous burst. There are no retries and the hard network
 * budget is exactly 1 + clients.
 */
export async function runSharedNatCalibration({
  configuration,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  requestTimeoutMs = REQUEST_TIMEOUT_MS,
  burstTimeoutMs = BURST_TIMEOUT_MS,
}) {
  const { clients, authorization } = configuration;
  if (!ALLOWED_CLIENT_COUNTS.includes(clients) || typeof authorization !== 'string') {
    throw new LoadGateError('CONFIGURATION_NOT_VALIDATED', 'configuration');
  }

  await requestWeather({
    fetchImpl,
    authorization,
    parentSignal: undefined,
    now,
    requestTimeoutMs,
  });

  try {
    await sleep(WINDOW_SETTLE_MS);
  } catch {
    throw new LoadGateError('WINDOW_WAIT_FAILED');
  }

  const burstController = new AbortController();
  let firstFailure;
  const burstTimer = armTimer(() => {
    firstFailure ??= new LoadGateError('BURST_TIMEOUT');
    burstController.abort();
  }, burstTimeoutMs);

  try {
    const requests = Array.from({ length: clients }, () =>
      requestWeather({
        fetchImpl,
        authorization,
        parentSignal: burstController.signal,
        now,
        requestTimeoutMs,
      }).catch((error) => {
        firstFailure ??= safeFailure(error);
        burstController.abort();
        throw error;
      }),
    );

    const settled = await Promise.allSettled(requests);
    if (firstFailure) throw firstFailure;
    if (settled.some((result) => result.status === 'rejected')) {
      throw new LoadGateError('UNEXPECTED_RUNNER_FAILURE');
    }

    const results = settled.map((result) => result.value);
    assertFreshDevWindow(results, clients);

    const latencies = results.map((result) => result.latencyMs).sort((a, b) => a - b);
    const sources = results.reduce(
      (counts, result) => ({ ...counts, [result.source]: counts[result.source] + 1 }),
      { api: 0, cache: 0 },
    );
    return {
      verdict: 'PASS',
      scope: 'weather_rate_limit',
      target: 'staging',
      route: TARGET_ROUTE,
      clients,
      concurrency: clients,
      retries: 0,
      networkRequests: clients + 1,
      status200: clients,
      sources,
      remaining: {
        min: EXPECTED_DEV_LIMIT - clients,
        max: EXPECTED_DEV_LIMIT - 1,
      },
      latencyMs: {
        p50: percentile(latencies, 0.5),
        p95: percentile(latencies, 0.95),
        max: latencies.at(-1),
      },
    };
  } finally {
    clearTimeout(burstTimer);
    burstController.abort();
  }
}

export async function main({
  env = process.env,
  fetchImpl = globalThis.fetch,
  sleep,
  now,
  log = console,
} = {}) {
  let configuration;
  try {
    configuration = parseLoadConfiguration(env);
    const summary = await runSharedNatCalibration({
      configuration,
      fetchImpl,
      ...(sleep ? { sleep } : {}),
      ...(now ? { now } : {}),
    });
    log.log(JSON.stringify(summary));
    return 0;
  } catch (error) {
    const failure = safeFailure(error);
    log.error(
      JSON.stringify({
        verdict: 'FAIL',
        scope: 'weather_rate_limit',
        target: 'staging',
        route: TARGET_ROUTE,
        clients: configuration?.clients ?? null,
        error: failure.code,
      }),
    );
    return failure.kind === 'configuration' ? 2 : 3;
  }
}

const isMain =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  process.exitCode = await main();
}
