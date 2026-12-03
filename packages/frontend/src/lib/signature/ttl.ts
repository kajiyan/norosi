/**
 * EIP-712 mint signature TTL resolution (Issue #57).
 *
 * The contract reverts `ExpiredSignature(deadline)` once
 * `block.timestamp > deadline`. The server computes the deadline as
 * `Math.floor(Date.now() / 1000) + ttlSeconds` and includes it in the
 * EIP-712 typed-data payload it signs and returns to the client.
 *
 * The TTL itself is configurable via the `MINT_SIGNATURE_TTL_SECONDS`
 * environment variable. Validation is intentionally lenient (clamp to a
 * sensible range, fall back to the default on invalid input) and lives
 * here rather than in `EnvironmentValidator` so local development and
 * tests work without an extra mandatory env var.
 */

/**
 * Default TTL in seconds applied when `MINT_SIGNATURE_TTL_SECONDS` is
 * unset, non-numeric, ≤ 0, or > the configured upper bound.
 *
 * 300 seconds (5 minutes) is the recommended value from Issue #57 —
 * generous enough to absorb wallet UX delays (user reading the prompt,
 * clicking confirm) while small enough to bound the replay window for
 * leaked signatures.
 */
export const SIGNATURE_TTL_SECONDS_DEFAULT = 300;

/**
 * Upper bound on the TTL. Beyond one hour, the security premise of the
 * deadline becomes weak — a signature that's valid for hours is
 * effectively no different from one without a deadline for many threat
 * models. The check is symmetric with the lower bound: anything outside
 * the range silently falls back to the default.
 */
export const SIGNATURE_TTL_SECONDS_MAX = 3600;

/**
 * Resolve the configured signature TTL (Unix seconds).
 *
 * Reads `process.env.MINT_SIGNATURE_TTL_SECONDS` and returns it if it
 * parses to an integer in the range `[1, SIGNATURE_TTL_SECONDS_MAX]`.
 * Falls back to `SIGNATURE_TTL_SECONDS_DEFAULT` otherwise.
 *
 * Uses `Number()` rather than `parseInt()` because `parseInt('5m', 10)`
 * silently returns `5` (parses the prefix until the first non-numeric
 * character), which would let an operator who typed `MINT_SIGNATURE_TTL_SECONDS=5m`
 * thinking "5 minutes" actually configure a 5-second TTL and surface as
 * production-wide `ExpiredSignature` mint failures. `Number('5m')` returns
 * `NaN`, properly rejected. `Number.isInteger` additionally rejects decimal
 * values (`'300.5'`).
 *
 * Pure function; safe to call repeatedly. Returns `number`, not `bigint`,
 * because Unix seconds within the next century fit comfortably in
 * `Number.MAX_SAFE_INTEGER`.
 */
export function resolveSignatureTtlSeconds(): number {
  const raw = process.env.MINT_SIGNATURE_TTL_SECONDS;
  if (raw == null || raw === '') return SIGNATURE_TTL_SECONDS_DEFAULT;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= SIGNATURE_TTL_SECONDS_MAX) {
    return parsed;
  }
  return SIGNATURE_TTL_SECONDS_DEFAULT;
}
