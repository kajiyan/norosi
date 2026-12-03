/**
 * Sine Lookup Table (LUT) — the same values as Fumi.sol SIN_U24
 *
 * sin(0..90°) with 0.1° step, scaled by 1e5: 901 entries.
 *
 * @see packages/contracts/contracts/Fumi.sol (SIN_U24 — there packed as 3-byte little-endian)
 */

import { DEG10_NUM, DEG10_DEN, N_SEG, PARENT_N_SEG } from './constants';

/**
 * The sine table: entry i = round(sin(i × 0.1°) × 1e5).
 *
 * Computed, not pasted. The hand-copied table this replaces had one wrong entry
 * (index 706: 65650 instead of 94322), and Fumi.sol's own SIN_U24 has a different
 * wrong value at the same index (90226) — both were copy errors (#426 follow-up).
 * The smallest distance from any entry to a rounding boundary is ~0.0012, so
 * Math.sin's last-bit differences between JS engines cannot change a value.
 *
 * Which one is the truth: this file follows the correct sine — the values the V2
 * contract deploys — not V1's on-chain 90226. Until V2 is live, a wave that reads
 * index 706 is ~4% off the deployed V1 SVG at that sample (the old table was ~30%
 * off). sineLUT.test.ts pins the relationship to Fumi.sol's table.
 */
export const SIN_LUT: readonly number[] = Array.from({ length: 901 }, (_, i) =>
  Math.round(Math.sin((i * Math.PI) / 1800) * 1e5),
);

/**
 * Calculate sine value using LUT with linear interpolation
 * Same algorithm and table as Fumi.sol _sin1e5 (apart from the deployed V1 table's wrong
 * entry at index 706 — see SIN_LUT above).
 *
 * @param angle1e4 - Angle in radians scaled by 1e4
 * @returns Sine value scaled by 1e5 (range: -100000 to 100000)
 */
export function sin1e5(angle1e4: number): number {
  const num = angle1e4 * DEG10_NUM;
  const deg10 = Math.floor(num / DEG10_DEN) % 3600; // [0..3599]
  const rem = num % DEG10_DEN; // remainder for interpolation
  const quad = Math.floor(deg10 / 900); // 0-3
  const pos = deg10 % 900; // 0-899

  const base = quad % 2 === 0 ? pos : 900 - pos;
  const b1 = quad % 2 === 0 ? (base < 900 ? base + 1 : 900) : base > 0 ? base - 1 : 0;

  const v0 = SIN_LUT[base];
  const v1 = SIN_LUT[b1];

  // Linear interpolation
  // Signed: negative where the sine falls. Fumi.sol divides with Solidity's signed division,
  // which cuts toward zero — Math.trunc, not Math.floor (which cuts downward).
  const vi = v0 + Math.trunc(((v1 - v0) * rem) / DEG10_DEN);

  // Quadrant adjustment
  return quad >= 2 ? -vi : vi;
}

/**
 * Calculate fade curve value (absolute sine over 0..π)
 * Used for wave amplitude modulation
 * Same algorithm as Fumi.sol _fade1e5 (same index-706 caveat as sin1e5)
 *
 * @param i - Segment index
 * @param nSeg - Total number of segments
 * @returns Fade value scaled by 1e5 (range: 0 to 100000)
 */
export function fade1e5(i: number, nSeg: number): number {
  // π ≈ 355/113, scale by 1e4
  const angle1e4 = Math.floor((3_550_000 * i) / (113 * nSeg));
  const s = sin1e5(angle1e4);
  return Math.abs(s);
}

/**
 * Pre-calculate fade table for main waves (30 segments)
 * @returns Array of 30 fade values scaled by 1e5
 */
export function calculateMainFadeTable(): number[] {
  const fade: number[] = new Array(N_SEG + 1);
  fade[0] = 0;
  for (let k = 1; k < N_SEG; k++) {
    fade[k] = fade1e5(k, N_SEG);
  }
  fade[N_SEG] = 0;
  return fade;
}

/**
 * Pre-calculate fade table for parent waves (13 segments)
 * @returns Array of 13 fade values scaled by 1e5
 */
export function calculateParentFadeTable(): number[] {
  const fade: number[] = new Array(PARENT_N_SEG + 1);
  fade[0] = 0;
  for (let k = 1; k < PARENT_N_SEG; k++) {
    fade[k] = fade1e5(k, PARENT_N_SEG);
  }
  fade[PARENT_N_SEG] = 0;
  return fade;
}
