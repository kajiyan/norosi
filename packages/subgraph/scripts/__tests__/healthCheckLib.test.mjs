import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBlockNumberRpcBody,
  safeHost,
  parseMetaResponse,
  parseBlockNumberResponse,
  parsePositiveInt,
  parseBooleanFlag,
  resolveQueryUrl,
  resolveOrigin,
  evaluateHealth,
  redactUrls,
  DEFAULT_GATEWAY_ORIGIN,
} from '../healthCheckLib.mjs';

const GATEWAY = 'https://gateway.thegraph.com/api/SECRETKEY123/subgraphs/id/GkF3abc';
const STUDIO = 'https://api.studio.thegraph.com/query/1754823/norosi-dev/v4.2';

function baseHealth(overrides = {}) {
  return {
    indexedBlock: 1000,
    blockTimestamp: 1_700_000_000,
    headBlock: 1005,
    nowSec: 1_700_000_000,
    maxLag: 120,
    maxAgeSec: 900,
    maxFutureBlocks: 10,
    hasIndexingErrors: false,
    failOnIndexingErrors: true,
    ...overrides,
  };
}

test('buildBlockNumberRpcBody → eth_blockNumber payload', () => {
  assert.deepEqual(buildBlockNumberRpcBody(), {
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_blockNumber',
    params: [],
  });
});

test('safeHost returns host only, never the key-bearing path', () => {
  assert.equal(safeHost(GATEWAY), 'gateway.thegraph.com');
  assert.ok(!safeHost(GATEWAY).includes('SECRETKEY123'));
  assert.equal(safeHost('not a url'), 'unknown-host');
});

test('parseMetaResponse: valid → fields', () => {
  const out = parseMetaResponse({
    data: {
      _meta: {
        block: { number: 42, hash: '0x', timestamp: 1700 },
        deployment: 'Qm',
        hasIndexingErrors: false,
      },
    },
  });
  assert.deepEqual(out, {
    indexedBlock: 42,
    blockTimestamp: 1700,
    deployment: 'Qm',
    hasIndexingErrors: false,
  });
});

test('redactUrls strips http(s) URL tokens, keeps the rest', () => {
  assert.equal(
    redactUrls('down see https://x.alchemy.com/v2/KEY now'),
    'down see [redacted-url] now',
  );
  assert.equal(redactUrls('no url here'), 'no url here');
  assert.ok(!redactUrls('err https://gateway.thegraph.com/api/SECRET/x').includes('SECRET'));
});

test('parseMetaResponse: GraphQL errors[] throws', () => {
  assert.throws(() => parseMetaResponse({ errors: [{ message: 'boom' }] }), /GraphQL errors: boom/);
});

test('parseMetaResponse: a URL in the GraphQL error.message is redacted', () => {
  assert.throws(
    () =>
      parseMetaResponse({ errors: [{ message: 'bad https://gateway.thegraph.com/api/SECRET/x' }] }),
    (e) => e.message.includes('[redacted-url]') && !e.message.includes('SECRET'),
  );
});

test('parseBlockNumberResponse: a URL in the RPC error.message is redacted', () => {
  assert.throws(
    () =>
      parseBlockNumberResponse({
        error: { message: 'down https://polygon.g.alchemy.com/v2/RPCKEY' },
      }),
    (e) => e.message.includes('[redacted-url]') && !e.message.includes('RPCKEY'),
  );
});

test('parseMetaResponse: missing _meta / block throws', () => {
  assert.throws(() => parseMetaResponse({ data: {} }), /missing _meta\.block/);
  assert.throws(() => parseMetaResponse({ data: { _meta: {} } }), /missing _meta\.block/);
});

test('parseBlockNumberResponse: hex → number, error/non-hex throw', () => {
  assert.equal(parseBlockNumberResponse({ result: '0x10' }), 16);
  assert.throws(
    () => parseBlockNumberResponse({ error: { message: 'rl' } }),
    /RPC eth_blockNumber error/,
  );
  assert.throws(() => parseBlockNumberResponse({ result: 'zzz' }), /non-hex/);
});

test('parsePositiveInt: empty→default, valid→value, invalid→throw', () => {
  assert.equal(parsePositiveInt(undefined, 'X', 120), 120);
  assert.equal(parsePositiveInt('  ', 'X', 120), 120);
  assert.equal(parsePositiveInt('150', 'X', 120), 150);
  assert.throws(() => parsePositiveInt('abc', 'X', 120), /X must be a positive integer/);
  assert.throws(() => parsePositiveInt('0', 'X', 120), /positive integer/);
  assert.throws(() => parsePositiveInt('-5', 'X', 120), /positive integer/);
});

test('parseBooleanFlag: empty→default, true/false, else→throw', () => {
  assert.equal(parseBooleanFlag(undefined, 'F', true), true);
  assert.equal(parseBooleanFlag('false', 'F', true), false);
  assert.equal(parseBooleanFlag('TRUE', 'F', false), true);
  assert.throws(() => parseBooleanFlag('yes', 'F', true), /F must be "true" or "false"/);
});

test('resolveQueryUrl: priority order + whitespace candidate skipped', () => {
  assert.equal(resolveQueryUrl({ SUBGRAPH_QUERY_URL: 'a', SUBGRAPH_URL: 'b' }), 'a');
  assert.equal(resolveQueryUrl({ SUBGRAPH_URL: 'b' }), 'b');
  assert.equal(resolveQueryUrl({ SUBGRAPH_QUERY_URL: '   ', SUBGRAPH_URL: 'b' }), 'b');
  assert.equal(resolveQueryUrl({ POLYGON_SUBGRAPH_URL: 'c' }), 'c');
  assert.equal(resolveQueryUrl({ NEXT_PUBLIC_POLYGON_SUBGRAPH_URL: 'd' }), 'd');
  assert.equal(resolveQueryUrl({}), null);
});

test('resolveOrigin: explicit wins; gateway→default; studio→null', () => {
  assert.equal(resolveOrigin(GATEWAY, { SUBGRAPH_ORIGIN: 'https://x.test' }), 'https://x.test');
  assert.equal(resolveOrigin(GATEWAY, {}), DEFAULT_GATEWAY_ORIGIN);
  assert.equal(resolveOrigin(STUDIO, {}), null);
});

test('evaluateHealth: healthy within lag', () => {
  const r = evaluateHealth(baseHealth());
  assert.equal(r.healthy, true);
  assert.deepEqual(r.reasons, []);
});

test('evaluateHealth: lag exceeded → unhealthy', () => {
  const r = evaluateHealth(baseHealth({ indexedBlock: 1000, headBlock: 2000 }));
  assert.equal(r.healthy, false);
  assert.match(r.reasons.join(), /lags chain head by 1000/);
});

test('evaluateHealth: indexed far ahead of head (network mismatch) → unhealthy', () => {
  const r = evaluateHealth(baseHealth({ indexedBlock: 2000, headBlock: 1000 }));
  assert.equal(r.healthy, false);
  assert.match(r.reasons.join(), /ahead of chain head/);
});

test('evaluateHealth: indexed slightly ahead within tolerance → healthy', () => {
  const r = evaluateHealth(baseHealth({ indexedBlock: 1005, headBlock: 1000 }));
  assert.equal(r.healthy, true);
});

test('evaluateHealth: stale timestamp (no RPC) → unhealthy; fresh → healthy', () => {
  const stale = evaluateHealth(
    baseHealth({
      headBlock: null,
      blockTimestamp: 1_700_000_000,
      nowSec: 1_700_001_000,
      maxAgeSec: 900,
    }),
  );
  assert.equal(stale.healthy, false);
  assert.match(stale.reasons.join(), /old > 900s/);

  const fresh = evaluateHealth(
    baseHealth({ headBlock: null, blockTimestamp: 1_700_000_000, nowSec: 1_700_000_100 }),
  );
  assert.equal(fresh.healthy, true);
});

test('evaluateHealth: hasIndexingErrors honors failOnIndexingErrors flag', () => {
  assert.equal(evaluateHealth(baseHealth({ hasIndexingErrors: true })).healthy, false);
  assert.equal(
    evaluateHealth(baseHealth({ hasIndexingErrors: true, failOnIndexingErrors: false })).healthy,
    true,
  );
});

test('evaluateHealth: non-positive indexed block → unhealthy', () => {
  assert.equal(evaluateHealth(baseHealth({ indexedBlock: 0 })).healthy, false);
});
