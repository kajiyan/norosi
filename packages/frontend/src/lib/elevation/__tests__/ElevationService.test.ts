import { ElevationService } from '../ElevationService';
import { ElevationServiceCircuitBreaker, CircuitBreakerElevationResult } from '../CircuitBreaker';

jest.mock('../CircuitBreaker');

const MockCircuitBreaker = ElevationServiceCircuitBreaker as jest.MockedClass<
  typeof ElevationServiceCircuitBreaker
>;

describe('ElevationService Integration Tests', () => {
  let elevationService: ElevationService;
  let mockCircuitBreaker: jest.Mocked<ElevationServiceCircuitBreaker>;

  beforeEach(() => {
    jest.clearAllMocks();
    elevationService = new ElevationService();

    mockCircuitBreaker = new MockCircuitBreaker() as jest.Mocked<ElevationServiceCircuitBreaker>;
    (
      elevationService as unknown as { circuitBreaker: ElevationServiceCircuitBreaker }
    ).circuitBreaker = mockCircuitBreaker;
  });

  describe('Complete fallback chain', () => {
    it('should return API data when circuit breaker succeeds with GSI', async () => {
      const mockResult: CircuitBreakerElevationResult = { elevation: 42, source: 'gsi' };
      mockCircuitBreaker.callElevationService.mockResolvedValue(mockResult);

      const result = await elevationService.getElevationWithFallback(35.6584, 139.7454);

      expect(result).toEqual({
        elevation: 42,
        source: 'gsi',
      });
      expect(mockCircuitBreaker.callElevationService).toHaveBeenCalledWith(
        35.6584,
        139.7454,
        undefined,
      );
    });

    it('should return API data when circuit breaker succeeds with Open-Meteo fallback', async () => {
      const mockResult: CircuitBreakerElevationResult = { elevation: 42, source: 'open-meteo' };
      mockCircuitBreaker.callElevationService.mockResolvedValue(mockResult);

      const result = await elevationService.getElevationWithFallback(35.6584, 139.7454);

      expect(result).toEqual({
        elevation: 42,
        source: 'open-meteo',
      });
    });

    it('should pass signal to circuit breaker', async () => {
      const mockResult: CircuitBreakerElevationResult = { elevation: 100, source: 'gsi' };
      mockCircuitBreaker.callElevationService.mockResolvedValue(mockResult);
      const abortController = new AbortController();

      await elevationService.getElevationWithFallback(35.6584, 139.7454, abortController.signal);

      expect(mockCircuitBreaker.callElevationService).toHaveBeenCalledWith(
        35.6584,
        139.7454,
        abortController.signal,
      );
    });

    it('answers null, not a stand-in 0 m, when no service answers', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      mockCircuitBreaker.callElevationService.mockRejectedValue(new Error('API failed'));

      const result = await elevationService.getElevationWithFallback(35.6584, 139.7454);

      expect(result).toBeNull();
    });

    it('reports how long its Open-Meteo breaker stays open', () => {
      mockCircuitBreaker.openForMs.mockReturnValue(12_000);

      expect(elevationService.breakerOpenForMs()).toBe(12_000);
    });

    it('should log appropriate warnings on failures', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();

      mockCircuitBreaker.callElevationService.mockRejectedValue(new Error('Circuit breaker open'));

      await elevationService.getElevationWithFallback(35.6584, 139.7454);

      expect(consoleSpy).toHaveBeenCalledWith(
        'Primary elevation service failed:',
        'Circuit breaker open',
      );

      consoleSpy.mockRestore();
    });
  });
});
