import { _resetStores, getNonceConsumeStore, getRateLimitStore } from '../index';
import { MemoryNonceConsumeStore } from '../memory/MemoryNonceConsumeStore';
import { MemoryRateLimitStore } from '../memory/MemoryRateLimitStore';

// Mock Redis adapters to prevent actual connection attempts
jest.mock('../upstash/upstashClient', () => ({
  getUpstashClient: jest.fn(() => ({ set: jest.fn(), eval: jest.fn() })),
}));
jest.mock('../upstash/UpstashNonceConsumeStore', () => ({
  UpstashNonceConsumeStore: jest.fn().mockImplementation(() => ({
    consume: jest.fn(),
    clear: jest.fn(),
    _type: 'upstash-nonce',
  })),
}));
jest.mock('../upstash/UpstashRateLimitStore', () => ({
  UpstashRateLimitStore: jest.fn().mockImplementation(() => ({
    check: jest.fn(),
    clear: jest.fn(),
    _type: 'upstash-ratelimit',
  })),
}));

describe('Store Factory', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    _resetStores();
    process.env = { ...originalEnv };
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('getNonceConsumeStore', () => {
    it('should return MemoryNonceConsumeStore when no Redis env is configured', () => {
      const store = getNonceConsumeStore();
      expect(store).toBeInstanceOf(MemoryNonceConsumeStore);
    });

    it('should return Upstash store when UPSTASH env is configured', () => {
      process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

      const store = getNonceConsumeStore();
      expect((store as any)._type).toBe('upstash-nonce');
    });

    it('should return the same singleton on subsequent calls', () => {
      const store1 = getNonceConsumeStore();
      const store2 = getNonceConsumeStore();
      expect(store1).toBe(store2);
    });
  });

  describe('getRateLimitStore', () => {
    it('should return MemoryRateLimitStore when no Redis env is configured', () => {
      const store = getRateLimitStore();
      expect(store).toBeInstanceOf(MemoryRateLimitStore);
    });

    it('should return Upstash store when UPSTASH env is configured', () => {
      process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

      const store = getRateLimitStore();
      expect((store as any)._type).toBe('upstash-ratelimit');
    });

    it('should return the same singleton on subsequent calls', () => {
      const store1 = getRateLimitStore();
      const store2 = getRateLimitStore();
      expect(store1).toBe(store2);
    });
  });

  describe('_resetStores', () => {
    it('should allow creating a new store after reset', () => {
      const store1 = getNonceConsumeStore();
      expect(store1).toBeInstanceOf(MemoryNonceConsumeStore);

      _resetStores();

      // Now configure Upstash
      process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

      const store2 = getNonceConsumeStore();
      expect((store2 as any)._type).toBe('upstash-nonce');
      expect(store2).not.toBe(store1);
    });
  });

  describe('production fail-fast (#60)', () => {
    function setNodeEnv(value: string) {
      Object.defineProperty(process.env, 'NODE_ENV', {
        value,
        writable: true,
        configurable: true,
      });
    }

    it('throws when NODE_ENV=production and Upstash is not configured (rate-limit)', () => {
      setNodeEnv('production');
      expect(() => getRateLimitStore()).toThrow(
        /Production requires Upstash for the rate-limit store/,
      );
    });

    it('throws when NODE_ENV=production and Upstash is not configured (nonce)', () => {
      setNodeEnv('production');
      expect(() => getNonceConsumeStore()).toThrow(
        /Production requires Upstash for the nonce store/,
      );
    });

    it('does not throw when NODE_ENV=production and Upstash is configured', () => {
      setNodeEnv('production');
      process.env.UPSTASH_REDIS_REST_URL = 'https://test.upstash.io';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
      expect(() => getRateLimitStore()).not.toThrow();
      expect(() => getNonceConsumeStore()).not.toThrow();
    });

    it('does not throw when NODE_ENV=development without Upstash (existing behaviour)', () => {
      setNodeEnv('development');
      expect(() => getRateLimitStore()).not.toThrow();
      expect(() => getNonceConsumeStore()).not.toThrow();
    });
  });
});
