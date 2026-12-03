/**
 * parseCoordinateUrl の単体テスト — 特に malformed percent ガード。
 * この parser は useURLCoordinates の useMemo（= render 中）で走るため、
 * decodeURIComponent の URIError を握らないと /ar・/ar8 のページが
 * 不正な deep-link 1 つでクラッシュする（Phase-7 で /ar8 に coords parse を
 * 導入する際の計画上のハードニング項目）。
 */
import { buildCoordinateUrl, parseCoordinateUrl, withoutMapPosition } from '../coordinateUrl';

describe('buildCoordinateUrl', () => {
  it('keeps whole zooms as-is and rounds fractional zooms to 2 places', () => {
    expect(buildCoordinateUrl(35.678912, 139.765432, 16)).toBe('/@35.678912,139.765432,16z');
    expect(buildCoordinateUrl(35.678912, 139.765432, 14.36789)).toBe(
      '/@35.678912,139.765432,14.37z',
    );
    expect(buildCoordinateUrl(35.678912, 139.765432, 14.5)).toBe('/@35.678912,139.765432,14.5z');
  });

  // ~0.1m: a few pixels even at zoom 22, where 4 places (~5m) moved a shared view by ~150px.
  it('keeps 6 decimal places, the contract precision (millionths of a degree)', () => {
    expect(buildCoordinateUrl(35.6789123, -139.7654321, 22)).toBe('/@35.678912,-139.765432,22z');
  });

  it('names the token a link points at with ?select=<tokenId>', () => {
    expect(
      buildCoordinateUrl(35.678912, 139.765432, 16, { selectTokenId: '35678912139765432' }),
    ).toBe('/@35.678912,139.765432,16z?select=35678912139765432');
  });

  it('round-trips through parseCoordinateUrl', () => {
    const [segment] = buildCoordinateUrl(-33.8688, 151.2093, 12.25).split('/').filter(Boolean);
    expect(parseCoordinateUrl([segment])).toEqual({
      latitude: -33.8688,
      longitude: 151.2093,
      zoom: 12.25,
    });
  });
});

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

  // The map's own range (MAP_CONFIG MIN/MAX_ZOOM, also given to <Map>): every zoom the
  // map can reach and write into the URL must open again.
  it('accepts the full zoom range the map can reach, and nothing beyond', () => {
    expect(parseCoordinateUrl(['@35.6,139.7,0z'])?.zoom).toBe(0);
    expect(parseCoordinateUrl(['@35.6,139.7,20.5z'])?.zoom).toBe(20.5);
    expect(parseCoordinateUrl(['@35.6,139.7,22z'])?.zoom).toBe(22);
    expect(parseCoordinateUrl(['@35.6,139.7,22.01z'])).toBeNull();
    expect(parseCoordinateUrl(['@35.6,139.7,-1z'])).toBeNull();
  });
});

describe('withoutMapPosition', () => {
  it.each([
    ['/', '/'],
    ['/@35.6,139.7,16z', '/'],
    ['/%4035.6,139.7,16z', '/'],
    ['/en', '/en'],
    ['/en/@35.6,139.7,14.37z', '/en'],
    ['/ar/@35.6,139.7,16z', '/ar'],
    ['/collection/0xAbC', '/collection/0xAbC'],
  ])('%s → %s', (pathname, route) => {
    expect(withoutMapPosition(pathname)).toBe(route);
  });
});
