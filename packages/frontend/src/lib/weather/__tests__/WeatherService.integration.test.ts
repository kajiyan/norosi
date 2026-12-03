import { WeatherService } from '../WeatherService';
import { WeatherServiceCircuitBreaker } from '../CircuitBreaker';
import type { WeatherColorIndex } from '@/config/gpsConfig';

// The CircuitBreaker (and with it the `server-only` weather.ts) is mocked: these tests pin what
// the service makes of its answer. WeatherService.wiring.test.ts runs the real chain.
jest.mock('../CircuitBreaker');

const MockCircuitBreaker = WeatherServiceCircuitBreaker as jest.MockedClass<
  typeof WeatherServiceCircuitBreaker
>;

describe('WeatherService Integration Tests', () => {
  let weatherService: WeatherService;
  let mockCircuitBreaker: jest.Mocked<WeatherServiceCircuitBreaker>;

  beforeEach(() => {
    jest.clearAllMocks();
    weatherService = new WeatherService();

    mockCircuitBreaker = new MockCircuitBreaker() as jest.Mocked<WeatherServiceCircuitBreaker>;
    // Access private property for testing
    (weatherService as unknown as { circuitBreaker: WeatherServiceCircuitBreaker }).circuitBreaker =
      mockCircuitBreaker;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Complete fallback chain', () => {
    it('should return API data (already mapped by the circuit breaker) when it succeeds', async () => {
      mockCircuitBreaker.callWeatherService.mockResolvedValue(5);

      const result = await weatherService.getWeatherWithFallback(35.6, 139.7);

      expect(result).toEqual({ weather: 5, source: 'api' });
      expect(mockCircuitBreaker.callWeatherService).toHaveBeenCalledWith(35.6, 139.7, undefined);
    });

    it('should coerce an out-of-range producer value to the safe residual (2) and log once', async () => {
      // Arrange: simulate an internal invariant violation (a producer emitting a value
      // outside 0..13). finalize() must clamp it to 2 (Partly Cloudy) and log exactly once.
      const errorSpy = jest.spyOn(console, 'error').mockImplementation();
      mockCircuitBreaker.callWeatherService.mockResolvedValue(61 as unknown as WeatherColorIndex);

      const result = await weatherService.getWeatherWithFallback(35.6, 139.7);

      expect(result).toEqual({ weather: 2, source: 'api' });
      expect(errorSpy).toHaveBeenCalledTimes(1);
    });

    it('records no weather (13) when the API fails: there is no older answer to fall back on', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      mockCircuitBreaker.callWeatherService.mockRejectedValue(new Error('API failed'));

      const result = await weatherService.getWeatherWithFallback(35.6, 139.7);

      expect(result).toEqual({ weather: 13, source: 'seasonal_default' });
    });
  });

  describe('Circuit breaker integration', () => {
    it('should pass abort signal to circuit breaker', async () => {
      const abortController = new AbortController();
      mockCircuitBreaker.callWeatherService.mockResolvedValue(2);

      await weatherService.getWeatherWithFallback(35.6, 139.7, abortController.signal);

      expect(mockCircuitBreaker.callWeatherService).toHaveBeenCalledWith(
        35.6,
        139.7,
        abortController.signal,
      );
    });

    it('records no weather when the breaker is open', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      mockCircuitBreaker.callWeatherService.mockRejectedValue(
        new Error('Weather service temporarily unavailable'),
      );

      const result = await weatherService.getWeatherWithFallback(35.6, 139.7);

      expect(result).toEqual({ weather: 13, source: 'seasonal_default' });
    });
  });

  describe('Error handling and logging', () => {
    it('logs an API failure without its message (no coordinates, URLs or tokens)', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();
      mockCircuitBreaker.callWeatherService.mockRejectedValue(
        new Error(
          'https://api.example/weather?latitude=35.678901&longitude=139.765401 token=DO_NOT_LOG_TOKEN',
        ),
      );

      await weatherService.getWeatherWithFallback(35.6, 139.7);

      expect(consoleSpy.mock.calls).toEqual([
        ['[weather] Fallback activated', { reason: 'primary_service_failed' }],
      ]);
    });
  });
});
