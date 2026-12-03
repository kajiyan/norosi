import { ElevationServiceCircuitBreaker } from '../CircuitBreaker';
import { ElevationServiceUnavailableError } from '../../errors/ElevationAPIError';

// Mock the dynamic import of ../index
jest.mock('../index', () => ({
  fetchElevationWithFallback: jest.fn(),
}));

// Get reference to the mock after module is loaded
let mockFetchElevationWithFallback: jest.MockedFunction<
  (
    lat: number,
    lon: number,
    signal?: AbortSignal,
  ) => Promise<{ elevation: number; source: 'gsi' | 'open-meteo' }>
>;

beforeEach(async () => {
  const elevationModule = await import('../index');
  mockFetchElevationWithFallback =
    elevationModule.fetchElevationWithFallback as jest.MockedFunction<
      typeof elevationModule.fetchElevationWithFallback
    >;
});

describe('ElevationServiceCircuitBreaker', () => {
  let circuitBreaker: ElevationServiceCircuitBreaker;

  beforeEach(() => {
    circuitBreaker = new ElevationServiceCircuitBreaker();
    jest.clearAllMocks();
  });

  describe('Normal operation', () => {
    it('should call elevation service and return result', async () => {
      mockFetchElevationWithFallback.mockResolvedValue({ elevation: 42, source: 'gsi' });

      const result = await circuitBreaker.callElevationService(35.6584, 139.7454);

      expect(result).toEqual({ elevation: 42, source: 'gsi' });
      expect(mockFetchElevationWithFallback).toHaveBeenCalledWith(35.6584, 139.7454, undefined);
    });

    it('should pass signal to elevation service', async () => {
      mockFetchElevationWithFallback.mockResolvedValue({ elevation: 100, source: 'open-meteo' });
      const abortController = new AbortController();

      await circuitBreaker.callElevationService(35.6584, 139.7454, abortController.signal);

      expect(mockFetchElevationWithFallback).toHaveBeenCalledWith(
        35.6584,
        139.7454,
        abortController.signal,
      );
    });

    it('should handle negative elevations', async () => {
      mockFetchElevationWithFallback.mockResolvedValue({ elevation: -86, source: 'open-meteo' });

      const result = await circuitBreaker.callElevationService(36.2048, -116.8419);

      expect(result).toEqual({ elevation: -86, source: 'open-meteo' });
    });

    it('should handle zero elevation', async () => {
      mockFetchElevationWithFallback.mockResolvedValue({ elevation: 0, source: 'gsi' });

      const result = await circuitBreaker.callElevationService(0, 0);

      expect(result).toEqual({ elevation: 0, source: 'gsi' });
    });
  });

  describe('Circuit breaker behavior', () => {
    it('should open circuit after 3 consecutive failures', async () => {
      mockFetchElevationWithFallback.mockRejectedValue(new Error('API Error'));

      // First 3 failures should not open circuit yet
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
          'API Error',
        );
      }

      // 4th call should throw circuit breaker error
      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        ElevationServiceUnavailableError,
      );

      expect(mockFetchElevationWithFallback).toHaveBeenCalledTimes(3);
    });

    it('should reset failures on successful call', async () => {
      mockFetchElevationWithFallback
        .mockRejectedValueOnce(new Error('API Error'))
        .mockRejectedValueOnce(new Error('API Error'))
        .mockResolvedValueOnce({ elevation: 42, source: 'gsi' })
        .mockRejectedValue(new Error('API Error'));

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        'API Error',
      );

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        'API Error',
      );

      // Success should reset failure count
      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).resolves.toEqual({
        elevation: 42,
        source: 'gsi',
      });

      // Should be able to fail 3 more times before circuit opens
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
          'API Error',
        );
      }

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        ElevationServiceUnavailableError,
      );
    });

    it('should keep circuit open for 60 seconds after opening', async () => {
      mockFetchElevationWithFallback.mockRejectedValue(new Error('API Error'));

      // Trigger circuit to open
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
          'API Error',
        );
      }

      // Circuit should be open
      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        ElevationServiceUnavailableError,
      );

      // Mock time passing (but less than 60 seconds)
      const originalDate = Date.now;
      Date.now = jest.fn(() => originalDate() + 30000); // 30 seconds later

      // Circuit should still be open
      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        ElevationServiceUnavailableError,
      );

      // Mock 60+ seconds passing
      Date.now = jest.fn(() => originalDate() + 61000); // 61 seconds later
      mockFetchElevationWithFallback.mockResolvedValueOnce({ elevation: 42, source: 'gsi' });

      // Circuit should close and allow requests
      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).resolves.toEqual({
        elevation: 42,
        source: 'gsi',
      });

      Date.now = originalDate;
    });

    it('should throw ElevationServiceUnavailableError when circuit is open', async () => {
      mockFetchElevationWithFallback.mockRejectedValue(new Error('API Error'));

      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
          'API Error',
        );
      }

      // Verify circuit breaker error
      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        new ElevationServiceUnavailableError('Elevation service temporarily unavailable'),
      );
    });
  });

  describe('Error handling', () => {
    it('should propagate API errors when circuit is closed', async () => {
      const apiError = new Error('Elevation API timeout');
      mockFetchElevationWithFallback.mockRejectedValue(apiError);

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        'Elevation API timeout',
      );
    });

    it('should handle different types of errors', async () => {
      const networkError = new Error('Network error');
      const apiError = new Error('Open-Meteo Elevation API error: 500');
      const parseError = new Error('Open-Meteo elevation data missing or invalid');

      mockFetchElevationWithFallback
        .mockRejectedValueOnce(networkError)
        .mockRejectedValueOnce(apiError)
        .mockRejectedValueOnce(parseError);

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        'Network error',
      );

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        'Open-Meteo Elevation API error: 500',
      );

      await expect(circuitBreaker.callElevationService(35.6584, 139.7454)).rejects.toThrow(
        'Open-Meteo elevation data missing or invalid',
      );
    });
  });
});
