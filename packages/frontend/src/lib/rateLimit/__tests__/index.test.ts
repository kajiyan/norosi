/** @jest-environment node */

const mockStoreCheck = jest.fn();
const mockEmitSharedStoreFailure = jest.fn();

jest.mock('@/lib/stores', () => ({
  getRateLimitStore: () => ({
    check: (...args: unknown[]) => mockStoreCheck(...args),
    clear: jest.fn(),
  }),
}));
jest.mock('@/lib/observability/emfMetrics', () => ({
  emitSharedStoreFailure: (...args: unknown[]) => mockEmitSharedStoreFailure(...args),
}));

import { checkRateLimit } from '../index';

describe('checkRateLimit store result boundary', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([0, 1, 4])('accepts allowed remaining=%i below limit', async (remaining) => {
    mockStoreCheck.mockResolvedValueOnce({ allowed: true, remaining });

    await expect(checkRateLimit('key', 5, 60_000)).resolves.toEqual({
      allowed: true,
      remaining,
    });
    expect(mockEmitSharedStoreFailure).not.toHaveBeenCalled();
  });

  it('preserves a valid blocked result', async () => {
    const blocked = {
      allowed: false,
      remaining: 0,
      retryAfter: 42,
      reason: 'limit-exceeded',
    };
    mockStoreCheck.mockResolvedValueOnce(blocked);

    await expect(checkRateLimit('key', 5, 60_000)).resolves.toEqual(blocked);
    expect(mockEmitSharedStoreFailure).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { allowed: true, remaining: -1 },
    { allowed: true, remaining: Number.NaN },
    { allowed: true, remaining: Number.POSITIVE_INFINITY },
    { allowed: true, remaining: 1.5 },
    { allowed: true, remaining: 5 },
    { allowed: true, remaining: 6 },
    { allowed: false, remaining: 1, retryAfter: 42, reason: 'limit-exceeded' },
    { allowed: false, remaining: 0, retryAfter: 0, reason: 'limit-exceeded' },
    { allowed: false, remaining: 0, retryAfter: 42, reason: 'unknown' },
  ])('fails closed when the store returns malformed metadata %#', async (malformed) => {
    mockStoreCheck.mockResolvedValueOnce(malformed);

    await expect(checkRateLimit('key', 5, 60_000)).resolves.toEqual({
      allowed: false,
      remaining: 0,
      retryAfter: 60,
      reason: 'store-unavailable',
    });
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledTimes(1);
    expect(mockEmitSharedStoreFailure).toHaveBeenCalledWith(
      'rate-limit-check',
      expect.objectContaining({ message: 'Invalid rate-limit store result' }),
    );
    expect(console.error).toHaveBeenCalledWith('[NOROSI] Rate limit check failed; request blocked');
  });
});
