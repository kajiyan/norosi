import 'server-only';
import { createHash, timingSafeEqual } from 'crypto';

/**
 * Issue #323 Phase 1 — access gate for the staging-only `/api/admin/signals-reset`
 * route. SERVER ONLY.
 *
 * Two independent, fail-closed conditions must both hold:
 *
 *  1. STAGE is authoritative. When set, ONLY `'dev'` passes — `'production'` and any
 *     other value → false, and NODE_ENV is never consulted (STAGE is server-only; the
 *     client cannot forge it). When `STAGE` is unset we're running locally
 *     (`NODE_ENV === 'development'`) — but condition 2 below is STILL required, so a
 *     dev server exposed on the LAN (supported here for on-device testing via
 *     ALLOWED_DEV_ORIGINS) or a tunnel never offers an unauthenticated wipe.
 *
 *  2. The request's actual `Authorization` header hashes to the expected value.
 *     This is NOT redundant with the CloudFront Basic-auth edge: the OpenNext
 *     server Lambda's Function URL is public (SST `protection: "none"`), so a
 *     direct Function-URL call BYPASSES the edge Basic auth. Re-checking the
 *     Authorization header inside the Lambda closes that bypass. CloudFront
 *     forwards Authorization to the origin (Managed-AllViewerExceptHostHeader),
 *     so a legitimate operator request still carries it.
 *
 * Deliberately separate from `experimentGate.server.ts` (`isMintOverrideAllowed`):
 * a destructive admin route must not share its gate with the experiment/mint
 * override, so a future change to one can't silently open the other.
 *
 * `process.env` is read at call time (default params) so tests can inject.
 */

/**
 * Constant-time check that `Authorization` hashes to `expectedSha256` (hex SHA-256
 * of the expected `Basic <base64>` header). Fail-closed: returns false if the
 * expected value is missing/malformed (e.g. Basic auth not configured on this
 * deploy → the env is '') or the header is absent.
 */
export function basicAuthHeaderMatches(
  authorizationHeader: string | null,
  expectedSha256: string | undefined,
): boolean {
  if (!expectedSha256 || !/^[0-9a-f]{64}$/.test(expectedSha256)) return false;
  if (!authorizationHeader) return false;
  const actual = createHash('sha256').update(authorizationHeader).digest('hex');
  // Both are 64-char hex → 32-byte buffers, so timingSafeEqual never throws on
  // length mismatch (and comparing hashes hides the raw header length).
  return timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expectedSha256, 'hex'));
}

export function isStagingAdminRequestAllowed(
  authorizationHeader: string | null,
  {
    stage = process.env.STAGE,
    nodeEnv = process.env.NODE_ENV,
    expectedAuthSha256 = process.env.STAGING_BASIC_AUTH_SHA256,
  }: { stage?: string; nodeEnv?: string; expectedAuthSha256?: string } = {},
): boolean {
  // STAGE is authoritative: when set, ONLY 'dev' passes — 'production' and any other
  // value → false, and NODE_ENV is never consulted for a set stage.
  if (stage) {
    return stage === 'dev' && basicAuthHeaderMatches(authorizationHeader, expectedAuthSha256);
  }
  // STAGE unset → local dev. Still require the Basic-auth header (fail-closed when
  // STAGING_BASIC_AUTH_SHA256 isn't configured locally) so a LAN-exposed / tunnelled
  // dev server can't offer an unauthenticated wipe.
  return (
    nodeEnv === 'development' && basicAuthHeaderMatches(authorizationHeader, expectedAuthSha256)
  );
}
