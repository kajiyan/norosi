/**
 * parseCoordinateUrl の単体テスト — 特に malformed percent ガード。
 * この parser は useURLCoordinates の useMemo（= render 中）で走るため、
 * decodeURIComponent の URIError を握らないと /ar・/ar8 のページが
 * 不正な deep-link 1 つでクラッシュする（Phase-7 で /ar8 に coords parse を
 * 導入する際の計画上のハードニング項目）。
 */
import { parseCoordinateUrl } from '../coordinateUrl';

describe('parseCoordinateUrl', () => {
  it('parses a plain @lat,lon,zoom segment', () => {
    expect(parseCoordinateUrl(['@35.6789,139.7654,16z'])).toEqual({
      latitude: 35.6789,
      longitude: 139.7654,
      zoom: 16,
    });
  });

  it('parses a URL-encoded segment (%40 → @)', () => {
    expect(parseCoordinateUrl(['%4035.6789,139.7654,16z'])).toEqual({
      latitude: 35.6789,
      longitude: 139.7654,
      zoom: 16,
    });
  });

  it('returns null (instead of throwing URIError) on a malformed percent sequence', () => {
    expect(() => parseCoordinateUrl(['%E0%A4%A'])).not.toThrow();
    expect(parseCoordinateUrl(['%E0%A4%A'])).toBeNull();
  });

  it('returns null for missing / non-@ segments', () => {
    expect(parseCoordinateUrl(undefined)).toBeNull();
    expect(parseCoordinateUrl([])).toBeNull();
    expect(parseCoordinateUrl(['not-coords'])).toBeNull();
  });
});
