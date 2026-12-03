#!/usr/bin/env node
// Subgraph health gate CLI (Issue #227). Queries the subgraph `_meta` (the only
// health signal the decentralized gateway exposes) and, when an RPC URL is given,
// compares the indexed block to chain head. Exits 0 (healthy) / 1 (unhealthy or
// misconfigured). Used by deploy-prod.yml to block a prod deploy on a broken /
// badly-lagging subgraph.
//
//   node scripts/health-check.mjs <network> [--wait]
//
// SECURITY: the prod gateway query URL embeds the API key in its path. This script
// NEVER logs the full URL/href — only safeHost(url). fetch / HTTP / RPC error
// messages can contain the URL, so they are summarized to host + status and never
// printed raw. Keep that invariant (mirrors preflight-prod-secrets.ts).

import { pathToFileURL } from 'node:url';
import {
  META_QUERY,
  buildBlockNumberRpcBody,
  parseMetaResponse,
  parseBlockNumberResponse,
  parsePositiveInt,
  parseBooleanFlag,
  resolveQueryUrl,
  resolveOrigin,
  evaluateHealth,
  safeHost,
  redactUrls,
} from './healthCheckLib.mjs';

const FETCH_TIMEOUT_MS = 10_000;
const FETCH_RETRIES = 2;
const POLL_INTERVAL_MS = 15_000;

/** A non-leaking error: only ever carries host + status, never the URL/path. */
class SanitizedError extends Error {}

async function postJson(fetchImpl, url, body, { origin } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin) headers['origin'] = origin;
  const host = safeHost(url);
  let lastStatus = 0;

  for (let attempt = 0; attempt <= FETCH_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      lastStatus = res.status;
      // Retry transient failures: 5xx + 429 (rate limit).
      if (res.status >= 500 || res.status === 429) {
        if (attempt < FETCH_RETRIES) continue;
        throw new SanitizedError(`${host} returned HTTP ${res.status}`);
      }
      if (!res.ok) {
        // Non-retryable client error. 401/403/451 → likely missing/foreign Origin
        // (the gateway API key is domain-restricted).
        const hint =
          res.status === 401 || res.status === 403 || res.status === 451
            ? ' (check the Origin header is sent for the domain-restricted gateway)'
            : '';
        throw new SanitizedError(`${host} returned HTTP ${res.status}${hint}`);
      }
      return await res.json();
    } catch (err) {
      // SanitizedError is already host-only; rethrow. Anything else (AbortError /
      // network error) may carry the URL in its message → retry, then sanitize.
      if (err instanceof SanitizedError) throw err;
      if (attempt < FETCH_RETRIES) continue;
      throw new SanitizedError(`request to ${host} failed (network/timeout)`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new SanitizedError(`request to ${host} failed (HTTP ${lastStatus})`);
}

function readConfig(env) {
  const url = resolveQueryUrl(env);
  if (!url) {
    throw new SanitizedError(
      'no subgraph URL found — set SUBGRAPH_QUERY_URL (or SUBGRAPH_URL / POLYGON_SUBGRAPH_URL / NEXT_PUBLIC_POLYGON_SUBGRAPH_URL)',
    );
  }
  const rpcUrl = env.SUBGRAPH_RPC_URL == null ? '' : String(env.SUBGRAPH_RPC_URL).trim();
  return {
    url,
    origin: resolveOrigin(url, env),
    rpcUrl: rpcUrl || null,
    maxLag: parsePositiveInt(env.SUBGRAPH_MAX_BLOCK_LAG, 'SUBGRAPH_MAX_BLOCK_LAG', 120),
    maxFutureBlocks: parsePositiveInt(
      env.SUBGRAPH_MAX_FUTURE_BLOCKS,
      'SUBGRAPH_MAX_FUTURE_BLOCKS',
      10,
    ),
    maxAgeSec: parsePositiveInt(env.SUBGRAPH_MAX_BLOCK_AGE_SEC, 'SUBGRAPH_MAX_BLOCK_AGE_SEC', 900),
    timeoutMs: parsePositiveInt(
      env.SUBGRAPH_HEALTH_TIMEOUT_MS,
      'SUBGRAPH_HEALTH_TIMEOUT_MS',
      300_000,
    ),
    failOnIndexingErrors: parseBooleanFlag(
      env.SUBGRAPH_FAIL_ON_INDEXING_ERRORS,
      'SUBGRAPH_FAIL_ON_INDEXING_ERRORS',
      true,
    ),
  };
}

async function checkOnce(cfg, { fetchImpl, now }) {
  const meta = await fetchMeta(fetchImpl, cfg.url, cfg.origin);
  let headBlock = null;
  if (cfg.rpcUrl) {
    // RPC configured → its read is authoritative; a failure must NOT silently
    // downgrade to timestamp freshness (that would mask an RPC outage). Let it throw.
    const json = await postJson(fetchImpl, cfg.rpcUrl, buildBlockNumberRpcBody());
    headBlock = parseBlockNumberResponse(json);
  }
  const nowSec = Math.floor(now() / 1000);
  return evaluateHealth({
    indexedBlock: meta.indexedBlock,
    blockTimestamp: meta.blockTimestamp,
    headBlock,
    nowSec,
    maxLag: cfg.maxLag,
    maxAgeSec: cfg.maxAgeSec,
    maxFutureBlocks: cfg.maxFutureBlocks,
    hasIndexingErrors: meta.hasIndexingErrors,
    failOnIndexingErrors: cfg.failOnIndexingErrors,
  });
}

async function fetchMeta(fetchImpl, url, origin) {
  const json = await postJson(fetchImpl, url, { query: META_QUERY }, { origin });
  return parseMetaResponse(json);
}

/**
 * Injectable core. Tests pass fetchImpl / log / now / sleep. Returns
 * { code, healthy, reasons } and never throws a secret-bearing error.
 */
export async function runHealthCheck({
  network,
  wait = false,
  fetchImpl = globalThis.fetch,
  env = process.env,
  log = console,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  let cfg;
  try {
    cfg = readConfig(env);
  } catch (err) {
    log.error(`::error::subgraph health (${network ?? '?'}): ${err.message}`);
    return { code: 1, healthy: false, reasons: [err.message] };
  }

  const host = safeHost(cfg.url);
  const deadline = now() + cfg.timeoutMs;

  for (;;) {
    let result;
    try {
      result = await checkOnce(cfg, { fetchImpl, now });
    } catch (err) {
      // SanitizedError (host-only) or a parse error (body-derived). redactUrls is a
      // defense-in-depth boundary guard so no URL/key reaches the log regardless of
      // the error source.
      const msg = redactUrls(err && err.message ? err.message : 'unknown error');
      if (wait && now() < deadline) {
        log.warn(`::warning::subgraph health (${host}): ${msg} — retrying`);
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
      log.error(`::error::subgraph health (${host}): ${msg}`);
      return { code: 1, healthy: false, reasons: [msg] };
    }

    if (result.healthy) {
      const s = result.summary;
      const lagPart =
        s.headBlock != null ? ` head=${s.headBlock} lag=${s.headBlock - s.indexedBlock}` : '';
      log.log(
        `✓ subgraph healthy (${host}): indexed=${s.indexedBlock}${lagPart} hasIndexingErrors=${s.hasIndexingErrors}`,
      );
      return { code: 0, healthy: true, reasons: [] };
    }

    if (wait && now() < deadline) {
      log.warn(
        `::warning::subgraph not yet healthy (${host}): ${result.reasons.join('; ')} — retrying`,
      );
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    for (const r of result.reasons) log.error(`::error::subgraph unhealthy (${host}): ${r}`);
    return { code: 1, healthy: false, reasons: result.reasons };
  }
}

// ─── Thin entry (runs only when executed directly) ───────────────────────────
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const network = args.find((a) => !a.startsWith('--'));
  const wait = args.includes('--wait');
  runHealthCheck({ network, wait })
    .then(({ code }) => process.exit(code))
    .catch((e) => {
      // runHealthCheck never rejects with a secret-bearing error (postJson wraps
      // everything in a host-only SanitizedError). Defensive: print message only.
      console.error(
        `::error::subgraph health crashed: ${redactUrls(e && e.message ? e.message : 'unknown')}`,
      );
      process.exit(1);
    });
}
