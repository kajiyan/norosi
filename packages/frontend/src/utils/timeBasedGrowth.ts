/**
 * Time-based logarithmic growth constants (used by norosiObservation).
 *
 * Growth formula: value = min + (max - min) * (1 - e^(-t/τ))
 * - 50% growth at ~1.6 days
 * - 95% growth at ~7 days
 */

/** Minimum valid timestamp (2020-01-01 00:00:00 UTC) */
export const MIN_VALID_TIMESTAMP = 1577836800;

/**
 * Time constant in seconds.
 * τ = 604800 / 3 ≈ 201600 (~2.3 days)
 * This gives: 50% growth at ~1.6 days, 95% at ~7 days
 */
export const TIME_CONSTANT = 201600;

/**
 * Validates timestamp is a reasonable Unix timestamp (after 2020)
 */
export function isValidTimestamp(ts: number): boolean {
  return Number.isFinite(ts) && ts >= MIN_VALID_TIMESTAMP;
}
