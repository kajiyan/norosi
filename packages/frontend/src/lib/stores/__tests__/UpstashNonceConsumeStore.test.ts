import { UpstashNonceConsumeStore } from '../upstash/UpstashNonceConsumeStore';

const mockSet = jest.fn();
const mockRedis = { set: mockSet } as any;

describe('UpstashNonceConsumeStore', () => {
  let store: UpstashNonceConsumeStore;

  beforeEach(() => {
    store = new UpstashNonceConsumeStore(mockRedis);
    jest.clearAllMocks();
  });

  describe('consume', () => {
    it('should return true when nonce is consumed for the first time', async () => {
      mockSet.mockResolvedValue('OK');

      const result = await store.consume('test-nonce', 300000);

      expect(result).toBe(true);
      expect(mockSet).toHaveBeenCalledWith('norosi:nonce:test-nonce', '1', { nx: true, ex: 300 });
    });

    it('should return false when nonce is already consumed (replay)', async () => {
      mockSet.mockResolvedValue(null);

      const result = await store.consume('used-nonce', 300000);

      expect(result).toBe(false);
    });

    it('should ceil TTL to seconds', async () => {
      mockSet.mockResolvedValue('OK');

      await store.consume('nonce', 299001); // 299.001s → ceil → 300s

      expect(mockSet).toHaveBeenCalledWith('norosi:nonce:nonce', '1', { nx: true, ex: 300 });
    });

    it('should prefix keys with norosi:nonce:', async () => {
      mockSet.mockResolvedValue('OK');

      await store.consume('abc123', 60000);

      expect(mockSet).toHaveBeenCalledWith('norosi:nonce:abc123', '1', expect.any(Object));
    });
  });

  describe('clear', () => {
    it('should be a no-op (keys auto-expire)', async () => {
      await expect(store.clear()).resolves.toBeUndefined();
    });
  });
});
