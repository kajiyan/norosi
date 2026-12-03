import {
  decodeTokenIdCoordinates,
  isValidEncodedTokenId,
  MAX_TOKEN_ID_DIGITS,
} from '../encodedTokenId';

// tokenId = quadrant·10^20 + |lat|·10^10 + |lon|  (lat/lon in millionths of a degree).
// BigInt(...) rather than `n` literals — the frontend tsconfig targets ES2017.
const QUADRANT = BigInt(10) ** BigInt(20);
const LAT = BigInt(10) ** BigInt(10);

describe('isValidEncodedTokenId', () => {
  it('accepts a real Tokyo-area token id (35.6789°N, 139.7700°E, NE quadrant)', () => {
    const tokyo = BigInt(35_678_900) * LAT + BigInt(139_770_000);
    expect(isValidEncodedTokenId(tokyo.toString())).toBe(true);
  });

  it('accepts 0 and 000 — coordinate (0,0); the route canonicalizes both to "0"', () => {
    expect(isValidEncodedTokenId('0')).toBe(true);
    expect(isValidEncodedTokenId('000')).toBe(true);
    expect(BigInt('000').toString()).toBe('0');
  });

  it('accepts the maximum valid id (quadrant 3, |lat|=90e6, |lon|=180e6) — exactly 21 digits', () => {
    const max = BigInt(3) * QUADRANT + BigInt(90_000_000) * LAT + BigInt(180_000_000);
    expect(max.toString().length).toBe(MAX_TOKEN_ID_DIGITS);
    expect(isValidEncodedTokenId(max.toString())).toBe(true);
  });

  it('accepts a ≤21-digit leading-zero variant', () => {
    expect(isValidEncodedTokenId('00000000000000000123')).toBe(true); // 20 digits, value 123
  });

  it('rejects quadrant > 3', () => {
    expect(isValidEncodedTokenId((BigInt(4) * QUADRANT).toString())).toBe(false);
  });

  it('rejects |lat| > 90,000,000', () => {
    expect(isValidEncodedTokenId((BigInt(90_000_001) * LAT).toString())).toBe(false);
  });

  it('rejects |lon| > 180,000,000', () => {
    expect(isValidEncodedTokenId('180000001')).toBe(false);
  });

  it('rejects a sign-bit/zero-magnitude id that encodeTokenId can never produce', () => {
    // quadrant 1 (latitude < 0) but |lat| = 0 → impossible; encodeTokenId(0, 123) === 123
    expect(isValidEncodedTokenId('100000000000000000123')).toBe(false);
    // quadrant 2 (longitude < 0) but |lon| = 0 → impossible
    expect(isValidEncodedTokenId((BigInt(2) * QUADRANT + BigInt(5_000_000) * LAT).toString())).toBe(
      false,
    );
    // quadrant 3 (both < 0) but |lat| = 0 → impossible
    expect(isValidEncodedTokenId((BigInt(3) * QUADRANT + BigInt(123)).toString())).toBe(false);
  });

  it('accepts valid negative-quadrant ids with non-zero magnitudes', () => {
    // SE (lat<0, lon>=0): quadrant 1, |lat| > 0
    expect(
      isValidEncodedTokenId(
        (BigInt(1) * QUADRANT + BigInt(5_000_000) * LAT + BigInt(123)).toString(),
      ),
    ).toBe(true);
    // NW (lat>=0, lon<0): quadrant 2, |lon| > 0
    expect(
      isValidEncodedTokenId(
        (BigInt(2) * QUADRANT + BigInt(5_000_000) * LAT + BigInt(123)).toString(),
      ),
    ).toBe(true);
    // SW (both<0): quadrant 3, both magnitudes > 0
    expect(
      isValidEncodedTokenId(
        (BigInt(3) * QUADRANT + BigInt(5_000_000) * LAT + BigInt(123)).toString(),
      ),
    ).toBe(true);
  });

  it('rejects a 22-digit number (too long)', () => {
    expect(isValidEncodedTokenId('1'.repeat(22))).toBe(false);
  });

  it('rejects non-numeric / empty / signed input', () => {
    expect(isValidEncodedTokenId('12a3')).toBe(false);
    expect(isValidEncodedTokenId('')).toBe(false);
    expect(isValidEncodedTokenId('-1')).toBe(false);
    expect(isValidEncodedTokenId('1.5')).toBe(false);
  });
});

describe('decodeTokenIdCoordinates', () => {
  const id = (quadrant: number, absLat: number, absLon: number) =>
    (BigInt(quadrant) * QUADRANT + BigInt(absLat) * LAT + BigInt(absLon)).toString();

  it.each([
    ['NE (Tokyo)', id(0, 35_678_900, 139_765_400), 35.6789, 139.7654],
    ['SE (Sydney)', id(1, 33_868_800, 151_209_300), -33.8688, 151.2093],
    ['NW (New York)', id(2, 40_712_800, 74_006_000), 40.7128, -74.006],
    ['SW (Buenos Aires)', id(3, 34_603_700, 58_381_600), -34.6037, -58.3816],
  ])('decodes %s with the quadrant signs', (_label, tokenId, latitude, longitude) => {
    expect(decodeTokenIdCoordinates(tokenId)).toEqual({ latitude, longitude });
  });

  it('returns null for an id encodeTokenId cannot produce', () => {
    expect(decodeTokenIdCoordinates(id(4, 0, 0))).toBeNull();
    expect(decodeTokenIdCoordinates('abc')).toBeNull();
  });
});
