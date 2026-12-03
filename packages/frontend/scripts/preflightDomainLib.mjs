// Pure helpers for preflight-domain.mjs (Issue #227). No network — unit-tested via
// node:test in scripts/__tests__/preflight-domain.test.mjs. The I/O orchestration (DoH
// CAA lookup, Cloudflare token/zone, Reown projectId) lives in preflight-domain.mjs.
// Mirrors the smoke / subgraph-health split (smokeProductionLib.mjs / healthCheckLib.mjs).
//
// SECURITY: the Cloudflare API token is a bearer secret; it is never logged or placed in a
// result/detail. Error text runs through redactUrls(); the (public-but-noisy) WalletConnect
// projectId is masked via maskProjectId().

/** ACM accepts a CAA `issue`/`issuewild` value naming any one of these Amazon CA domains.
 *  A domain with NO CAA record is allowed by default; a CAA set that omits all of these blocks
 *  ACM issuance → the cert hangs in PENDING_VALIDATION. (AWS ACM "CAA records" docs.) */
export const AMAZON_CAS = ['amazon.com', 'amazonaws.com', 'amazontrust.com', 'awstrust.com'];
/** Property tags any RFC-8659-compliant CA recognizes. A *critical* record (flags & 128)
 *  carrying any OTHER tag means the CA — including Amazon's — MUST NOT issue (RFC 8659 §4.1),
 *  so it is an ACM-hang trigger regardless of the `issue` set. */
export const RECOGNIZED_CAA_TAGS = ['issue', 'issuewild', 'iodef'];
export const ISSUER_CRITICAL_FLAG = 128;
/** Real Reown/WalletConnect project IDs are exactly 32 lowercase hex chars. Pinned (not a
 *  loose window) so a 31/33-char paste typo and the `dummy-project-id` fallback both fail. */
export const PROJECT_ID_RE = /^[0-9a-f]{32}$/i;
export const DEFAULT_REGISTRABLE_DOMAIN = 'norosi.xyz';

/** Strip any http(s) URL token from a string so a body-/error-derived message can never carry
 *  a key-bearing URL into logs. A backstop, NOT a guarantee — callers never feed it the raw
 *  Cloudflare token (the token only ever travels in an Authorization header, never in a message). */
export function redactUrls(message) {
  return String(message ?? '').replace(/https?:\/\/\S+/gi, '[redacted-url]');
}

/** Host of a URL, for logging only; malformed input → 'unknown-host'. */
export function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown-host';
  }
}

/** Mask a projectId for logs (first 6 + last 4). The id is public, but keep logs tidy + uniform. */
export function maskProjectId(id) {
  return typeof id === 'string' && id.length >= 10 ? `${id.slice(0, 6)}…${id.slice(-4)}` : '(none)';
}

/** First arg whose trimmed form is non-empty, returned RAW (padding preserved so callers can
 *  detect a paste-with-newline/space); '' if none. Used to pick the env value the DEPLOY uses
 *  and then assert it isn't whitespace-padded (the deploy forwards the secret untrimmed). */
export function firstPresent(...vals) {
  for (const v of vals) if (v != null && String(v).trim() !== '') return String(v);
  return '';
}

/**
 * Ordered CAA-climb names for `fqdn`. RFC 8659 §3: the search for a CAA RRset climbs the DNS
 * name tree from the queried label "up to, but not including, the DNS root" — honoring the FIRST
 * RRset found. So we climb every parent down to the bare TLD (e.g. `norosi.xyz` → `xyz`), NOT
 * stopping at the registrable domain: an ancestor CAA (even at the TLD) binds a subdomain with
 * no CAA of its own, and missing it would be a false PASS. `[fqdn, parent, …, tld]`.
 */
export function parentDomains(fqdn) {
  const f = String(fqdn ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (!f) return [];
  const labels = f.split('.').filter((l) => l !== '');
  const names = [];
  for (let i = 0; i < labels.length; i++) names.push(labels.slice(i).join('.'));
  return names;
}

/**
 * Parse a DoH CAA presentation-form record: `<flags> <tag> "<value>"`
 * (e.g. `0 issue "amazonaws.com"`, `128 issue "ca.example.net"`,
 * `0 issuewild "pki.goog; cansignhttpexchanges=yes"`). Returns `{ flags, tag, value }` with
 * `tag` lower-cased and `value` = the token before any `;parameters`, lower-cased; or `null`
 * if the string isn't presentation form (e.g. a resolver returned raw wire/hex). Never throws.
 */
export function parseCaaRecord(dataString) {
  // RFC 8659 §4.1 tag grammar = (ALPHA / DIGIT) *( *("-") (ALPHA / DIGIT) ) — hyphens are legal.
  // The tag charset MUST include `-` so an unknown *critical* hyphenated tag is captured (and then
  // blocked by evaluateCaa) rather than silently dropped into a false PASS.
  const m = String(dataString ?? '')
    .trim()
    .match(/^(\d{1,3})\s+([A-Za-z0-9][A-Za-z0-9-]*)\s+"([^"]*)"$/);
  if (!m) return null;
  const flags = Number(m[1]);
  if (!Number.isInteger(flags) || flags < 0 || flags > 255) return null;
  return { flags, tag: m[2].toLowerCase(), value: m[3].split(';')[0].trim().toLowerCase() };
}

/**
 * Evaluate the readable CAA RRset against ACM's requirements. Returns `{ ok, reason }`.
 * ORDER matters:
 *   1. RFC 8659 §4.1 issuer-critical guard: any critical (flags & 128) record with an
 *      unrecognized tag → blocked (the Amazon CA MUST NOT issue), even if a valid Amazon
 *      `issue` record is also present — so this is checked FIRST.
 *   2. no `issue` records → no restriction → ok.
 *   3. some `issue` authorizes an Amazon CA → ok.
 *   4. `issue` records present, none Amazon (incl. forbid-all `issue ";"` → value '') → blocked.
 * The apex cert is non-wildcard, so `issue` is decisive; `issuewild` is informational here.
 * The caller guarantees `records` is the readable RRset — an all-unparseable RRset is a
 * SOFT_SKIP upstream, so an empty list here genuinely means "no CAA", never "unreadable".
 */
export function evaluateCaa(records) {
  const recs = (Array.isArray(records) ? records : []).filter(Boolean);
  const critical = recs.find(
    (r) => (r.flags & ISSUER_CRITICAL_FLAG) !== 0 && !RECOGNIZED_CAA_TAGS.includes(r.tag),
  );
  if (critical) {
    return {
      ok: false,
      reason: `critical CAA record with tag "${critical.tag}" the Amazon CA will not recognize (RFC 8659 §4.1) — ACM cannot issue`,
    };
  }
  const issue = recs.filter((r) => r.tag === 'issue');
  if (issue.length === 0)
    return { ok: true, reason: 'no CAA issue restriction (Amazon CA may issue)' };
  if (issue.some((r) => AMAZON_CAS.includes(r.value))) {
    return { ok: true, reason: 'CAA authorizes an Amazon CA' };
  }
  const cas = issue.map((r) => r.value || '(forbid-all)').join(', ');
  return {
    ok: false,
    reason: `CAA issue records [${cas}] do not authorize an Amazon CA — add  CAA 0 issue "amazonaws.com"`,
  };
}

/**
 * Validate a WalletConnect/Reown projectId. Real ids are exactly 32 hex — this catches empty,
 * the `dummy-project-id` wagmi fallback (wagmi.ts:81), and 31/33-char paste typos. A future
 * Reown format change is the ONLY reason to bypass, via the caller's
 * DOMAIN_PREFLIGHT_SKIP_PROJECTID_FORMAT escape hatch — never by loosening this regex.
 */
export function validateProjectId(id) {
  const v = String(id ?? '').trim();
  if (v === '') {
    return {
      ok: false,
      reason:
        'WalletConnect projectId is empty — wagmi falls back to dummy-project-id, shipping a dead connector',
    };
  }
  if (v === 'dummy-project-id') {
    return {
      ok: false,
      reason: 'WalletConnect projectId is the literal dummy-project-id placeholder',
    };
  }
  if (!PROJECT_ID_RE.test(v)) {
    return {
      ok: false,
      reason: 'WalletConnect projectId is not 32 hex characters (likely a paste typo)',
    };
  }
  return { ok: true, reason: 'projectId well-formed' };
}

/** Any HARD_FAIL → FAIL; otherwise PASS (WARN / SOFT_SKIP / INFO never block the deploy). */
export function aggregateVerdict(results) {
  return (Array.isArray(results) ? results : []).some((r) => r.result === 'HARD_FAIL')
    ? 'FAIL'
    : 'PASS';
}

/**
 * Map a verdict to a CI annotation. FAIL → `::error::` (the job exits 1). A PASS that carries
 * any WARN / SOFT_SKIP → `::warning::` (exit 0, but visible so "green" isn't misread as
 * "everything verified" — e.g. a transient DoH skip or an advisory Reown warning). A clean
 * PASS → no annotation.
 */
export function summarize(verdict, results = []) {
  if (verdict === 'FAIL') {
    return {
      level: 'error',
      message:
        'preflight:domain FAILED — a HARD_FAIL above (CAA blocks Amazon / Cloudflare token-or-zone / Reown projectId). Fix before deploying or ACM hangs in PENDING_VALIDATION.',
    };
  }
  const advisories = [
    ...new Set(
      (Array.isArray(results) ? results : [])
        .filter((r) => r.result === 'WARN' || r.result === 'SOFT_SKIP')
        .map((r) => r.check),
    ),
  ];
  if (advisories.length) {
    return {
      level: 'warning',
      message: `preflight:domain PASSED with advisories (${advisories.join(', ')}) — not blocking; review before/after deploy.`,
    };
  }
  return { level: null, message: 'preflight:domain PASSED' };
}
