import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIN_LUT } from '../sineLUT';

// The on-chain table. Index 706 is a known copy error in the deployed V1
// source (90226); the V2 contract fixes it to 94322. Every other entry must
// match the frontend table exactly.
const FUMI_SOL = join(__dirname, '../../../../../../contracts/contracts/Fumi.sol');
const KNOWN_BAD_INDEX = 706;

function readFumiTable(): number[] {
  const hex = /SIN_U24\s*=\s*hex"([0-9a-fA-F]+)"/.exec(readFileSync(FUMI_SOL, 'utf8'))?.[1];
  if (!hex) throw new Error('SIN_U24 not found in Fumi.sol');
  const bytes = Buffer.from(hex, 'hex');
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    out.push(bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16));
  }
  return out;
}

describe('SIN_LUT', () => {
  it('has 901 entries (0° to 90° in 0.1° steps)', () => {
    expect(SIN_LUT).toHaveLength(901);
  });

  it('pins known sine values (independent of how the table is built)', () => {
    expect(SIN_LUT[0]).toBe(0);
    expect(SIN_LUT[1]).toBe(175); // sin(0.1°)
    expect(SIN_LUT[300]).toBe(50000); // sin(30°)
    expect(SIN_LUT[450]).toBe(70711); // sin(45°)
    expect(SIN_LUT[600]).toBe(86603); // sin(60°)
    expect(SIN_LUT[KNOWN_BAD_INDEX]).toBe(94322); // sin(70.6°)
    expect(SIN_LUT[900]).toBe(100000);
  });

  it('is non-decreasing (a corrupted entry breaks monotonicity)', () => {
    for (let i = 1; i <= 900; i++) {
      expect(SIN_LUT[i]).toBeGreaterThanOrEqual(SIN_LUT[i - 1]);
    }
  });

  it('matches Fumi.sol SIN_U24 at every index except the known V1 copy error', () => {
    const fumi = readFumiTable();
    expect(fumi).toHaveLength(901);
    const diffs = fumi.flatMap((v, i) => (v === SIN_LUT[i] ? [] : [i]));
    expect(diffs.filter((i) => i !== KNOWN_BAD_INDEX)).toEqual([]);
    // Index 706 may only be V1's known wrong value or the correct one (once the V2 source
    // lands) — a fresh copy error there must not hide behind the exception.
    expect([90226, SIN_LUT[KNOWN_BAD_INDEX]]).toContain(fumi[KNOWN_BAD_INDEX]);
  });
});
