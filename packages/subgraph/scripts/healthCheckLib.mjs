// Pure helpers for the subgraph health gate (Issue #227). No I/O — unit-tested
// via node:test in scripts/__tests__/healthCheckLib.test.mjs. The I/O orchestration
// lives in health-check.mjs.
//
// SECURITY: the production gateway query URL embeds the API key in its path
// (https://gateway.thegraph.com/api/<KEY>/subgraphs/id/<ID>). safeHost() returns
// only the host so the full URL/key is never logged. Keep that invariant.

export const META_QUERY =
  '{ _meta { block { number hash timestamp } deployment hasIndexingErrors } }';

export const GATEWAY_HOST = 'gateway.thegraph.com';
export const DEFAULT_GATEWAY_ORIGIN = 'https://norosi.xyz';

export function buildBlockNumberRpcBody() {
  return { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] };
}

/**
 * Host of a URL, for logging only. NEVER returns the path — the prod gateway URL
 * carries the API key in its path. Malformed input → 'unknown-host'.
 */
export function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown-host';
  }
}

/**
 * Strip any http(s) URL token from a string so a body-derived error message can
 * never carry a key-bearing URL into logs. The API key only ever appears inside a
 * URL (gateway path / Alchemy path), so redacting URL tokens neutralizes it while
 * preserving the rest of the diagnostic text.
 */
export function redactUrls(message) {
  return String(message ?? '').replace(/https?:\/\/\S+/gi, '[redacted-url]');
}

/**
 * Parse the GraphQL `_meta` response. Throws on transport-level GraphQL errors or
 * a missing `_meta`/block so the caller treats it as unhealthy. The thrown message
 * is derived from the response body with any URL token redacted (never the key).
 */
export function parseMetaResponse(json) {
  if (json && Array.isArray(json.errors) && json.errors.length > 0) {
    const first = json.errors[0];
    const msg =
      first && typeof first.message === 'string'
        ? redactUrls(first.message)
        : 'unknown GraphQL error';
    throw new Error(`subgraph returned GraphQL errors: ${msg}`);
  }
  const meta = json && json.data && json.data._meta;
  if (!meta || !meta.block) {
    throw new Error('subgraph response missing _meta.block');
  }
  const indexedBlock = Number(meta.block.number);
  if (!Number.isFinite(indexedBlock)) {
    throw new Error('subgraph _meta.block.number is not a number');
  }
  const blockTimestamp = Number(meta.block.timestamp);
  return {
    indexedBlock,
    blockTimestamp: Number.isFinite(blockTimestamp) ? blockTimestamp : null,
    deployment: typeof meta.deployment === 'string' ? meta.deployment : null,
    hasIndexingErrors: meta.hasIndexingErrors === true,
  };
}

/**
 * Parse an eth_blockNumber JSON-RPC response (hex result) → number. Throws on RPC
 * error or malformed hex.
 */
export function parseBlockNumberResponse(json) {
  if (json && json.error) {
    const msg =
      json.error && typeof json.error.message === 'string'
        ? redactUrls(json.error.message)
        : 'unknown RPC error';
    throw new Error(`RPC eth_blockNumber error: ${msg}`);
  }
  const result = json && json.result;
  if (typeof result !== 'string' || !/^0x[0-9a-fA-F]+$/.test(result)) {
    throw new Error('RPC eth_blockNumber returned a non-hex result');
  }
  const n = Number.parseInt(result, 16);
  if (!Number.isFinite(n)) {
    throw new Error('RPC eth_blockNumber result is not a finite number');
  }
  return n;
}

/**
 * Parse a positive-integer env value. Empty/undefined → fallback. Invalid
 * (non-integer / NaN / ≤0) throws an Error naming only the var (never the value),
 * so a typo'd threshold fails loudly without leaking anything.
 */
export function parsePositiveInt(value, name, fallback) {
  if (value == null) return fallback;
  const trimmed = String(value).trim();
  if (trimmed === '') return fallback;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer`);
  }
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return n;
}

/**
 * Parse a boolean-flag env value. Empty/undefined → fallback. Accepts only
 * 'true'/'false' (trimmed, case-insensitive); anything else throws (NAME only).
 */
export function parseBooleanFlag(value, name, fallback) {
  if (value == null) return fallback;
  const trimmed = String(value).trim().toLowerCase();
  if (trimmed === '') return fallback;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  throw new Error(`${name} must be "true" or "false"`);
}

/**
 * Resolve the subgraph query URL from a prioritized list of env names. Each
 * candidate is trimmed; whitespace-only is treated as unset so it never shadows a
 * valid fallback. Returns null if none resolve.
 */
export function resolveQueryUrl(env) {
  const candidates = [
    env.SUBGRAPH_QUERY_URL,
    env.SUBGRAPH_URL,
    env.POLYGON_SUBGRAPH_URL,
    env.NEXT_PUBLIC_POLYGON_SUBGRAPH_URL,
  ];
  for (const c of candidates) {
    if (c == null) continue;
    const trimmed = String(c).trim();
    if (trimmed !== '') return trimmed;
  }
  return null;
}

/**
 * Resolve the Origin header value. An explicit SUBGRAPH_ORIGIN (trimmed) wins.
 * Otherwise send the default norosi.xyz Origin ONLY for the domain-restricted
 * gateway host; for Studio/other hosts return null (don't send Origin).
 */
export function resolveOrigin(url, env) {
  const explicit = env.SUBGRAPH_ORIGIN == null ? '' : String(env.SUBGRAPH_ORIGIN).trim();
  if (explicit !== '') return explicit;
  return safeHost(url) === GATEWAY_HOST ? DEFAULT_GATEWAY_ORIGIN : null;
}

/**
 * Evaluate subgraph health from parsed signals. Pure — caller supplies nowSec.
 * Returns { healthy, reasons[], summary }.
 *
 * Freshness: when headBlock is provided (RPC read succeeded) lag is authoritative
 * and an indexed block far AHEAD of head is flagged (RPC/subgraph network mismatch).
 * headBlock === null is only reached when no RPC URL was configured, in which case
 * block timestamp age is the fallback signal.
 */
export function evaluateHealth({
  indexedBlock,
  blockTimestamp,
  headBlock,
  nowSec,
  maxLag,
  maxAgeSec,
  maxFutureBlocks,
  hasIndexingErrors,
  failOnIndexingErrors,
}) {
  const reasons = [];

  if (!Number.isFinite(indexedBlock) || indexedBlock <= 0) {
    reasons.push(`indexed block is not a positive number (got ${indexedBlock})`);
  }
  if (hasIndexingErrors && failOnIndexingErrors) {
    reasons.push('subgraph reports hasIndexingErrors=true');
  }

  if (headBlock != null) {
    if (indexedBlock > headBlock + maxFutureBlocks) {
      reasons.push(
        `indexed block ${indexedBlock} is ahead of chain head ${headBlock} by more than ${maxFutureBlocks} (RPC/subgraph network mismatch?)`,
      );
    } else {
      const lag = headBlock - indexedBlock;
      if (lag > maxLag) {
        reasons.push(`indexed block lags chain head by ${lag} > ${maxLag}`);
      }
    }
  } else if (blockTimestamp == null) {
    reasons.push('no RPC head and no block timestamp to assess freshness');
  } else {
    const age = nowSec - blockTimestamp;
    if (age > maxAgeSec) {
      reasons.push(`latest indexed block is ${age}s old > ${maxAgeSec}s`);
    }
  }

  return {
    healthy: reasons.length === 0,
    reasons,
    summary: { indexedBlock, headBlock, blockTimestamp, hasIndexingErrors },
  };
}
