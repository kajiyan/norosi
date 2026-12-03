import { UpstashRateLimitStore } from '../upstash/UpstashRateLimitStore';
import type { Redis } from '@upstash/redis';

const mockEval = jest.fn();
const mockRedis = { eval: mockEval } as unknown as Redis;

describe('UpstashRateLimitStore', () => {
  let store: UpstashRateLimitStore;

  beforeEach(() => {
    store = new UpstashRateLimitStore(mockRedis);
    jest.clearAllMocks();
  });

  describe('check', () => {
    it('should allow request when count is within limit', async () => {
      mockEval.mockResolvedValue([1, 60000]);

      const result = await store.check('test-key', 10, 60000);

      expect(result).toEqual({ allowed: true, remaining: 9 });
    });

    it('should block request when count exceeds limit', async () => {
      mockEval.mockResolvedValue([11, 45001]);

      const result = await store.check('test-key', 10, 60000);

      expect(result).toEqual({
        allowed: false,
        remaining: 0,
        retryAfter: 46,
        reason: 'limit-exceeded',
      });
    });

    it('rounds a positive millisecond PTTL up to at least one Retry-After second', async () => {
      mockEval.mockResolvedValue([6, 1]);

      const result = await store.check('test-key', 5, 60000);

      expect(result).toEqual({
        allowed: false,
        remaining: 0,
        retryAfter: 1,
        reason: 'limit-exceeded',
      });
    });

    it('maps a valid zero-millisecond PTTL to one Retry-After second', async () => {
      mockEval.mockResolvedValue([6, 0]);

      await expect(store.check('test-key', 5, 60000)).resolves.toEqual({
        allowed: false,
        remaining: 0,
        retryAfter: 1,
        reason: 'limit-exceeded',
      });
    });

    it('passes the exact millisecond window and keeps the existing Redis key', async () => {
      mockEval.mockResolvedValue([1, 120000]);

      await store.check('my-key', 20, 120000);

      expect(mockEval).toHaveBeenCalledWith(
        expect.stringMatching(/INCR[\s\S]*PEXPIRE[\s\S]*PTTL/),
        ['norosi:rl:my-key'],
        [20, 120000],
      );
      const script = mockEval.mock.calls[0]?.[0] as string;
      expect(script).toMatch(
        /local pttl = redis\.call\('PTTL', key\)[\s\S]*if pttl == -1 then[\s\S]*redis\.call\('PEXPIRE', key, windowMs\)/,
      );
    });

    it('preserves a sub-second window without rounding it to seconds', async () => {
      mockEval.mockResolvedValue([1, 501]);

      await store.check('key', 5, 501);

      expect(mockEval).toHaveBeenCalledWith(expect.any(String), expect.any(Array), [5, 501]);
    });

    it('should calculate remaining correctly at the boundary', async () => {
      mockEval.mockResolvedValue([10, 30000]);

      const result = await store.check('key', 10, 60000);

      expect(result).toEqual({ allowed: true, remaining: 0 });
    });

    it.each([
      null,
      [],
      [1],
      [1, 1000, 2],
      ['1', 1000],
      [0, 1000],
      [-1, 1000],
      [1, '1000'],
      [1, -1],
      [1, -2],
      [1, 60001],
      [1, Number.NaN],
      [1, 1.5],
      [Number.MAX_SAFE_INTEGER + 1, 1000],
      [1, Number.MAX_SAFE_INTEGER + 1],
    ])('rejects a malformed EVAL response: %p', async (wireResult) => {
      mockEval.mockResolvedValue(wireResult);

      await expect(store.check('key', 10, 60000)).rejects.toThrow(
        'Invalid rate-limit store response',
      );
    });

    it.each([
      [0, 60000],
      [-1, 60000],
      [1.5, 60000],
      [5, 0],
      [5, -1],
      [5, 1.5],
    ])('rejects invalid store arguments limit=%p windowMs=%p', async (limit, windowMs) => {
      await expect(store.check('key', limit, windowMs)).rejects.toThrow(
        'Invalid rate-limit store arguments',
      );
      expect(mockEval).not.toHaveBeenCalled();
    });
  });

  describe('clear', () => {
    it('should be a no-op (keys auto-expire)', async () => {
      await expect(store.clear()).resolves.toBeUndefined();
    });
  });
});
