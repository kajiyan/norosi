import 'server-only';
import { SiweMessage } from 'siwe';
import jwt from 'jsonwebtoken';
import {
  generateHmacNonce,
  verifyHmacNonce,
  verifyAndConsumeHmacNonce,
  type NonceValidationResult,
} from './hmacNonce';
import { jwtSecretSchema } from '@/lib/config/envFieldSchemas';

// Issue #177: share the JWT strength rule (min 32 / non-whitespace / non-placeholder)
// with EnvironmentValidator + the deploy preflight so auth and signature runtime agree.
function getJwtSecret(): string {
  const result = jwtSecretSchema.safeParse(process.env.JWT_SECRET);
  if (!result.success) {
    throw new Error(
      `JWT_SECRET environment variable must be configured: ${result.error.issues
        .map((i) => i.message)
        .join('; ')}`,
    );
  }
  return result.data;
}

/**
 * Single source of truth for the session lifetime (seconds) — used for the signed
 * JWT `exp` AND the auth cookie `maxAge`, so those two never drift apart.
 */
export const SESSION_TTL_SECONDS = 3600; // 1 hour

// A verified session must never be treated as longer-lived than what we issue, even
// if its signature checks out (old issuer / tampering / misconfig). exp − iat is
// exactly SESSION_TTL_SECONDS for our own tokens.
const MAX_SESSION_TTL_SECONDS = SESSION_TTL_SECONDS;

// Tolerance for minor clock drift between the issuing and verifying servers when
// bounding `iat` to "now". Our own tokens are signed and verified on the same clock,
// so iat ≈ now; this only admits small NTP skew.
const CLOCK_SKEW_SECONDS = 60;

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Discriminated union: `valid:true` GUARANTEES the issued token, address, and expiry. */
export type AuthenticationResult =
  | { valid: true; token: string; address: string; expiresAt: number }
  | { valid: false; error: string };

/** Closed reason for an invalid token — no raw jwt/error detail leaks to the client. */
export type TokenInvalidReason = 'expired' | 'invalid';

/**
 * Discriminated union: `valid:true` GUARANTEES a checksummed address and a finite
 * epoch-MILLIS expiry; `valid:false` carries a closed reason. Config / shared-store /
 * unknown internal faults are NOT represented here — verifyJWT THROWS on those so the
 * route returns 5xx instead of a misleading "unauthenticated" verdict.
 */
export type TokenVerificationResult =
  | { valid: true; address: string; expiresAt: number }
  | { valid: false; reason: TokenInvalidReason; error?: string };

/**
 * Runtime-validate the required claims of a signature-verified JWT payload.
 * jsonwebtoken only checks `exp` WHEN PRESENT and never validates custom claims, so a
 * signature-valid token could still lack `address`/`exp` or carry an over-long TTL (old
 * issuer, a generateJWT regression, a misconfigured issuer). Returns null for any
 * non-conforming payload → the caller treats it as an INVALID session (re-auth), which
 * is correct: a valid signature over bad claims is a bad session, not a server fault.
 */
function parseVerifiedClaims(
  decoded: unknown,
): { address: string; iat: number; exp: number } | null {
  if (typeof decoded !== 'object' || decoded === null) return null;
  const { address, iat, exp } = decoded as Record<string, unknown>;
  if (typeof address !== 'string' || !EVM_ADDRESS_RE.test(address)) return null;
  if (typeof iat !== 'number' || !Number.isSafeInteger(iat)) return null;
  if (typeof exp !== 'number' || !Number.isSafeInteger(exp)) return null;
  if (exp <= iat) return null;
  if (exp - iat > MAX_SESSION_TTL_SECONDS) return null;
  // Reject FUTURE-dated tokens (old / misconfigured issuer, bad clock): otherwise iat
  // could sit far ahead with exp = iat + TTL, so the exp − iat bound passes while the
  // ACTUAL remaining lifetime (exp − now) far exceeds the max session TTL. Bounding iat
  // to ~now (plus a small skew) keeps exp ≤ now + skew + TTL.
  const nowSec = Math.floor(Date.now() / 1000);
  if (iat > nowSec + CLOCK_SKEW_SECONDS) return null;
  return { address: address.toLowerCase(), iat, exp };
}

/**
 * A siwe@3 `verify()` rejection is a SiweResponse `{ success:false, data:SiweMessage,
 * error }` (never a plain Error). We treat ONLY that shape as an auth failure; anything
 * else is an unexpected fault to rethrow.
 */
function isSiweVerificationFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'success' in error &&
    (error as { success: unknown }).success === false
  );
}

const suppressLog: typeof console.error = () => undefined;

/**
 * Run `fn` — a synchronous call that returns a Promise — with `console.error` suppressed,
 * restoring it BEFORE the Promise is awaited.
 *
 * siwe@3's `verify()` logs the raw signature via `console.error(e)` SYNCHRONOUSLY inside
 * its `verifyMessage` catch: an invalid signature makes ethers throw an error whose message
 * embeds the (attacker-controlled) signature, which the library writes straight to the logs
 * before our own catch runs. The suppression window is exactly that synchronous call — it
 * contains NO `await` — so no concurrent request's logging is affected, and the async part
 * of verify() runs with `console.error` already restored.
 */
function callWithSuppressedConsoleError<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = suppressLog;
  try {
    return fn();
  } finally {
    console.error = original;
  }
}

export async function authenticateWallet(
  address: string,
  signature: string,
  message: string,
  expectedDomain: string,
): Promise<AuthenticationResult> {
  let verifiedAddress: string;
  try {
    const siweMessage = new SiweMessage(message);
    const fields = await callWithSuppressedConsoleError(() =>
      siweMessage.verify({ signature, domain: expectedDomain }),
    );
    verifiedAddress = fields.data.address.toLowerCase();
  } catch (error) {
    // siwe's verify() REJECTS a verification failure with a SiweResponse
    // { success:false, data:SiweMessage, error }. Treat ONLY that as a client auth
    // failure (→ 401). NEVER log the raw value — `data` is the SiweMessage, carrying the
    // wallet address, the unconsumed nonce, the user-controlled statement (up to 2KB),
    // the URI, etc. Log a CLOSED reason only. A genuinely UNEXPECTED error (not a SIWE
    // failure) is rethrown so the route surfaces a 5xx rather than a misleading 401.
    if (isSiweVerificationFailure(error)) {
      console.error('SIWE authentication failed', { reason: 'siwe_verify' });
      return { valid: false, error: 'Authentication failed' };
    }
    throw error;
  }

  if (verifiedAddress !== address.toLowerCase()) {
    return { valid: false, error: 'Address mismatch' };
  }

  // A JWT-issuance / config failure here is an INTERNAL fault — let it propagate so
  // the route returns 5xx, NOT a misleading 401 "authentication failed".
  const token = await generateJWT(verifiedAddress);
  const claims = parseVerifiedClaims(jwt.decode(token));
  if (!claims) {
    // We just signed this token; a malformed payload is an internal fault → 5xx.
    throw new Error('Issued JWT failed claim validation');
  }
  // Expiry derived from the signed `exp` (Unix SECONDS → epoch MILLIS), single source.
  return { valid: true, token, address: verifiedAddress, expiresAt: claims.exp * 1000 };
}

export async function generateJWT(address: string): Promise<string> {
  // No manual `iat`: let jsonwebtoken stamp iat and compute exp = iat + ttl from the
  // SAME timestamp, so exp − iat === SESSION_TTL_SECONDS exactly (no boundary skew).
  return jwt.sign({ address: address.toLowerCase() }, getJwtSecret(), {
    expiresIn: SESSION_TTL_SECONDS,
    algorithm: 'HS256',
  });
}

export async function verifyJWT(token: string): Promise<TokenVerificationResult> {
  // Resolve the secret OUTSIDE the try so a JWT_SECRET config error propagates (→ 5xx)
  // rather than being misclassified as an "invalid" token (→ HTTP 200 unauthenticated),
  // which would make the client drop a LIVE session on a server misconfiguration.
  const secret = getJwtSecret();

  let decoded: unknown;
  try {
    decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (error) {
    console.error('JWT verification failed:', error);
    if (error instanceof jwt.TokenExpiredError) {
      return { valid: false, reason: 'expired', error: 'Token verification failed' };
    }
    if (error instanceof jwt.JsonWebTokenError) {
      // Malformed / bad signature / not-before — a rejected session, not a fault.
      return { valid: false, reason: 'invalid', error: 'Token verification failed' };
    }
    // Unknown / non-jwt error — do NOT mask as "invalid"; surface it as a 5xx.
    throw error;
  }

  // Signature is valid, but jsonwebtoken does NOT validate the custom claims.
  const claims = parseVerifiedClaims(decoded);
  if (!claims) {
    return { valid: false, reason: 'invalid', error: 'Token claims invalid' };
  }
  return { valid: true, address: claims.address, expiresAt: claims.exp * 1000 };
}

export function generateNonce(): string {
  return generateHmacNonce();
}

/** Validate nonce structure and HMAC without consuming (use before signature verification) */
export function validateNonce(nonce: string): NonceValidationResult {
  return verifyHmacNonce(nonce);
}

/** Verify and consume nonce in one step (marks as used, prevents replay) */
export async function verifyNonce(nonce: string): Promise<NonceValidationResult> {
  return verifyAndConsumeHmacNonce(nonce);
}
