import { checkRateLimit, getClientId, clearRateLimit } from '..';
import { getRateLimitStore } from '@/lib/stores';
import { MemoryRateLimitStore } from '@/lib/stores/memory/MemoryRateLimitStore';

describe('Rate Limiting', () => {
  beforeEach(async () => {
    await clearRateLimit();
  });

  afterEach(async () => {
    await clearRateLimit();
  });

  describe('checkRateLimit', () => {
    it('should allow initial requests within limit', async () => {
      const clientId = 'test-client';

      const result1 = await checkRateLimit(clientId, 5, 60000);
      expect(result1.allowed).toBe(true);
      expect(result1.remaining).toBe(4);

      const result2 = await checkRateLimit(clientId, 5, 60000);
      expect(result2.allowed).toBe(true);
      expect(result2.remaining).toBe(3);
    });

    it('should block requests after limit exceeded', async () => {
      const clientId = 'test-client';
      const limit = 3;

      // Make requests up to limit
      for (let i = 0; i < limit; i++) {
        const result = await checkRateLimit(clientId, limit, 60000);
        expect(result.allowed).toBe(true);
      }

      // Next request should be blocked
      const blockedResult = await checkRateLimit(clientId, limit, 60000);
      expect(blockedResult.allowed).toBe(false);
      if (blockedResult.allowed) throw new Error('expected a blocked result');
      expect(blockedResult.remaining).toBe(0);
      expect(blockedResult.retryAfter).toBeGreaterThan(0);
    });

    it('should handle different clients independently', async () => {
      const client1 = 'client-1';
      const client2 = 'client-2';
      const limit = 2;

      // Exhaust limit for client1
      await checkRateLimit(client1, limit, 60000);
      await checkRateLimit(client1, limit, 60000);

      const blocked = await checkRateLimit(client1, limit, 60000);
      expect(blocked.allowed).toBe(false);

      // Client2 should still be allowed
      const allowed = await checkRateLimit(client2, limit, 60000);
      expect(allowed.allowed).toBe(true);
    });

    it('should block request when store throws (fail-closed, #60) and emit EMF metric (#62)', async () => {
      const store = getRateLimitStore();
      jest.spyOn(store, 'check').mockRejectedValueOnce(new Error('Redis connection failed'));
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      const result = await checkRateLimit('test-client', 5, 60000);
      expect(result.allowed).toBe(false);
      if (result.allowed) throw new Error('expected a fail-closed blocked result');
      expect(result.remaining).toBe(0);
      expect(result.retryAfter).toBe(60);
      expect(result.reason).toBe('store-unavailable');

      const emfCall = logSpy.mock.calls.find((call) => {
        const arg = call[0];
        return typeof arg === 'string' && arg.includes('"SharedStoreFailure"');
      });
      expect(emfCall).toBeDefined();
      const payload = JSON.parse(emfCall![0] as string);
      expect(payload.Operation).toBe('rate-limit-check');
      expect(payload.SharedStoreFailure).toBe(1);
      expect(JSON.stringify(payload)).not.toContain('Redis connection failed');
      expect(errSpy.mock.calls.flat().join(' ')).not.toContain('Redis connection failed');

      errSpy.mockRestore();
      logSpy.mockRestore();
    });
  });

  describe('MemoryRateLimitStore fixed-window boundaries', () => {
    let store: MemoryRateLimitStore;
    let now: number;
    let nowSpy: jest.SpyInstance<number, []>;

    beforeEach(() => {
      now = 1_000_000;
      nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
      store = new MemoryRateLimitStore();
    });

    afterEach(() => {
      store.destroy();
      nowSpy.mockRestore();
    });

    it('returns the exact N-1, N, and N+1 contract', async () => {
      await expect(store.check('boundary', 3, 60000)).resolves.toEqual({
        allowed: true,
        remaining: 2,
      });
      await expect(store.check('boundary', 3, 60000)).resolves.toEqual({
        allowed: true,
        remaining: 1,
      });
      await expect(store.check('boundary', 3, 60000)).resolves.toEqual({
        allowed: true,
        remaining: 0,
      });
      await expect(store.check('boundary', 3, 60000)).resolves.toEqual({
        allowed: false,
        remaining: 0,
        retryAfter: 60,
        reason: 'limit-exceeded',
      });
    });

    it('returns one second immediately before expiry and resets exactly at expiry', async () => {
      await store.check('edge', 1, 60000);

      now += 59_999;
      await expect(store.check('edge', 1, 60000)).resolves.toEqual({
        allowed: false,
        remaining: 0,
        retryAfter: 1,
        reason: 'limit-exceeded',
      });

      now += 1;
      await expect(store.check('edge', 1, 60000)).resolves.toEqual({
        allowed: true,
        remaining: 0,
      });
    });

    it('removes an entry during cleanup exactly at resetTime', async () => {
      await store.check('cleanup-edge', 2, 60000);
      const internal = store as unknown as {
        store: Map<string, unknown>;
        cleanupExpiredEntries(): void;
      };
      expect(internal.store.size).toBe(1);

      now += 60_000;
      internal.cleanupExpiredEntries();

      expect(internal.store.size).toBe(0);
    });

    it('allows exactly limit requests under concurrent calls', async () => {
      const results = await Promise.all(
        Array.from({ length: 100 }, () => store.check('concurrent', 50, 60000)),
      );

      expect(results.filter((result) => result.allowed)).toHaveLength(50);
      expect(results.filter((result) => !result.allowed)).toHaveLength(50);
      expect(
        results
          .filter((result) => !result.allowed)
          .every(
            (result) =>
              result.reason === 'limit-exceeded' &&
              result.remaining === 0 &&
              result.retryAfter === 60,
          ),
      ).toBe(true);
    });

    it.each([
      [0, 60000],
      [-1, 60000],
      [1.5, 60000],
      [5, 0],
      [5, -1],
      [5, 1.5],
    ])('rejects invalid store arguments limit=%p windowMs=%p', async (limit, windowMs) => {
      await expect(store.check('invalid', limit, windowMs)).rejects.toThrow(
        'Invalid rate-limit store arguments',
      );
    });
  });

  describe('getClientId', () => {
    it('should extract IP from x-forwarded-for header', () => {
      const mockRequest = {
        headers: {
          get: jest.fn((header) => {
            if (header === 'x-forwarded-for') return '192.168.1.1, 10.0.0.1';
            return null;
          }),
        },
      } as unknown as Request;

      const clientId = getClientId(mockRequest);
      expect(clientId).toBe('192.168.1.1');
    });

    it('should extract IP from x-real-ip header when x-forwarded-for not available', () => {
      const mockRequest = {
        headers: {
          get: jest.fn((header) => {
            if (header === 'x-real-ip') return '192.168.1.2';
            return null;
          }),
        },
      } as unknown as Request;

      const clientId = getClientId(mockRequest);
      expect(clientId).toBe('192.168.1.2');
    });

    it('should fallback to localhost in development', () => {
      const originalEnv = process.env.NODE_ENV;
      Object.defineProperty(process.env, 'NODE_ENV', {
        value: 'development',
        writable: true,
        configurable: true,
      });

      const mockRequest = {
        headers: {
          get: jest.fn(() => null),
        },
      } as unknown as Request;

      const clientId = getClientId(mockRequest);
      expect(clientId).toBe('127.0.0.1');

      Object.defineProperty(process.env, 'NODE_ENV', {
        value: originalEnv,
        writable: true,
        configurable: true,
      });
    });
  });

  describe('getClientId with TRUST_PROXY_HEADER (#60)', () => {
    const originalTrusted = process.env.TRUST_PROXY_HEADER;

    afterEach(() => {
      if (originalTrusted === undefined) {
        delete process.env.TRUST_PROXY_HEADER;
      } else {
        process.env.TRUST_PROXY_HEADER = originalTrusted;
      }
    });

    function mockRequestWithHeader(name: string | null, value: string | null): Request {
      return {
        headers: {
          get: jest.fn((h) => (name !== null && h === name ? value : null)),
        },
      } as unknown as Request;
    }

    it('extracts the IP and strips the port from cloudfront-viewer-address when trusted', () => {
      process.env.TRUST_PROXY_HEADER = 'cloudfront-viewer-address';
      const req = mockRequestWithHeader('cloudfront-viewer-address', '203.0.113.42:54321');
      expect(getClientId(req)).toBe('203.0.113.42');
    });

    it('returns the literal value of an allowed bare-IP header (cf-connecting-ip)', () => {
      process.env.TRUST_PROXY_HEADER = 'cf-connecting-ip';
      const req = mockRequestWithHeader('cf-connecting-ip', '198.51.100.7');
      expect(getClientId(req)).toBe('198.51.100.7');
    });

    it("buckets all header-less requests under 'untrusted-no-header' when the trusted header is missing", () => {
      process.env.TRUST_PROXY_HEADER = 'cloudfront-viewer-address';
      const req = mockRequestWithHeader(null, null);
      expect(getClientId(req)).toBe('untrusted-no-header');
    });

    it('falls back to the legacy chain (with a warn) when TRUST_PROXY_HEADER is not in the allowlist', () => {
      process.env.TRUST_PROXY_HEADER = 'x-i-made-this-up';
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const req = {
        headers: {
          get: jest.fn((h) => (h === 'x-forwarded-for' ? '192.0.2.1, 10.0.0.1' : null)),
        },
      } as unknown as Request;
      expect(getClientId(req)).toBe('192.0.2.1');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('not in the allowlist'));
      warnSpy.mockRestore();
    });

    describe('cloudfront-viewer-address port stripping across IP versions', () => {
      beforeEach(() => {
        process.env.TRUST_PROXY_HEADER = 'cloudfront-viewer-address';
      });

      it('strips :port from an IPv4 address', () => {
        const req = mockRequestWithHeader('cloudfront-viewer-address', '198.51.100.10:46532');
        expect(getClientId(req)).toBe('198.51.100.10');
      });

      it('strips ]:port from a bracketed IPv6 address', () => {
        const req = mockRequestWithHeader('cloudfront-viewer-address', '[2001:db8::1]:46532');
        expect(getClientId(req)).toBe('2001:db8::1');
      });

      it('strips the trailing :port from an unbracketed IPv6 address (CloudFront IPv6 format)', () => {
        // Regression: a previous split(':')[0] returned '2001' here, putting
        // every IPv6 visitor into the same bucket.
        const req = mockRequestWithHeader('cloudfront-viewer-address', '2001:db8::1:46532');
        expect(getClientId(req)).toBe('2001:db8::1');
      });

      it('returns the raw value when the trailing segment is hex (not a port)', () => {
        // Bare IPv6 without a port — keep as-is rather than corrupting it.
        const req = mockRequestWithHeader('cloudfront-viewer-address', '2001:db8::ffff');
        expect(getClientId(req)).toBe('2001:db8::ffff');
      });

      it('returns the bracketed inner value when no port is present', () => {
        const req = mockRequestWithHeader('cloudfront-viewer-address', '[2001:db8::1]');
        expect(getClientId(req)).toBe('2001:db8::1');
      });

      it('falls back to the raw string for an unrecognised value rather than corrupting it', () => {
        const req = mockRequestWithHeader('cloudfront-viewer-address', 'definitely-not-an-ip');
        expect(getClientId(req)).toBe('definitely-not-an-ip');
      });
    });
  });
});
