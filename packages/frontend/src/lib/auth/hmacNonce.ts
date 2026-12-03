import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { getNonceConsumeStore } from '@/lib/stores';
import { emitSharedStoreFailure } from '@/lib/observability/emfMetrics';
import { jwtSecretSchema } from '@/lib/config/envFieldSchemas';

const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes (within SIWE's 10-minute expiration)
const HMAC_ALGORITHM = 'sha256';
const NONCE_KEY_LABEL = 'norosi-nonce-signing-v1';

/**
 * Closed reason for a nonce that does not verify/consume:
 *  - `invalid`          — malformed / bad signature / future-dated (client error → 401)
 *  - `expired`          — outside the TTL (client error → 401; the verify route's code tells
 *                         the user to sign again in time)
 *  - `replayed`         — well-formed but already consumed (client error → 401)
 *  - `store_unavailable`— the shared consume store threw (infra fault → 503, fail-closed)
 */
export type NonceFailureReason = 'invalid' | 'expired' | 'replayed' | 'store_unavailable';

/**
 * Discriminated union: `valid:false` ALWAYS carries a `reason`, so a caller can never
 * accidentally omit it and have `store_unavailable` silently fall back to a 401.
 */
export type NonceValidationResult =
  | { valid: true }
  | { valid: false; reason: NonceFailureReason; error?: string };

function getBaseSecret(): string {
  // Issue #177: same shared JWT strength rule as walletAuth / EnvironmentValidator / preflight.
  const result = jwtSecretSchema.safeParse(process.env.JWT_SECRET);
  if (!result.success) {
    throw new Error(
      `JWT_SECRET environment variable must be configured for nonce generation: ${result.error.issues
        .map((i) => i.message)
        .join('; ')}`,
    );
  }
  return result.data;
}

/**
 * Derive a domain-separated key for nonce HMAC signing.
 * This avoids reusing JWT_SECRET directly for a different cryptographic purpose.
 */
function getNonceSecret(): string {
  return createHmac('sha256', getBaseSecret()).update(NONCE_KEY_LABEL).digest('hex');
}

/**
 * Generate an HMAC-signed stateless nonce.
 *
 * Format (before hex encoding): `${timestamp}.${random}.${hmac}`
 * - timestamp: Unix ms when nonce was generated
 * - random: 16 bytes of cryptographic entropy
 * - hmac: HMAC-SHA256(timestamp.random, JWT_SECRET)
 *
 * The entire string is hex-encoded to satisfy SIWE's alphanumeric nonce requirement.
 */
export function generateHmacNonce(): string {
  const timestamp = Date.now().toString();
  const random = randomBytes(16).toString('hex');
  const payload = `${timestamp}.${random}`;
  const hmac = createHmac(HMAC_ALGORITHM, getNonceSecret()).update(payload).digest('hex');
  return Buffer.from(`${payload}.${hmac}`).toString('hex');
}

/**
 * Verify an HMAC-signed nonce (without consuming it).
 *
 * Checks: (1) structure valid, (2) HMAC matches (timing-safe), (3) within TTL.
 */
export function verifyHmacNonce(nonce: string): NonceValidationResult {
  // Fast structural rejects (401) — no secret needed.
  if (!nonce || nonce.length > 500) {
    return { valid: false, reason: 'invalid', error: 'Invalid nonce format' };
  }

  // CANONICAL-hex guard: the input must be EXACTLY the hex encoding of its own decoded
  // bytes. Node's Buffer.from(_, 'hex') is lenient — it accepts uppercase and truncates a
  // non-hex suffix / trailing half-nibble — so without this, N, N+'g', N.toUpperCase(), …
  // all decode to the same payload and pass the HMAC check, while consume() keys on the
  // RAW string, letting one issued nonce be consumed via multiple aliases (defeating the
  // one-issued/one-consume invariant and the nonce-endpoint rate limit).
  const decoded = Buffer.from(nonce, 'hex');
  if (decoded.toString('hex') !== nonce) {
    return { valid: false, reason: 'invalid', error: 'Invalid nonce format' };
  }

  const parts = decoded.toString().split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'invalid', error: 'Invalid nonce format' };
  }
  const [timestamp, random, providedHmac] = parts;

  // Strict shape of the decoded payload: <unix-ms>.<16-byte hex>.<sha256 hex>.
  if (
    !/^\d+$/.test(timestamp) ||
    !/^[0-9a-f]{32}$/.test(random) ||
    !/^[0-9a-f]{64}$/.test(providedHmac)
  ) {
    return { valid: false, reason: 'invalid', error: 'Invalid nonce format' };
  }

  // Secret resolution is OUTSIDE any catch: a JWT_SECRET config error must propagate
  // (→ 5xx), NOT be masked as an "invalid nonce" (→ 401) — same contract as verifyJWT.
  const nonceSecret = getNonceSecret();
  const payload = `${timestamp}.${random}`;
  const expectedHmac = createHmac(HMAC_ALGORITHM, nonceSecret).update(payload).digest('hex');

  // Timing-safe comparison to prevent timing attacks (length guarded first).
  const providedBuf = Buffer.from(providedHmac, 'utf8');
  const expectedBuf = Buffer.from(expectedHmac, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: 'invalid', error: 'Invalid nonce signature' };
  }

  // Check TTL
  const nonceTime = parseInt(timestamp, 10);
  if (isNaN(nonceTime)) {
    return { valid: false, reason: 'invalid', error: 'Invalid nonce timestamp' };
  }
  const age = Date.now() - nonceTime;
  if (age < 0 || age > NONCE_TTL_MS) {
    // A future timestamp (server clock skew) is not an expiry, so it is 'invalid'. The
    // message stays 'Nonce expired' for both: the English sign-in toast shows it.
    return { valid: false, reason: age < 0 ? 'invalid' : 'expired', error: 'Nonce expired' };
  }

  return { valid: true };
}

/**
 * Verify and consume an HMAC-signed nonce (single-use enforcement).
 *
 * After successful verification, the nonce is marked as consumed and
 * cannot be reused, preventing replay attacks within the TTL window.
 *
 * Uses the shared store backend (Redis or in-memory) for distributed
 * nonce consumption across multiple server instances.
 *
 * Fail-closed on store outage: if the shared store throws (e.g. Upstash
 * DNS failure, network partition), returns { valid: false, reason:
 * 'store_unavailable' } so the caller can return a fail-closed 503 (still no
 * auth) instead of letting the exception propagate to an unhandled 500 — and
 * WITHOUT misclassifying an infra outage as a bad-nonce 401. Aligns with Issue #60.
 */
export async function verifyAndConsumeHmacNonce(nonce: string): Promise<NonceValidationResult> {
  const result = verifyHmacNonce(nonce);
  if (!result.valid) return result; // reason: 'invalid' | 'expired'

  let consumed: boolean;
  try {
    // Atomically consume nonce via shared store (prevents replay across instances).
    // `nonce` is CANONICAL here (verifyHmacNonce passed), so the store key is canonical.
    consumed = await getNonceConsumeStore().consume(nonce, NONCE_TTL_MS);
  } catch (error) {
    console.error('[NOROSI] Nonce store unavailable; authentication blocked');
    emitSharedStoreFailure('nonce-consume', error);
    // A shared-store outage is NOT a bad nonce — surface it as a distinct reason so the
    // caller returns a 503 (fail-closed), not a 401 that makes the user re-sign in a loop.
    return { valid: false, reason: 'store_unavailable', error: 'Nonce store unavailable' };
  }

  if (!consumed) {
    return { valid: false, reason: 'replayed', error: 'Nonce already used' };
  }

  return { valid: true };
}

/** Clear consumed nonces (for testing only) */
export async function _clearConsumedNonces(): Promise<void> {
  await getNonceConsumeStore().clear();
}
