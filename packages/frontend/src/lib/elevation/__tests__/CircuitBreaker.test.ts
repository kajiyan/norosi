import { ElevationServiceCircuitBreaker } from '../CircuitBreaker';
import { ElevationServiceUnavailableError } from '../../errors/ElevationServiceUnavailableError';
import { fetchGSIElevation, fetchOpenMeteoElevation } from '../index';

// Mock the dynamic import of ../index
jest.mock('../index', () => ({
  fetchGSIElevation: jest.fn(),
  fetchOpenMeteoElevation: jest.fn(),
}));

const mockGSI = fetchGSIElevation as jest.MockedFunction<typeof fetchGSIElevation>;
const mockOpenMeteo = fetchOpenMeteoElevation as jest.MockedFunction<
  typeof fetchOpenMeteoElevation
>;

const TOKYO = [35.6584, 139.7454] as const;
const AT_SEA = [34.9, 139.9] as const;
const noData = () => new Error('GSI elevation data not available for this location');

describe('ElevationServiceCircuitBreaker', () => {
  let circuitBreaker: ElevationServiceCircuitBreaker;

  beforeEach(() => {
    circuitBreaker = new ElevationServiceCircuitBreaker();
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Three failed Open-Meteo calls for points GSI has no data for: the breaker opens. */
  async function openTheBreaker() {
    mockGSI.mockRejectedValue(noData());
    mockOpenMeteo.mockRejectedValue(new Error('Open-Meteo Elevation API error: 503'));
    for (let i = 0; i < 3; i++) {
      await expect(circuitBreaker.callElevationService(...AT_SEA)).rejects.toThrow('503');
    }
  }

  describe('Normal operation', () => {
    it('answers from GSI, passing the signal, without asking Open-Meteo', async () => {
      mockGSI.mockResolvedValue(42);
      const abortController = new AbortController();

      const result = await circuitBreaker.callElevationService(...TOKYO, abortController.signal);

      expect(result).toEqual({ elevation: 42, source: 'gsi' });
      expect(mockGSI).toHaveBeenCalledWith(...TOKYO, abortController.signal);
      expect(mockOpenMeteo).not.toHaveBeenCalled();
    });

    it("falls back to Open-Meteo where GSI has no data (the sea, abroad), passing the caller's signal", async () => {
      mockGSI.mockRejectedValue(noData());
      mockOpenMeteo.mockResolvedValue(-86);
      const caller = new AbortController();

      const result = await circuitBreaker.callElevationService(36.2048, -116.8419, caller.signal);

      expect(result).toEqual({ elevation: -86, source: 'open-meteo' });
      // Nothing else ends a hung Open-Meteo lookup (openMeteoFetch.ts never cuts a connection).
      // Abort state, not identity: under jsdom every AbortSignal compares equal.
      const passed = mockOpenMeteo.mock.calls[0][2]!;
      expect(passed.aborted).toBe(false);
      caller.abort();
      expect(passed.aborted).toBe(true);
    });

    it('answers a sea-level 0 from GSI as a real answer', async () => {
      mockGSI.mockResolvedValue(0);

      expect(await circuitBreaker.callElevationService(...TOKYO)).toEqual({
        elevation: 0,
        source: 'gsi',
      });
    });
  });

  describe('Circuit breaker behavior', () => {
    it('opens after 3 consecutive Open-Meteo failures and then refuses without asking it', async () => {
      await openTheBreaker();

      await expect(circuitBreaker.callElevationService(...AT_SEA)).rejects.toThrow(
        new ElevationServiceUnavailableError('Elevation service temporarily unavailable'),
      );
      expect(mockOpenMeteo).toHaveBeenCalledTimes(3);
      expect(mockGSI).toHaveBeenCalledTimes(4);
    });

    it('still asks GSI while it is open: a land point in Japan keeps its elevation', async () => {
      await openTheBreaker();
      mockGSI.mockResolvedValue(38);

      expect(await circuitBreaker.callElevationService(...TOKYO)).toEqual({
        elevation: 38,
        source: 'gsi',
      });
    });

    it('reports how long it stays open, and closes after 60 s', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);
      expect(circuitBreaker.openForMs()).toBe(0);

      await openTheBreaker();
      expect(circuitBreaker.openForMs()).toBe(60_000);

      jest.spyOn(Date, 'now').mockReturnValue(now + 30_000);
      expect(circuitBreaker.openForMs()).toBe(30_000);

      jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
      expect(circuitBreaker.openForMs()).toBe(0);
      mockOpenMeteo.mockResolvedValueOnce(12);
      expect(await circuitBreaker.callElevationService(...AT_SEA)).toEqual({
        elevation: 12,
        source: 'open-meteo',
      });
    });

    it('after its 60 s, a GSI answer does not close it, and one Open-Meteo failure reopens it', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);
      await openTheBreaker();

      jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
      mockGSI.mockResolvedValueOnce(38); // a land point in Japan: says nothing about Open-Meteo
      await circuitBreaker.callElevationService(...TOKYO);
      // The trial: one more Open-Meteo failure, and it is open for another 60 s.
      await expect(circuitBreaker.callElevationService(...AT_SEA)).rejects.toThrow('503');
      expect(circuitBreaker.openForMs()).toBe(60_000);
    });

    it('resets the count on an Open-Meteo success', async () => {
      mockGSI.mockRejectedValue(noData());
      mockOpenMeteo
        .mockRejectedValueOnce(new Error('API Error'))
        .mockRejectedValueOnce(new Error('API Error'))
        .mockResolvedValueOnce(7)
        .mockRejectedValue(new Error('API Error'));

      for (let i = 0; i < 2; i++) {
        await expect(circuitBreaker.callElevationService(...AT_SEA)).rejects.toThrow('API Error');
      }
      await expect(circuitBreaker.callElevationService(...AT_SEA)).resolves.toEqual({
        elevation: 7,
        source: 'open-meteo',
      });
      for (let i = 0; i < 2; i++) {
        await expect(circuitBreaker.callElevationService(...AT_SEA)).rejects.toThrow('API Error');
      }
      expect(circuitBreaker.openForMs()).toBe(0);
    });

    it('does not blame Open-Meteo cut short by the caller before a fair try (3 s)', async () => {
      const now = Date.now();
      mockGSI.mockRejectedValue(noData());
      for (let i = 0; i < 3; i++) {
        const caller = new AbortController();
        jest.spyOn(Date, 'now').mockReturnValue(now);
        mockOpenMeteo.mockImplementationOnce(async () => {
          // GSI took the time: the budget ends 2.9 s into the Open-Meteo call.
          jest.spyOn(Date, 'now').mockReturnValue(now + 2_900);
          caller.abort(new Error('budget'));
          throw new Error('This operation was aborted');
        });
        await expect(
          circuitBreaker.callElevationService(...AT_SEA, caller.signal),
        ).rejects.toThrow();
      }

      expect(circuitBreaker.openForMs()).toBe(0);
    });

    it('still counts an Open-Meteo that hung through a fair try before the caller gave up', async () => {
      const now = Date.now();
      mockGSI.mockRejectedValue(noData());
      for (let i = 0; i < 3; i++) {
        const caller = new AbortController();
        jest.spyOn(Date, 'now').mockReturnValue(now);
        mockOpenMeteo.mockImplementationOnce(async () => {
          jest.spyOn(Date, 'now').mockReturnValue(now + 3_000);
          caller.abort(new Error('budget'));
          throw new Error('This operation was aborted');
        });
        await expect(
          circuitBreaker.callElevationService(...AT_SEA, caller.signal),
        ).rejects.toThrow();
      }

      expect(circuitBreaker.openForMs()).toBe(60_000);
    });

    it('does not blame Open-Meteo when the caller gave up while GSI was asked', async () => {
      const caller = new AbortController();
      caller.abort(new Error('budget'));
      mockGSI.mockRejectedValue(new Error('This operation was aborted'));

      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.callElevationService(...TOKYO, caller.signal)).rejects.toThrow(
          'budget',
        );
      }

      expect(mockOpenMeteo).not.toHaveBeenCalled();
      expect(circuitBreaker.openForMs()).toBe(0);
    });
  });
});
