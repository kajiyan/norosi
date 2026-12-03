import { latLngToCell, cellToLatLng } from 'h3-js';
import { fetchElevationViaProxy } from '../client';
import { ElevationServiceUnavailableError } from '@/lib/errors/ElevationAPIError';

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

function mockFetchJson(body: unknown, status = 200): void {
  fetchMock.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

/** Parse the lat/lon the client actually sent from the mocked fetch URL. */
function sentCoords(callIndex = 0): { lat: number; lon: number } {
  const calledUrl = fetchMock.mock.calls[callIndex][0] as string;
  const params = new URLSearchParams(calledUrl.split('?')[1]);
  return { lat: Number(params.get('lat')), lon: Number(params.get('lon')) };
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe('fetchElevationViaProxy', () => {
  it('sends the H3 r11 cell-center for the input coordinates (privacy normalization)', async () => {
    mockFetchJson({ elevation: 25, source: 'gsi', cached: false });
    const inputLat = 35.66;
    const inputLon = 139.74;
    await fetchElevationViaProxy(inputLat, inputLon, 'default');

    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toMatch(/^\/api\/elevation\?/);
    expect(calledUrl).toContain('mode=default');

    // Central contract: what goes on the wire is exactly the r11 cell-center
    // of the input — the same snap the route applies server-side (lossless).
    const [expectedLat, expectedLon] = cellToLatLng(latLngToCell(inputLat, inputLon, 11));
    const sent = sentCoords();
    expect(sent.lat).toBe(expectedLat);
    expect(sent.lon).toBe(expectedLon);

    // Auxiliary (holds for this ordinary, non-center input): the exact GPS
    // fix itself must not appear on the wire. (Numeric comparison — substring
    // checks are unreliable because a cell-center can share a prefix.)
    expect(sent.lat).not.toBe(inputLat);
    expect(sent.lon).not.toBe(inputLon);
  });

  it('sends identical URLs for two different fixes inside the same r11 cell', async () => {
    mockFetchJson({ elevation: 25, source: 'gsi', cached: false });
    mockFetchJson({ elevation: 25, source: 'gsi', cached: false });

    const lat = 35.66;
    const lon = 139.74;
    // ~0.1m jitter — far below the ~25m r11 cell size, so same cell.
    const jitterLat = lat + 0.000001;
    const jitterLon = lon + 0.000001;
    expect(latLngToCell(jitterLat, jitterLon, 11)).toBe(latLngToCell(lat, lon, 11));

    await fetchElevationViaProxy(lat, lon, 'default');
    await fetchElevationViaProxy(jitterLat, jitterLon, 'default');
    expect(fetchMock.mock.calls[0][0]).toBe(fetchMock.mock.calls[1][0]);
  });

  it('normalizes ar-mode requests the same way', async () => {
    mockFetchJson({ elevation: 1.6, source: 'default', cached: false });
    await fetchElevationViaProxy(35.66, 139.74, 'ar');
    const [expectedLat, expectedLon] = cellToLatLng(latLngToCell(35.66, 139.74, 11));
    const sent = sentCoords();
    expect(sent.lat).toBe(expectedLat);
    expect(sent.lon).toBe(expectedLon);
  });

  it.each([
    ['NaN lat', NaN, 139.74],
    ['NaN lon', 35.66, NaN],
    ['Infinity lat', Infinity, 139.74],
    ['lat > 90', 90.0001, 139.74],
    ['lat < -90', -90.0001, 139.74],
    ['lon > 180', 35.66, 180.0001],
    ['lon < -180', 35.66, -180.0001],
  ])('throws RangeError without fetching for %s', async (_label, lat, lon) => {
    await expect(fetchElevationViaProxy(lat, lon, 'default')).rejects.toBeInstanceOf(RangeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses credentials: 'same-origin' so staging Basic Auth still works", async () => {
    // `'omit'` would strip the ambient HTTP Basic Auth credentials that
    // staging's CloudFront viewer-request function relies on, returning 401
    // before the proxy route runs (Codex PR #124 review on commit 2c1552c).
    // `'same-origin'` keeps Basic Auth flowing while still only attaching
    // credentials for same-origin URLs.
    mockFetchJson({ elevation: 25, source: 'gsi', cached: false });
    await fetchElevationViaProxy(35.66, 139.74, 'default');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
  });

  it('returns elevation + source (drops cached)', async () => {
    mockFetchJson({ elevation: 25, source: 'gsi', cached: true });
    const result = await fetchElevationViaProxy(35.66, 139.74, 'default');
    expect(result).toEqual({ elevation: 25, source: 'gsi' });
    expect(result).not.toHaveProperty('cached');
  });

  it('passes through ar mode', async () => {
    mockFetchJson({ elevation: 1.6, source: 'default', cached: false });
    const result = await fetchElevationViaProxy(35.66, 139.74, 'ar');
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain('mode=ar');
    expect(result).toEqual({ elevation: 1.6, source: 'default' });
  });

  it('forwards AbortSignal', async () => {
    mockFetchJson({ elevation: 0, source: 'gsi', cached: false });
    const controller = new AbortController();
    await fetchElevationViaProxy(0, 0, 'default', controller.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });

  it('throws on 429', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
    await expect(fetchElevationViaProxy(0, 0, 'default')).rejects.toThrow(/[Rr]ate limit/);
  });

  it('throws ElevationServiceUnavailableError on 503', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await expect(fetchElevationViaProxy(0, 0, 'default')).rejects.toBeInstanceOf(
      ElevationServiceUnavailableError,
    );
  });

  it('throws on other non-OK statuses', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({}) });
    await expect(fetchElevationViaProxy(0, 0, 'default')).rejects.toThrow(/502/);
  });

  it('does NOT use an L1 in-memory cache (each call hits the network)', async () => {
    mockFetchJson({ elevation: 25, source: 'gsi', cached: false });
    mockFetchJson({ elevation: 26, source: 'gsi', cached: false });
    const a = await fetchElevationViaProxy(35.66, 139.74, 'default');
    const b = await fetchElevationViaProxy(35.66, 139.74, 'default');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(a.elevation).toBe(25);
    expect(b.elevation).toBe(26);
  });

  it('propagates network errors', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(fetchElevationViaProxy(0, 0, 'default')).rejects.toThrow(/offline/);
  });
});
