import { emitRateLimitBlocked, type RateLimitMetricContext } from '../rateLimitMetrics';

describe('rate-limit blocked EMF', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  const context: RateLimitMetricContext = {
    stage: 'dev',
    routeOperation: 'auth-verify',
    kind: 'wallet',
  };

  it.each([
    ['limit-exceeded', 'RateLimitExceeded', 'warn'],
    ['store-unavailable', 'RateLimitStoreUnavailable', 'error'],
  ] as const)('emits %s with the closed dimension set', (outcome, metricName, level) => {
    emitRateLimitBlocked(outcome, context, 'request-123');

    expect(logSpy).toHaveBeenCalledTimes(1);
    const serialized = logSpy.mock.calls[0][0] as string;
    const payload = JSON.parse(serialized);
    const directive = payload._aws.CloudWatchMetrics[0];

    expect(directive).toEqual({
      Namespace: 'NOROSI/RateLimit',
      Dimensions: [['Stage', 'RouteOperation', 'Kind']],
      Metrics: [{ Name: metricName, Unit: 'Count' }],
    });
    expect(payload).toMatchObject({
      Stage: 'dev',
      RouteOperation: 'auth-verify',
      Kind: 'wallet',
      [metricName]: 1,
      requestId: 'request-123',
      level,
    });

    expect(directive.Dimensions.flat()).not.toContain('requestId');
    expect(serialized).not.toMatch(
      /subject|clientId|walletAddress|redisKey|latitude|longitude|errorMessage/i,
    );
  });

  it('drops unexpected subject, store, coordinate, and raw-error fields', () => {
    const hostileContext = {
      ...context,
      subject: '203.0.113.42',
      clientId: 'client-id-canary',
      walletAddress: '0xwallet-canary',
      redisKey: 'redis-key-canary',
      latitude: 35.6812,
      longitude: 139.7671,
      errorName: 'UpstashErrorCanary',
      errorMessage: 'https://secret-upstash.example/token-canary',
    } as unknown as RateLimitMetricContext;

    emitRateLimitBlocked('limit-exceeded', hostileContext, 'request-123');

    const serialized = logSpy.mock.calls[0][0] as string;
    expect(serialized).not.toMatch(
      /subject|clientId|walletAddress|redisKey|latitude|longitude|errorName|errorMessage/i,
    );
    expect(serialized).not.toMatch(
      /203\.0\.113\.42|client-id-canary|0xwallet-canary|redis-key-canary|35\.6812|139\.7671|UpstashErrorCanary|secret-upstash|token-canary/i,
    );
  });
});
