import { fetchGSIElevation, fetchOpenMeteoElevation } from '../index';

// Mock fetch globally
global.fetch = jest.fn();

describe('Elevation Core API Functions', () => {
  let mockFetch: jest.MockedFunction<typeof fetch>;

  beforeEach(() => {
    mockFetch = fetch as jest.MockedFunction<typeof fetch>;
    mockFetch.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('fetchOpenMeteoElevation', () => {
    it('should fetch elevation from Open-Meteo API', async () => {
      const mockResponse = {
        elevation: [42.5],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const elevation = await fetchOpenMeteoElevation(35.6584, 139.7454);

      expect(elevation).toBe(43); // Rounded from 42.5
      expect(mockFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          href: 'https://api.open-meteo.com/v1/elevation?latitude=35.6584&longitude=139.7454',
        }),
        { signal: expect.any(AbortSignal) },
      );
    });

    it('should pass AbortSignal to fetch', async () => {
      const mockResponse = { elevation: [100] };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const controller = new AbortController();
      await fetchOpenMeteoElevation(35.6584, 139.7454, controller.signal);

      // The attempt has its own signal (openMeteoFetch.ts) that ends with the caller's.
      const passed = mockFetch.mock.calls[0][1]!.signal!;
      expect(passed.aborted).toBe(false);
      controller.abort();
      expect(passed.aborted).toBe(true);
    });

    it('should round elevation to integer - positive values', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: [42.4] }),
      } as Response);

      let result = await fetchOpenMeteoElevation(10, 10);
      expect(result).toBe(42);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: [42.5] }),
      } as Response);

      result = await fetchOpenMeteoElevation(20, 20);
      expect(result).toBe(43);
    });

    it('should round elevation to integer - negative values', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: [-86.4] }),
      } as Response);

      let result = await fetchOpenMeteoElevation(30, 30);
      expect(result).toBe(-86);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: [-86.6] }),
      } as Response);

      result = await fetchOpenMeteoElevation(40, 40);
      expect(result).toBe(-87);
    });

    it('asks for every point, however close to the last one', async () => {
      // About 670 m apart on a slope, within one 0.02° cell: a cache keyed by that cell used to
      // hand the second mint the first point's elevation.
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: async () => ({ elevation: [520] }) } as Response)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ elevation: [180] }) } as Response);

      expect(await fetchOpenMeteoElevation(35.6249, 139.2449)).toBe(520);
      expect(await fetchOpenMeteoElevation(35.6299, 139.249)).toBe(180);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should handle API errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
      } as Response);

      await expect(fetchOpenMeteoElevation(35.6584, 139.7454)).rejects.toThrow(
        'Open-Meteo Elevation API error: 500',
      );
    });

    it('should handle network errors once a new connection has failed too', async () => {
      mockFetch.mockRejectedValue(new Error('Network error'));

      await expect(fetchOpenMeteoElevation(35.6584, 139.7454)).rejects.toThrow('Network error');
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should handle invalid response format', async () => {
      const invalidResponses = [
        {},
        { elevation: null },
        { elevation: [] },
        { elevation: ['invalid'] },
        { elevation: [null] },
        { other: [42] },
      ];

      for (const invalidResponse of invalidResponses) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => invalidResponse,
        } as Response);

        await expect(fetchOpenMeteoElevation(35.6584, 139.7454)).rejects.toThrow(
          'Open-Meteo elevation data missing or invalid',
        );
      }
    });

    it('should handle different coordinate formats', async () => {
      const coordinates = [
        [35.6584, 139.7454], // Tokyo
        [27.9881, 86.925], // Mount Everest
        [36.2048, -116.8419], // Death Valley
        [0, 0], // Equator/Prime Meridian
        [90, 180], // North Pole area
        [-90, -180], // South Pole area
      ];

      for (const [lat, lon] of coordinates) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({ elevation: [100] }),
        } as Response);

        await fetchOpenMeteoElevation(lat, lon);

        expect(mockFetch).toHaveBeenLastCalledWith(
          expect.objectContaining({
            href: `https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`,
          }),
          { signal: expect.any(AbortSignal) },
        );
      }
    });
  });

  // Issue #102: GSI API returns `elevation` as a number on success and as the
  // string sentinel "-----" when no data exists for the coordinates. The
  // previous parser only accepted strings, which rejected every successful
  // response and forced the AR camera to fall back to 1.6 m everywhere.
  describe('fetchGSIElevation', () => {
    it('parses GSI success response (elevation as number)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: 180.1, hsrc: '5m（レーザ）' }),
      } as Response);

      const elevation = await fetchGSIElevation(35.6584, 139.7454);
      expect(elevation).toBe(180); // Math.round(180.1)
    });

    it('parses GSI success at sea level (elevation === 0)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: 0, hsrc: '5m（レーザ）' }),
      } as Response);

      expect(await fetchGSIElevation(35.0, 140.0)).toBe(0);
    });

    it('throws unavailable error when GSI returns "-----" sentinel', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: '-----', hsrc: '-----' }),
      } as Response);

      await expect(fetchGSIElevation(0, 0)).rejects.toThrow(
        'GSI elevation data not available for this location',
      );
    });

    it('accepts legacy string-form numeric response (defensive)', async () => {
      // Backward-compat path: if GSI ever flips back to string-form numerics
      // we still return the parsed value instead of silently failing.
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: '25.3', hsrc: '5m（レーザ）' }),
      } as Response);

      expect(await fetchGSIElevation(35.6, 139.7)).toBe(25);
    });

    it('throws invalid format for malformed responses', async () => {
      const invalidResponses = [
        {}, // missing elevation
        { elevation: null }, // wrong type (null)
        { elevation: [180] }, // wrong type (array)
        { elevation: { value: 180 } }, // wrong type (object)
        { elevation: true }, // wrong type (boolean)
      ];

      for (const body of invalidResponses) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => body,
        } as Response);
        await expect(fetchGSIElevation(35.6, 139.7)).rejects.toThrow(
          'Invalid GSI API response format',
        );
      }
    });

    it('throws "invalid elevation value" for non-finite parsed numbers', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: 'not-a-number', hsrc: 'x' }),
      } as Response);

      await expect(fetchGSIElevation(35.6, 139.7)).rejects.toThrow(
        /GSI returned invalid elevation value/,
      );
    });

    it('throws on HTTP error status', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 429 } as Response);
      await expect(fetchGSIElevation(35.6, 139.7)).rejects.toThrow('GSI Elevation API error: 429');
    });

    it('asks for every point, however close to the last one (rounded value)', async () => {
      // About 670 m apart on a slope, within one 0.02° cell (see the Open-Meteo case above).
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ elevation: 520.4, hsrc: '5m（レーザ）' }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ elevation: 180.7, hsrc: '5m（レーザ）' }),
        } as Response);

      expect(await fetchGSIElevation(35.6249, 139.2449)).toBe(520);
      expect(await fetchGSIElevation(35.6299, 139.249)).toBe(181);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('gives up on a GSI that has not answered in 5 s, so the fallback still has time', async () => {
      jest.useFakeTimers();
      try {
        mockFetch.mockImplementation(
          (_input, init) =>
            new Promise((_resolve, reject) => {
              init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
            }),
        );
        let settled = false;
        const result = fetchGSIElevation(35.6812, 139.7671, new AbortController().signal).finally(
          () => (settled = true),
        );
        const rejected = expect(result).rejects.toThrow('GSI did not answer in 5000 ms');

        await jest.advanceTimersByTimeAsync(4_999);
        expect(settled).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        await rejected;
      } finally {
        jest.useRealTimers();
      }
    });

    it("ends with the caller's signal (the route's budget) as well as its own 5 s", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ elevation: 100, hsrc: '5m（レーザ）' }),
      } as Response);

      const controller = new AbortController();
      await fetchGSIElevation(35.7, 139.4, controller.signal);

      // The signal passed to fetch combines both; aborting the caller must abort it.
      const passed = mockFetch.mock.calls[0][1]!.signal!;
      expect(passed.aborted).toBe(false);
      controller.abort();
      expect(passed.aborted).toBe(true);
    });
  });
});
