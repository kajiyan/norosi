/**
 * Bound + structural validation for NOROSI-encoded token ids (Issue #178;
 * moved here from `lib/og/tokenId.ts` when the item route gained a second
 * consumer).
 *
 * Consumers:
 * - `/api/og/[tokenId]` — public and unauthenticated; an attacker can spray
 *   arbitrary numeric ids to amplify RPC + render + S3 work. These guards
 *   reject over-long ids before any `BigInt` parse, and structurally-impossible
 *   ids (which need the parsed value) before any RPC read.
 * - `lib/chain/activeNftReference.ts` — binds `/item/…` route params to the
 *   active deployment before exposing copy / wallet_watchAsset affordances.
 * - `/api/signature` and `/api/signals` — decode a parent token's mint
 *   coordinates for the relay distance cap (no RPC: they live in the id).
 *
 * Token ids are produced by `encodeTokenId` in GeoRelationalNFT.sol:
 *   tokenId = quadrant·10^20 + |lat|·10^10 + |lon|
 * with quadrant ∈ {0,1,2,3}, |lat| ≤ 90_000_000, |lon| ≤ 180_000_000
 * (coordinates stored as millionths of a degree). The maximum valid id is
 *   3·10^20 + 90_000_000·10^10 + 180_000_000 = 300900000000180000000  (21 digits).
 *
 * NOTE: leading zeros are accepted here (numeric equivalence is what matters
 * for the structural check); canonical-decimal enforcement is deliberately a
 * separate concern owned by callers that need it (activeNftReference).
 */

/** Max decimal digits of a structurally valid token id (`3·10^20 + …` is 21 digits). */
export const MAX_TOKEN_ID_DIGITS = 21;

// Built with BigInt(...) rather than `n` literals: the frontend tsconfig targets
// ES2017, where BigInt literals are a syntax error (the bigint type/ops are fine).
const ZERO = BigInt(0);
const QUADRANT_FACTOR = BigInt(10) ** BigInt(20);
const LAT_FACTOR = BigInt(10) ** BigInt(10);
const MAX_ABS_LAT = BigInt(90_000_000); // 90° in millionths of a degree
const MAX_ABS_LON = BigInt(180_000_000); // 180° in millionths of a degree
const MAX_QUADRANT = BigInt(3);
const LAT_SIGN_BIT = BigInt(1); // quadrant & 1 → latitude was < 0 at mint
const LON_SIGN_BIT = BigInt(2); // quadrant & 2 → longitude was < 0 at mint

/**
 * True iff `tokenId` is a numeric string that decodes to a token id
 * `encodeTokenId` could actually produce — a complete inverse, not just a range
 * check: quadrant 0–3, |lat| ≤ 90M, |lon| ≤ 180M, AND a quadrant sign bit set
 * only when the matching magnitude is non-zero.
 *
 * The sign-bit rule matters: the contract's `_getQuadrant` sets bit 0 only when
 * `latitude < 0` and bit 1 only when `longitude < 0` (strict), so a set sign bit
 * with a zero magnitude (e.g. quadrant 1 with |lat| = 0) is unmintable — without
 * this check the validator would pass it through to a wasted RPC read.
 *
 * This never rejects a real minted token — every minted id comes from
 * `encodeTokenId` — so a `false` means the id cannot correspond to any token,
 * letting the route return 400 before spending an RPC read. The numeric/length
 * checks are repeated here (defensively) so the helper is correct in isolation.
 */
export function isValidEncodedTokenId(tokenId: string): boolean {
  if (!/^\d+$/.test(tokenId)) return false;
  if (tokenId.length > MAX_TOKEN_ID_DIGITS) return false;

  let value: bigint;
  try {
    value = BigInt(tokenId);
  } catch {
    return false;
  }

  const quadrant = value / QUADRANT_FACTOR;
  if (quadrant > MAX_QUADRANT) return false;

  const absLat = (value % QUADRANT_FACTOR) / LAT_FACTOR;
  if (absLat > MAX_ABS_LAT) return false;

  const absLon = value % LAT_FACTOR;
  if (absLon > MAX_ABS_LON) return false;

  // A sign bit implies the coordinate was strictly negative at mint, so its
  // magnitude must be > 0; a set bit with a zero magnitude is unmintable.
  if ((quadrant & LAT_SIGN_BIT) !== ZERO && absLat === ZERO) return false;
  if ((quadrant & LON_SIGN_BIT) !== ZERO && absLon === ZERO) return false;

  return true;
}

/**
 * Mint coordinates (degrees) encoded in `tokenId`, or null when `encodeTokenId`
 * could not have produced it. Pure arithmetic — the parent's position is part of
 * its id, so a relay distance check needs no RPC or subgraph read.
 */
export function decodeTokenIdCoordinates(
  tokenId: string,
): { latitude: number; longitude: number } | null {
  if (!isValidEncodedTokenId(tokenId)) return null;
  const value = BigInt(tokenId);
  const quadrant = value / QUADRANT_FACTOR;
  const absLat = Number((value % QUADRANT_FACTOR) / LAT_FACTOR) / 1e6;
  const absLon = Number(value % LAT_FACTOR) / 1e6;
  return {
    latitude: (quadrant & LAT_SIGN_BIT) !== ZERO ? -absLat : absLat,
    longitude: (quadrant & LON_SIGN_BIT) !== ZERO ? -absLon : absLon,
  };
}
