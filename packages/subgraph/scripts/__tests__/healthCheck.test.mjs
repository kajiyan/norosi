import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runHealthCheck } from '../health-check.mjs';

const GATEWAY = 'https://gateway.thegraph.com/api/SECRETKEY123/subgraphs/id/GkF3abc';
const STUDIO = 'https://api.studio.thegraph.com/query/1754823/norosi-dev/v4.2';
const RPC = 'https://polygon-mainnet.g.alchemy.com/v2/RPCKEY999';
const NOW_MS = 1_700_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function metaBody({ number = 1000, timestamp = NOW_SEC, hasIndexingErrors = false } = {}) {
  return {
    data: {
      _meta: { block: { number, hash: '0x', timestamp }, deployment: 'Qm', hasIndexingErrors },
    },
  };
}

function recordingFetch(impl) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, headers: opts?.headers ?? {} });
    return impl(url, opts, calls.length);
  };
  fn.calls = calls;
  return fn;
}

function captureLog() {
  const messages = [];
  const push = (m) => messages.push(String(m));
  return { log: push, warn: push, error: push, messages };
}

function isMeta(opts) {
  return Boolean(JSON.parse(opts.body).query);
}

const baseArgs = (over) => ({
  network: 'polygon',
  log: captureLog(),
  now: () => NOW_MS,
  sleep: async () => {},
  ...over,
});

test('gateway URL → Origin header is sent', async () => {
  const fetchImpl = recordingFetch(async () => jsonResponse(200, metaBody()));
  const log = captureLog();
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY }, fetchImpl, log }),
  );
  assert.equal(res.code, 0);
  assert.equal(fetchImpl.calls[0].headers.origin, 'https://norosi.xyz');
});

test('studio URL → Origin header is NOT sent', async () => {
  const fetchImpl = recordingFetch(async () => jsonResponse(200, metaBody()));
  const res = await runHealthCheck(
    baseArgs({ network: 'amoy', env: { SUBGRAPH_QUERY_URL: STUDIO }, fetchImpl }),
  );
  assert.equal(res.code, 0);
  assert.equal(fetchImpl.calls[0].headers.origin, undefined);
});

test('403 → output is host-only, no full URL / API key leaked', async () => {
  const fetchImpl = recordingFetch(async () => jsonResponse(403, {}));
  const log = captureLog();
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY }, fetchImpl, log }),
  );
  assert.equal(res.code, 1);
  const joined = log.messages.join('\n');
  assert.ok(joined.includes('gateway.thegraph.com'));
  assert.ok(joined.includes('Origin'));
  assert.ok(!joined.includes('SECRETKEY123'));
  assert.ok(!joined.includes('/subgraphs/id/'));
});

test('fetch throws an Error containing the full URL → key never logged', async () => {
  const fetchImpl = recordingFetch(async () => {
    throw new Error('connect ECONNREFUSED ' + GATEWAY);
  });
  const log = captureLog();
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY }, fetchImpl, log }),
  );
  assert.equal(res.code, 1);
  assert.ok(!log.messages.join('\n').includes('SECRETKEY123'));
});

test('RPC configured but read fails → unhealthy (no timestamp fallback), RPC key not leaked', async () => {
  const fetchImpl = recordingFetch(async (url, opts) => {
    if (isMeta(opts)) return jsonResponse(200, metaBody()); // meta healthy + fresh
    throw new Error('rpc down ' + RPC); // eth_blockNumber
  });
  const log = captureLog();
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY, SUBGRAPH_RPC_URL: RPC }, fetchImpl, log }),
  );
  assert.equal(res.code, 1); // did NOT fall back to the (fresh) block timestamp
  const joined = log.messages.join('\n');
  assert.ok(joined.includes('polygon-mainnet.g.alchemy.com'));
  assert.ok(!joined.includes('RPCKEY999'));
});

test('RPC returns a JSON-RPC error whose message contains the URL → key not leaked', async () => {
  const fetchImpl = recordingFetch(async (url, opts) => {
    if (isMeta(opts)) return jsonResponse(200, metaBody());
    // HTTP 200 with a JSON-RPC error body that echoes the (key-bearing) URL.
    return jsonResponse(200, { error: { code: -32000, message: 'boom ' + RPC } });
  });
  const log = captureLog();
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY, SUBGRAPH_RPC_URL: RPC }, fetchImpl, log }),
  );
  assert.equal(res.code, 1);
  const joined = log.messages.join('\n');
  assert.ok(joined.includes('[redacted-url]'));
  assert.ok(!joined.includes('RPCKEY999'));
});

test('RPC head within lag → healthy', async () => {
  const fetchImpl = recordingFetch(async (url, opts) => {
    if (isMeta(opts)) return jsonResponse(200, metaBody({ number: 1000 }));
    return jsonResponse(200, { result: '0x3e9' }); // 1001
  });
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY, SUBGRAPH_RPC_URL: RPC }, fetchImpl }),
  );
  assert.equal(res.code, 0);
});

test('invalid threshold env → exit 1 (config error)', async () => {
  const fetchImpl = recordingFetch(async () => jsonResponse(200, metaBody()));
  const res = await runHealthCheck(
    baseArgs({ env: { SUBGRAPH_QUERY_URL: GATEWAY, SUBGRAPH_MAX_BLOCK_LAG: 'abc' }, fetchImpl }),
  );
  assert.equal(res.code, 1);
});

test('missing URL → exit 1', async () => {
  const res = await runHealthCheck(
    baseArgs({ env: {}, fetchImpl: recordingFetch(async () => jsonResponse(200, {})) }),
  );
  assert.equal(res.code, 1);
});

test('--wait polls until healthy (injected sleep)', async () => {
  let metaCalls = 0;
  const fetchImpl = recordingFetch(async (url, opts) => {
    if (isMeta(opts)) {
      metaCalls += 1;
      // First poll stale (very old timestamp), then fresh.
      return jsonResponse(
        200,
        metaBody({ timestamp: metaCalls === 1 ? NOW_SEC - 100_000 : NOW_SEC }),
      );
    }
    return jsonResponse(200, { result: '0x3e9' });
  });
  let slept = 0;
  const res = await runHealthCheck(
    baseArgs({
      network: 'amoy',
      wait: true,
      env: { SUBGRAPH_QUERY_URL: STUDIO }, // no RPC → timestamp freshness path
      fetchImpl,
      sleep: async () => {
        slept += 1;
      },
    }),
  );
  assert.equal(res.code, 0);
  assert.ok(slept >= 1);
  assert.ok(metaCalls >= 2);
});
