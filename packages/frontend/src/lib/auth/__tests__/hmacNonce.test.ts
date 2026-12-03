import {
  generateHmacNonce,
  verifyHmacNonce,
  verifyAndConsumeHmacNonce,
  _clearConsumedNonces,
  type NonceValidationResult,
  type NonceFailureReason,
} from '../hmacNonce';
import { getNonceConsumeStore } from '@/lib/stores';

// Narrows the discriminated union so a test can read reason/error (jest throws on mismatch).
function assertInvalidNonce(
  r: NonceValidationResult,
): asserts r is { valid: false; reason: NonceFailureReason; error?: string } {
  expect(r.valid).toBe(false);
}

describe('hmacNonce', () => {
  const originalEnv = process.env;

  beforeAll(() => {
    process.env = { ...originalEnv, JWT_SECRET: 'test-secret-key-for-hmac-nonce-tests-32' };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  afterEach(async () => {
    await _clearConsumedNonces();
  });

  describe('generateHmacNonce', () => {
    it('should return a hex-encoded string', () => {
      const nonce = generateHmacNonce();
      expect(typeof nonce).toBe('string');
      expect(nonce).toMatch(/^[0-9a-f]+$/);
    });

    it('should generate nonces of sufficient length', () => {
      const nonce = generateHmacNonce();
      // timestamp (~13 chars) + '.' + random (32 hex) + '.' + hmac (64 hex)
      // hex-encoded → at least 100+ hex chars
      expect(nonce.length).toBeGreaterThan(100);
    });

    it('should generate unique nonces', () => {
      const nonces = new Set(Array.from({ length: 10 }, () => generateHmacNonce()));
      expect(nonces.size).toBe(10);
    });
  });

  describe('verifyHmacNonce', () => {
    it('should verify a freshly generated nonce', () => {
      const nonce = generateHmacNonce();
      const result = verifyHmacNonce(nonce);
      expect(result.valid).toBe(true);
    });

    it('should reject a tampered nonce (flipped character)', () => {
      const nonce = generateHmacNonce();
      const tampered = nonce.slice(0, -2) + (nonce.slice(-2) === 'aa' ? 'bb' : 'aa');
      const result = verifyHmacNonce(tampered);
      assertInvalidNonce(result);
      expect(result.error).toBeDefined();
    });

    it('should reject an expired nonce', () => {
      const realDateNow = Date.now;

      // Generate nonce at "current" time
      const mockTime = 1700000000000;
      Date.now = jest.fn(() => mockTime);
      const nonce = generateHmacNonce();

      // Verify 6 minutes later (beyond 5-minute TTL)
      Date.now = jest.fn(() => mockTime + 6 * 60 * 1000);
      const result = verifyHmacNonce(nonce);
      assertInvalidNonce(result);
      expect(result.error).toBe('Nonce expired');
      // Its own reason, so /api/auth/verify can return code NONCE_EXPIRED (#50 PR9b).
      expect(result.reason).toBe('expired');

      Date.now = realDateNow;
    });

    it('treats a future-dated nonce as invalid, not expired', () => {
      const realDateNow = Date.now;
      try {
        const mockTime = 1700000000000;
        Date.now = jest.fn(() => mockTime);
        const nonce = generateHmacNonce();

        // Verified a minute "before" it was issued (another instance's clock runs ahead).
        Date.now = jest.fn(() => mockTime - 60 * 1000);
        const result = verifyHmacNonce(nonce);
        assertInvalidNonce(result);
        expect(result.reason).toBe('invalid');
        expect(result.error).toBe('Nonce expired');
      } finally {
        Date.now = realDateNow;
      }
    });

    it('should accept a nonce within TTL', () => {
      const realDateNow = Date.now;

      const mockTime = 1700000000000;
      Date.now = jest.fn(() => mockTime);
      const nonce = generateHmacNonce();

      // Verify 4 minutes later (within 5-minute TTL)
      Date.now = jest.fn(() => mockTime + 4 * 60 * 1000);
      const result = verifyHmacNonce(nonce);
      expect(result.valid).toBe(true);

      Date.now = realDateNow;
    });

    it('should reject an empty string', () => {
      const result = verifyHmacNonce('');
      expect(result.valid).toBe(false);
    });

    it('should reject garbage input', () => {
      const result = verifyHmacNonce('zzzz-not-hex');
      expect(result.valid).toBe(false);
    });

    it('should reject a nonce signed with a different secret', () => {
      // Generate with current secret
      const nonce = generateHmacNonce();

      // Change the secret
      process.env.JWT_SECRET = 'completely-different-secret-key-32chars';
      const result = verifyHmacNonce(nonce);
      expect(result.valid).toBe(false);

      // Restore
      process.env.JWT_SECRET = 'test-secret-key-for-hmac-nonce-tests-32';
    });

    it('should reject an unreasonably long nonce', () => {
      const longNonce = 'a'.repeat(501);
      const result = verifyHmacNonce(longNonce);
      expect(result.valid).toBe(false);
    });
  });

  // Node's Buffer.from(_, 'hex') is lenient (accepts uppercase, truncates a non-hex
  // suffix / trailing half-nibble), so N, N+'g', N.toUpperCase(), … used to decode to the
  // same payload and pass the HMAC check while consume() keyed on the raw string.
  describe('canonical nonce (alias rejection)', () => {
    it.each([
      ['uppercase', (n: string) => n.toUpperCase()],
      ['trailing "g"', (n: string) => n + 'g'],
      ['trailing "zz"', (n: string) => n + 'zz'],
      ['trailing "GG"', (n: string) => n + 'GG'],
      ['odd-length "0"', (n: string) => n + '0'],
      ['odd-length "f"', (n: string) => n + 'f'],
    ])('rejects a non-canonical alias (%s) as reason "invalid"', (_label, mutate) => {
      const nonce = generateHmacNonce();
      expect(verifyHmacNonce(nonce).valid).toBe(true); // the canonical form verifies
      const result = verifyHmacNonce(mutate(nonce));
      assertInvalidNonce(result);
      expect(result.reason).toBe('invalid');
    });

    it('cannot consume one issued nonce twice via lenient-hex aliases', async () => {
      const nonce = generateHmacNonce();
      expect((await verifyAndConsumeHmacNonce(nonce)).valid).toBe(true);
      // Aliases that previously decoded to the same payload must NOT be consumable.
      expect((await verifyAndConsumeHmacNonce(nonce + 'g')).valid).toBe(false);
      expect((await verifyAndConsumeHmacNonce(nonce.toUpperCase())).valid).toBe(false);
      expect((await verifyAndConsumeHmacNonce(nonce + 'zz')).valid).toBe(false);
    });
  });

  describe('verifyAndConsumeHmacNonce', () => {
    it('should accept a nonce on first use', async () => {
      const nonce = generateHmacNonce();
      const result = await verifyAndConsumeHmacNonce(nonce);
      expect(result.valid).toBe(true);
    });

    it('should reject a nonce on second use (replay prevention)', async () => {
      const nonce = generateHmacNonce();
      const first = await verifyAndConsumeHmacNonce(nonce);
      expect(first.valid).toBe(true);

      const second = await verifyAndConsumeHmacNonce(nonce);
      assertInvalidNonce(second);
      expect(second.reason).toBe('replayed');
      expect(second.error).toBe('Nonce already used');
    });

    it('should reject invalid nonces without consuming', async () => {
      const result = await verifyAndConsumeHmacNonce('invalid');
      expect(result.valid).toBe(false);
    });

    it('should fail-closed when the nonce store throws (e.g. Upstash outage) and emit EMF metric (#62)', async () => {
      const store = getNonceConsumeStore();
      const spy = jest
        .spyOn(store, 'consume')
        .mockRejectedValueOnce(new Error('ENOTFOUND smart-cow-76090.upstash.io'));
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      const nonce = generateHmacNonce();
      const result = await verifyAndConsumeHmacNonce(nonce);

      assertInvalidNonce(result);
      expect(result.reason).toBe('store_unavailable');
      expect(result.error).toBe('Nonce store unavailable');
      expect(spy).toHaveBeenCalledTimes(1);

      const emfCall = logSpy.mock.calls.find((call) => {
        const arg = call[0];
        return typeof arg === 'string' && arg.includes('"SharedStoreFailure"');
      });
      expect(emfCall).toBeDefined();
      const payload = JSON.parse(emfCall![0] as string);
      expect(payload.Operation).toBe('nonce-consume');
      expect(payload.SharedStoreFailure).toBe(1);
      expect(JSON.stringify(payload)).not.toContain('smart-cow-76090.upstash.io');
      expect(errSpy.mock.calls.flat().join(' ')).not.toContain('smart-cow-76090.upstash.io');

      spy.mockRestore();
      errSpy.mockRestore();
      logSpy.mockRestore();
    });
  });

  describe('getBaseSecret (via generateHmacNonce)', () => {
    it('should throw when JWT_SECRET is not set', () => {
      const saved = process.env.JWT_SECRET;
      delete process.env.JWT_SECRET;
      expect(() => generateHmacNonce()).toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });

    it('should throw when JWT_SECRET is the default placeholder', () => {
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'your-secret-key-here';
      expect(() => generateHmacNonce()).toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });

    // Issue #177: getBaseSecret now shares jwtSecretSchema (min 32 / non-whitespace),
    // so the auth runtime enforces the SAME strength as EnvironmentValidator + preflight.
    it('should throw when JWT_SECRET is shorter than 32 chars', () => {
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'x'.repeat(31);
      expect(() => generateHmacNonce()).toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });

    it('should throw when JWT_SECRET is whitespace-only', () => {
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = ' '.repeat(32);
      expect(() => generateHmacNonce()).toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });
  });
});
