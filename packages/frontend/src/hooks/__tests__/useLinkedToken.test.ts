import { renderHook } from '@testing-library/react';
import { useLinkedToken } from '../useLinkedToken';

const at = (url: string) => window.history.replaceState(null, '', url);

// tokenId = quadrant·10^20 + |lat|·10^10 + |lon| (millionths of a degree)
const TOKYO = '356812000139767100'; // quadrant 0: 35.6812, 139.7671
const SYDNEY = '100338688000151209300'; // quadrant 1 (lat < 0): -33.8688, 151.2093
const urlCoordinates = { latitude: 35.6812, longitude: 139.7671, zoom: 16 };

describe('useLinkedToken', () => {
  afterAll(() => at('/'));

  // The item / collection pages' links: fly in from the Japan overview to the URL's
  // coordinates; the token's own position is not needed.
  it('flies in for a link with coordinates, and keeps ?select= (it is the selection)', () => {
    at(`/@35.681200,139.767100,16z?select=${TOKYO}`);
    const { result } = renderHook(() => useLinkedToken(urlCoordinates));
    expect(result.current).toEqual({ tokenId: TOKYO, linkPosition: null, flyIn: true });
    expect(window.location.search).toBe(`?select=${TOKYO}`);
  });

  // The map's own URL while a token is selected: the id encodes the position.
  it.each([
    [TOKYO, 35.6812, 139.7671],
    [SYDNEY, -33.8688, 151.2093],
  ])(
    "/?select=%s: the token's own position, zoom 16, no fly-in",
    (tokenId, latitude, longitude) => {
      at(`/en?select=${tokenId}`);
      const { result } = renderHook(() => useLinkedToken(null));
      expect(result.current.tokenId).toBe(tokenId);
      expect(result.current.flyIn).toBe(false);
      expect(result.current.linkPosition?.latitude).toBeCloseTo(latitude, 6);
      expect(result.current.linkPosition?.longitude).toBeCloseTo(longitude, 6);
      expect(result.current.linkPosition?.zoom).toBe(16);
    },
  );

  // The validator accepts leading zeros; the subgraph's tokenId has none.
  it('canonicalizes a tokenId with leading zeros, with and without coordinates', () => {
    at(`/en?select=0${TOKYO}`);
    const bare = renderHook(() => useLinkedToken(null)).result.current;
    expect(bare.tokenId).toBe(TOKYO);
    expect(bare.linkPosition?.latitude).toBeCloseTo(35.6812, 6);
    at(`/@35.681200,139.767100,16z?select=0${TOKYO}`);
    const linked = renderHook(() => useLinkedToken(urlCoordinates)).result.current;
    expect(linked).toEqual({ tokenId: TOKYO, linkPosition: null, flyIn: true });
  });

  it.each(['sig_abc', '999999999999999999999', ''])(
    'ignores ?select=%s without coordinates (not a token id)',
    (value) => {
      at(`/?select=${value}`);
      const { result } = renderHook(() => useLinkedToken(null));
      expect(result.current).toEqual({ tokenId: null, linkPosition: null, flyIn: false });
    },
  );

  // A temporary signal is selected by tapping it, never by URL (#401).
  it.each(['sig_abc', 'junk'])('ignores ?select=%s even with coordinates', (value) => {
    at(`/@35.681200,139.767100,16z?select=${value}`);
    const { result } = renderHook(() => useLinkedToken(urlCoordinates));
    expect(result.current).toEqual({ tokenId: null, linkPosition: null, flyIn: false });
  });

  it('names nothing for a plain map URL', () => {
    at('/@35.681200,139.767100,16z');
    const { result } = renderHook(() => useLinkedToken(urlCoordinates));
    expect(result.current).toEqual({ tokenId: null, linkPosition: null, flyIn: false });
  });
});
