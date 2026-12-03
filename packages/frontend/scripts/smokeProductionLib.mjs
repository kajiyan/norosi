// Pure helpers for smoke-production.mjs (Issue #227). No network — unit-tested via
// node:test in scripts/__tests__/smoke-production.test.mjs. Orchestration (the
// runnable script with injected fetch/sleep) lives in smoke-production.mjs. Mirrors
// the subgraph health-gate split (healthCheckLib.mjs).
//
// SECURITY: the `norosi_auth` cookie value is a JWT (a bearer token) and the wallet
// key is a secret. Neither is ever returned in `results` or logged — callers keep
// only `cookiePresent`. fetch/error messages run through redactUrls().
import { SiweMessage } from 'siwe';

/** Must match `createSiweMessage` (src/lib/auth/siweMessage.ts) byte-for-byte. */
export const SIWE_STATEMENT = 'Sign in with Ethereum to Norosi NFT Platform';
/** = signerPrivateKeySchema (envFieldSchemas.ts); inlined because a plain `.mjs` can't import the `.ts`. */
export const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;
/** 65-byte ECDSA signature = 0x + 130 hex. */
export const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;
/** SIWE ABNF nonce grammar: nonce = 8*(ALPHA / DIGIT). A server nonce that violates this
 * makes SiweMessage(...) throw for the real client too → every login breaks. */
export const SIWE_NONCE_RE = /^[a-zA-Z0-9]{8,}$/;
/** Sample mint inputs (Tokyo Station); text must be <= 54 chars. */
export const SAMPLE = { latitude: 35.681236, longitude: 139.767125, text: 'norosi prod smoke' };

const FETCH_TIMEOUT_MS = 10_000;
const RETRY_AFTER_CAP_MS = 5_000;
const DEADLINE_MIN_MARGIN_SECONDS = 30; // a returned signature deadline must be > now + this

export function maskAddr(a) {
  return typeof a === 'string' && a.length >= 10 ? `${a.slice(0, 6)}…${a.slice(-4)}` : '(none)';
}

/** Strip URL tokens so an error message can't carry a key-bearing RPC/gateway/Redis URL
 * into logs. NOTE: covers http(s)/redis(s) URLs only — a backstop, NOT a guarantee for
 * arbitrary secrets. Callers must not feed it a raw key/token and trust redaction (the
 * smoke never does: the wallet key is swallowed at the entry, the JWT cookie is never
 * logged, and server `message` fields are fixed strings). */
export function redactUrls(message) {
  return String(message ?? '').replace(/(https?|rediss?):\/\/\S+/gi, '[redacted-url]');
}

/**
 * Build the EIP-4361 message string, mirroring `createSiweMessage`. `address` MUST be
 * EIP-55 checksummed (use `privateKeyToAccount().address`) or `prepareMessage()` throws.
 * The server's `verify({ signature, domain })` only checks domain + expirationTime.
 */
export function buildSiweMessage({ address, domain, uri, chainId, nonce, now }) {
  return new SiweMessage({
    domain,
    address,
    statement: SIWE_STATEMENT,
    uri,
    version: '1',
    chainId,
    nonce,
    issuedAt: new Date(now).toISOString(),
    expirationTime: new Date(now + 10 * 60 * 1000).toISOString(),
  }).prepareMessage();
}

/** Absorb getSetCookie-vs-get(set-cookie): Node >=18.18 has getSetCookie; test mocks may
 * only have get. Always returns an array. The get('set-cookie') fallback yields a single
 * comma-joined string, so it is correct only for one cookie — fine here: real fetch
 * exposes getSetCookie, and /api/auth/verify sets exactly one cookie (norosi_auth). */
export function getSetCookieList(headers) {
  if (headers && typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const single = headers && typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  return single ? [single] : [];
}

/** Extract the `norosi_auth` value from a Set-Cookie list, or null. (Value is a JWT — never log it.) */
export function parseAuthCookie(setCookieList) {
  for (const c of setCookieList ?? []) {
    const first = String(c).split(';')[0];
    const eq = first.indexOf('=');
    if (eq < 0) continue;
    if (first.slice(0, eq).trim() === 'norosi_auth') return first.slice(eq + 1).trim();
  }
  return null;
}

/** /api/auth/verify status+body → enum. `AUTHENTICATION_FAILED`=bad SIWE (hard);
 * `NONCE_INVALID`+'store unavailable'=Upstash blip (soft); other NONCE_INVALID=unexpected (hard). */
export function classifyVerify(status, body) {
  if (status === 200) return 'ok';
  if (status === 401) {
    const err = body?.error;
    if (err === 'AUTHENTICATION_FAILED') return 'auth-fail';
    if (err === 'NONCE_INVALID' && /store unavailable/i.test(String(body?.message ?? ''))) {
      return 'nonce-store';
    }
    return 'nonce-other';
  }
  if (status === 429 || status === 503) return 'transient';
  return 'fail';
}

/** /api/signature status → enum. 403 = warm-key mismatch (the core signal). */
export function classifySignature(status) {
  if (status === 200) return 'pass';
  if (status === 403) return 'warmkey-fail';
  if (status === 401) return 'auth-fail';
  if (status === 429 || status === 503) return 'transient';
  return 'fail';
}

/** /api/og status → enum. No unclassified bucket. 404 is NOT a skip here: the runner only
 * fetches /api/og once it has a real token (from TOKEN_ID or subgraph discovery; the "no
 * token" case is a separate SKIP before the fetch), so a 404 = the OG route cannot render an
 * existing token (wrong contract/chain, burned, or an OG↔subgraph inconsistency) → hard. */
export function classifyOg(status, contentType, pngOk) {
  if (status === 200)
    return /image\/png/i.test(String(contentType ?? '')) && pngOk ? 'pass' : 'hard';
  if (status === 429 || status === 503) return 'transient';
  return 'hard'; // 404 (selected token can't render), 400, 500, anything unexpected
}

export function isWellFormedSignature(sig) {
  return typeof sig === 'string' && SIGNATURE_RE.test(sig);
}

// Mirror the primitives in signatureResponseSchema (apiSchemas.ts): a `.mjs` can't import
// the `.ts`, so keep these in sync. H3 = 15 hex chars; bigint strings are DECIMAL (not hex,
// so '0x1' is rejected exactly as parseSignatureResponse rejects it). The source sets mirror
// the schema's z.enum(...) literals — an out-of-enum value (e.g. colorIndexSource 'fallback')
// is rejected by the client before minting, so the smoke must reject it too. KEEP IN SYNC if
// the schema's enum members change (a stale set here is a loud false-red, not a silent miss).
const H3_INDEX_RE = /^[a-fA-F0-9]{15}$/;
// Scaled lat/lon/elevation are int256 on-chain (S/W hemisphere + below-sea-level → negative),
// so they keep the SIGNED form. nonce + deadline are uint256 — a '-1' passes the client zod
// (which shares the signed regex) but useMintingLogic checks it against the contract's
// unsigned nonces(address) → mint fails, so the smoke validates them UNSIGNED.
const DECIMAL_BIGINT_RE = /^-?\d+$/;
const UNSIGNED_BIGINT_RE = /^\d+$/;
const COLOR_INDEX_SOURCES = new Set(['api', 'cache', 'seasonal_default', 'experiment_static']);
const ELEVATION_SOURCES = new Set(['gsi', 'open-meteo', 'cache', 'default']);
const isNonEmptyString = (s) => typeof s === 'string' && s.length > 0;

/** A 200 from /api/signature is only a real PASS if the body would survive the client's
 * `signatureResponseSchema` (apiSchemas.ts) → `parseSignatureResponse` AND mint on-chain. A
 * 200 that drops/malforms a mint-required field, or carries an already-(near-)expired
 * deadline, leaves prod "green" while users cannot mint, so it is a HARD_FAIL. We mirror
 * every schema field: signature (hex), the four H3 cells (15-hex), computedColorIndex
 * (on-chain colorIndex, int 0-13), computedElevation (number — note zod 4 `z.number()`
 * rejects Infinity/NaN, so Number.isFinite is an exact mirror, NOT stricter), the scaled
 * coords / nonce / deadline (decimal bigint strings), the color/elevation source enums, and
 * the timestamp/requestId presence — PLUS a temporal check that the #57 `deadline` is far
 * enough in the future (the contract reverts `ExpiredSignature(deadline)` once
 * block.timestamp > deadline, so a stale deadline reverts EVERY mint). `nowSeconds` is
 * injected so the check is deterministic in tests. */
export function isCompleteSignatureResponse(body, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!body || typeof body !== 'object') return false;
  if (!isWellFormedSignature(body.signature)) return false;
  const h = body.h3Values;
  if (!h || typeof h !== 'object') return false;
  for (const k of ['h3r6', 'h3r8', 'h3r10', 'h3r12']) {
    if (typeof h[k] !== 'string' || !H3_INDEX_RE.test(h[k])) return false;
  }
  // computedColorIndex → on-chain colorIndex (useMintingLogic); int 0-13.
  if (
    !Number.isInteger(body.computedColorIndex) ||
    body.computedColorIndex < 0 ||
    body.computedColorIndex > 13
  )
    return false;
  if (typeof body.computedElevation !== 'number' || !Number.isFinite(body.computedElevation))
    return false;
  // Source enums (z.enum in the schema): an out-of-enum value fails parseSignatureResponse.
  if (
    !COLOR_INDEX_SOURCES.has(body.colorIndexSource) ||
    !ELEVATION_SOURCES.has(body.elevationSource)
  )
    return false;
  for (const k of ['scaledLatitude', 'scaledLongitude', 'scaledElevation']) {
    if (typeof body[k] !== 'string' || !DECIMAL_BIGINT_RE.test(body[k])) return false; // int256 (signed)
  }
  for (const k of ['nonce', 'deadline']) {
    if (typeof body[k] !== 'string' || !UNSIGNED_BIGINT_RE.test(body[k])) return false; // uint256 (unsigned)
  }
  if (!isNonEmptyString(body.timestamp) || !isNonEmptyString(body.requestId)) return false;
  // Deadline must be comfortably in the future: a past/near-now deadline (clock-skewed host
  // or a misconfigured tiny TTL) means the contract reverts ExpiredSignature on every mint.
  // The healthy TTL is 300s, so a 30s floor catches the bug without false-redding on skew.
  if (BigInt(body.deadline) <= BigInt(nowSeconds) + BigInt(DEADLINE_MIN_MARGIN_SECONDS))
    return false;
  return true;
}

/** PNG IHDR width/height (ported from smoke-og.mjs), or null if not a PNG / too short.
 * The length guard is load-bearing: a truncated 200 body (PNG magic but no full IHDR)
 * must yield null → pngOk=false → classifyOg 'hard', NOT throw a RangeError that the OG
 * catch would swallow as SOFT_SKIP (hiding a genuine bad-PNG regression). */
export function parsePngDimensions(buf) {
  if (!buf || buf.length < 24) return null; // 8-byte sig + IHDR len/type + width@16 + height@20
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) return null;
  // The first chunk MUST be IHDR (bytes 12-15) — confirms width@16/height@20 are real IHDR
  // data, not coincidental bytes of some other first chunk.
  if (buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const PNG_IEND_TRAILER = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]); // 'IEND' + fixed CRC
/** True iff the buffer ends with the PNG IEND chunk trailer. A complete PNG always ends in
 * these 8 bytes; a truncated body (valid header but the stream was cut) does not — so a
 * header-only check would pass a corrupt PNG that social clients can't render. Cheap,
 * dependency-free structural completeness check (NOT a CRC/IDAT decode). */
export function hasPngIendTrailer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= PNG_IEND_TRAILER.length &&
    buf.subarray(buf.length - PNG_IEND_TRAILER.length).equals(PNG_IEND_TRAILER)
  );
}

/** Retry-After (seconds or HTTP-date) → capped ms, so a hostile/huge value can't hang the run. */
export function retryAfterMs(headerValue, cap = RETRY_AFTER_CAP_MS) {
  if (!headerValue) return Math.min(1000, cap);
  const secs = Number(headerValue);
  let ms;
  if (Number.isFinite(secs)) ms = secs * 1000;
  else {
    const t = Date.parse(headerValue);
    ms = Number.isFinite(t) ? t - Date.now() : 1000;
  }
  return Math.max(0, Math.min(ms, cap));
}

/** fetch with a 10s deadline that stays armed THROUGH body consumption (res.json() /
 * arrayBuffer()), not just until headers arrive. A stalled body therefore becomes a
 * bounded abort (→ the caller's catch → SOFT_SKIP) instead of hanging until the CI job
 * timeout. The timer is `.unref()`'d so it never keeps the process — or `node --test` —
 * alive after the request settles; aborting an already-settled fetch is a no-op. */
export async function fetchWithTimeout(fetchImpl, url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs).unref();
  return fetchImpl(url, { ...opts, signal: controller.signal });
}

/** any HARD_FAIL → FAIL; else a signature PASS proves the core → PASS; else SKIP. OG SKIP/SOFT
 * never downgrades a core PASS. */
export function aggregateVerdict(results) {
  if (results.some((r) => r.result === 'HARD_FAIL')) return 'FAIL';
  if (results.some((r) => r.step === 'signature' && r.result === 'PASS')) return 'PASS';
  return 'SKIP';
}

/** Map a verdict to a CI annotation. A SKIP means the core (warm-key) was NOT validated
 * — emit `::warning::` (exit stays 0) so a transient-skipped post-deploy smoke is visible
 * in the Actions UI and an operator doesn't read "green" as "production verified". FAIL →
 * `::error::` (the job also exits 1). PASS → no annotation. */
export function summarize(verdict, results = []) {
  if (verdict === 'FAIL') {
    return {
      level: 'error',
      message:
        'smoke:production FAILED — a HARD_FAIL above (warm-key 403 / auth / incomplete-signature / OG bug). Investigate before trusting this deploy.',
    };
  }
  if (verdict === 'SKIP') {
    const skipped = results
      .filter((r) => r.result === 'SOFT_SKIP' || r.result === 'SKIP')
      .map((r) => r.step)
      .join(', ');
    return {
      level: 'warning',
      message: `smoke:production SKIPPED — core not validated (${skipped || 'unconfigured'}); transient infra or missing config, re-run to confirm production.`,
    };
  }
  return { level: null, message: 'smoke:production PASSED' };
}
