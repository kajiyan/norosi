import {
  coerceMintColorIndex,
  isMintColorIndex,
  mapWmoToConditionId,
  toWmoCode,
} from '../weatherCodes';

describe('weatherCodes', () => {
  describe('toWmoCode', () => {
    it('brands a valid safe-integer WMO code (identity value)', () => {
      expect(toWmoCode(0)).toBe(0);
      expect(toWmoCode(61)).toBe(61);
      expect(toWmoCode(99)).toBe(99);
    });

    it.each([4.5, NaN, Infinity, -Infinity, '5', null, undefined, {}, 2 ** 53])(
      'rejects non-safe-integer boundary input: %p',
      (bad) => {
        expect(() => toWmoCode(bad as unknown)).toThrow(/invalid WMO code/);
      },
    );

    it('never leaks the raw external value (or newlines) into the error message (log hygiene)', () => {
      const nasty = `${'x'.repeat(5000)}\n\n<script>LEAK_TOKEN_1234</script>`;
      let message = '';
      try {
        toWmoCode(nasty);
      } catch (e) {
        message = (e as Error).message;
      }
      // Fixed, bounded message — only `typeof`, never the raw value.
      expect(message).toBe('invalid WMO code: expected a safe integer, got string');
      expect(message).not.toContain('LEAK_TOKEN');
      expect(message).not.toContain('\n');
    });
  });

  describe('mapWmoToConditionId', () => {
    // Full official Open-Meteo weather_code set → weather condition id (0..12).
    const OFFICIAL: Array<[number, number]> = [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 3],
      [45, 12],
      [48, 12],
      [51, 4],
      [53, 4],
      [55, 4],
      [56, 4],
      [57, 4],
      [61, 5],
      [80, 5],
      [63, 6],
      [81, 6],
      [66, 7],
      [67, 7],
      [65, 8],
      [82, 8],
      [95, 9],
      [96, 10],
      [97, 10],
      [99, 10],
      [71, 11],
      [73, 11],
      [75, 11],
      [77, 11],
      [85, 11],
      [86, 11],
    ];

    it('covers the full official Open-Meteo set (29 codes, incl. 97 added to the docs in 2026-09)', () => {
      expect(OFFICIAL).toHaveLength(29);
    });

    it.each(OFFICIAL)('maps WMO %i -> condition %i', (wmo, expected) => {
      expect(mapWmoToConditionId(toWmoCode(wmo))).toBe(expected);
    });

    it('never emits 13 — the mapper max is 12', () => {
      for (const [, expected] of OFFICIAL) expect(expected).toBeLessThanOrEqual(12);
    });

    it.each([7, 100, 4, 44, 60])('maps a valid-but-unmapped WMO %i -> 2 (Partly Cloudy)', (wmo) => {
      expect(mapWmoToConditionId(toWmoCode(wmo))).toBe(2);
    });
  });

  describe('isMintColorIndex', () => {
    it.each([0, 1, 12, 13])('accepts in-range integer %i', (v) => {
      expect(isMintColorIndex(v)).toBe(true);
    });

    it.each([-1, 14, 2.5, NaN, Infinity, '2', null, undefined])('rejects out-of-space %p', (v) => {
      expect(isMintColorIndex(v)).toBe(false);
    });
  });

  describe('coerceMintColorIndex', () => {
    it.each([0, 12, 13])('passes in-range %i through unchanged', (v) => {
      expect(coerceMintColorIndex(v)).toBe(v);
    });

    it.each([61, 45, 99, -1, NaN, '2', null])('coerces out-of-range %p to safe residual 2', (v) => {
      expect(coerceMintColorIndex(v as unknown)).toBe(2);
    });
  });
});

// ── Compile-only negative test (verified by `tsc`/`typecheck`, never run by Jest) ──
// A raw number is NOT a branded WmoCode; feeding one to the mapper must fail to
// typecheck. `false as boolean` keeps the branch type-checked but unreachable at runtime.
if (false as boolean) {
  // @ts-expect-error a raw number is not assignable to the branded WmoCode
  mapWmoToConditionId(5);
}
