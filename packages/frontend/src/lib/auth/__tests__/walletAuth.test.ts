// Set JWT_SECRET before importing walletAuth (required by EnvironmentValidator)
process.env.JWT_SECRET = 'test-secret-key-that-is-at-least-32-characters-long';

// Mock chainUtils to avoid viem/chains import (requires TextEncoder not available in jsdom)
jest.mock('@/lib/chain/chainUtils', () => ({
  getChainId: () => 80002,
  getChain: () => ({ id: 80002, name: 'Polygon Amoy' }),
  DEFAULT_CHAIN_ID: 80002,
}));

import jwt from 'jsonwebtoken';
import { SiweMessage } from 'siwe';
import {
  authenticateWallet,
  generateJWT,
  verifyJWT,
  generateNonce,
  validateNonce,
  verifyNonce,
  SESSION_TTL_SECONDS,
} from '../walletAuth';
import { createSiweMessage } from '../siweMessage';

// Mock SiweMessage
jest.mock('siwe', () => ({
  SiweMessage: jest.fn().mockImplementation((config) => ({
    prepareMessage: () =>
      `${config.domain} wants you to sign in with your Ethereum account:\n${config.address}\n\n${config.statement}\n\nURI: ${config.uri}\nVersion: ${config.version}\nChain ID: ${config.chainId}\nNonce: ${config.nonce}\nIssued At: ${config.issuedAt}\nExpiration Time: ${config.expirationTime}`,
    verify: jest.fn().mockResolvedValue({
      data: {
        address: '0x1234567890123456789012345678901234567890',
      },
    }),
  })),
}));

// Discriminated-union narrowing helpers: the `asserts` signature relies on jest's
// `expect(...).toBe(...)` throwing on mismatch, so after the call TS narrows the variant
// and the test can read variant-only fields (address/expiresAt vs reason/error).
function assertValid<T extends { valid: boolean }>(r: T): asserts r is Extract<T, { valid: true }> {
  expect(r.valid).toBe(true);
}
function assertInvalid<T extends { valid: boolean }>(
  r: T,
): asserts r is Extract<T, { valid: false }> {
  expect(r.valid).toBe(false);
}

describe('walletAuth', () => {
  const originalEnv = process.env;

  beforeAll(() => {
    process.env = { ...originalEnv, JWT_SECRET: 'test-secret-key-for-nonce-tests-min-32-chars' };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('generateNonce', () => {
    it('should generate a valid nonce', () => {
      const nonce = generateNonce();
      expect(typeof nonce).toBe('string');
      expect(nonce.length).toBeGreaterThan(10);
    });

    it('should generate different nonces', () => {
      const nonce1 = generateNonce();
      const nonce2 = generateNonce();
      expect(nonce1).not.toBe(nonce2);
    });
  });

  describe('createSiweMessage', () => {
    it('should create a valid SIWE message', () => {
      const address = '0x1234567890123456789012345678901234567890';
      const domain = 'example.com';
      const nonce = 'test-nonce';
      const uri = 'https://example.com';

      const result = createSiweMessage(address, domain, nonce, uri);

      expect(typeof result).toBe('string');
      expect(result).toContain(address);
      expect(result).toContain(domain);
      expect(result).toContain(nonce);
    });
  });

  describe('generateJWT and verifyJWT', () => {
    it('should generate and verify a valid JWT', async () => {
      const address = '0x1234567890123456789012345678901234567890';

      const token = await generateJWT(address);
      expect(typeof token).toBe('string');
      expect(token.split('.').length).toBe(3); // JWT has 3 parts

      const result = await verifyJWT(token);
      assertValid(result);
      expect(result.address).toBe(address.toLowerCase());
    });

    it('should reject invalid JWT', async () => {
      const result = await verifyJWT('invalid-token');
      assertInvalid(result);
      expect(result.reason).toBe('invalid');
      expect(result.error).toBeDefined();
    });

    it('issues exp − iat === SESSION_TTL_SECONDS (single source shared with the cookie maxAge)', async () => {
      const token = await generateJWT('0x1234567890123456789012345678901234567890');
      const decoded = jwt.decode(token) as unknown as { iat: number; exp: number };
      expect(decoded.exp - decoded.iat).toBe(SESSION_TTL_SECONDS);
    });

    it('returns expiresAt (epoch ms, derived from the signed exp) for a valid token', async () => {
      const address = '0x1234567890123456789012345678901234567890';
      const before = Date.now();
      const token = await generateJWT(address);
      const result = await verifyJWT(token);

      assertValid(result);
      expect(typeof result.expiresAt).toBe('number');
      // exp = iat + 3600 → *1000; within ~1.5s of before + 1h.
      expect(result.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000 - 1500);
      expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + 3_600_000 + 1500);
      // exp*1000 must equal the decoded token's exp (single source of truth).
      const decoded = jwt.decode(token) as unknown as { exp: number };
      expect(result.expiresAt).toBe(decoded.exp * 1000);
    });

    it('classifies an EXPIRED token as reason "expired" (no leak of jwt internals)', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      // Signature-valid (same secret) but exp in the past → jwt throws TokenExpiredError.
      const expired = jwt.sign(
        {
          address: '0x1234567890123456789012345678901234567890',
          iat: nowSec - 7200,
          exp: nowSec - 3600,
        },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256' },
      );

      const result = await verifyJWT(expired);
      assertInvalid(result);
      expect(result.reason).toBe('expired');
    });

    it('classifies a malformed / tampered token as reason "invalid"', async () => {
      const result = await verifyJWT('not-a-jwt');
      assertInvalid(result);
      expect(result.reason).toBe('invalid');
    });

    it('THROWS on a JWT_SECRET config error (a 5xx), not a false unauthenticated verdict', async () => {
      // Finding 1: a config fault must propagate so the route returns 5xx — it must NOT
      // be swallowed into { valid:false, reason:'invalid' } (which B2 reads as an
      // explicit "unauthenticated" and would use to drop a live session).
      const token = await generateJWT('0x1234567890123456789012345678901234567890');
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'x'.repeat(31); // too short → getJwtSecret throws
      await expect(verifyJWT(token)).rejects.toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });

    it('rejects a signature-valid token MISSING exp as reason "invalid" (no NaN expiresAt)', async () => {
      // Finding 2: jsonwebtoken accepts a token with no exp; the runtime claim check must
      // reject it, else expiresAt would be NaN → null in the status response.
      const nowSec = Math.floor(Date.now() / 1000);
      const noExp = jwt.sign(
        { address: '0x1234567890123456789012345678901234567890', iat: nowSec },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256' },
      );
      const result = await verifyJWT(noExp);
      assertInvalid(result);
      expect(result.reason).toBe('invalid');
    });

    it('rejects a signature-valid token with a malformed address as reason "invalid"', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const badAddr = jwt.sign(
        { address: 'not-an-evm-address', iat: nowSec, exp: nowSec + 3600 },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256' },
      );
      const result = await verifyJWT(badAddr);
      assertInvalid(result);
      expect(result.reason).toBe('invalid');
    });

    it('rejects a token whose lifetime exceeds the max session TTL as reason "invalid"', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const tooLong = jwt.sign(
        { address: '0x1234567890123456789012345678901234567890', iat: nowSec, exp: nowSec + 7200 },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256' },
      );
      const result = await verifyJWT(tooLong);
      assertInvalid(result);
      expect(result.reason).toBe('invalid');
    });

    it('rejects a FUTURE-dated token (iat far ahead) as reason "invalid"', async () => {
      // exp − iat === TTL passes, but iat is a year in the future, so exp − now would be
      // ~1 year — the iat-vs-now bound must reject it (jsonwebtoken does not check iat).
      const futureSec = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
      const future = jwt.sign(
        {
          address: '0x1234567890123456789012345678901234567890',
          iat: futureSec,
          exp: futureSec + 3600,
        },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256' },
      );
      const result = await verifyJWT(future);
      assertInvalid(result);
      expect(result.reason).toBe('invalid');
    });

    // Issue #177: getJwtSecret now shares jwtSecretSchema (min 32 / non-whitespace),
    // so generateJWT enforces the SAME strength as EnvironmentValidator + preflight.
    it('should reject a JWT_SECRET shorter than 32 chars', async () => {
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'x'.repeat(31);
      await expect(generateJWT('0x1234567890123456789012345678901234567890')).rejects.toThrow(
        'JWT_SECRET',
      );
      process.env.JWT_SECRET = saved;
    });

    it('should reject a whitespace-only JWT_SECRET', async () => {
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = ' '.repeat(32);
      await expect(generateJWT('0x1234567890123456789012345678901234567890')).rejects.toThrow(
        'JWT_SECRET',
      );
      process.env.JWT_SECRET = saved;
    });
  });

  describe('authenticateWallet', () => {
    const testDomain = 'example.com';

    it('should authenticate valid wallet signature', async () => {
      const address = '0x1234567890123456789012345678901234567890';
      const signature = '0xvalidsignature';
      const message = 'test message';

      const result = await authenticateWallet(address, signature, message, testDomain);

      assertValid(result);
      expect(result.token).toBeDefined();
      expect(result.address).toBe(address.toLowerCase());
    });

    it('returns expiresAt derived from the issued JWT exp', async () => {
      const address = '0x1234567890123456789012345678901234567890';
      const before = Date.now();
      const result = await authenticateWallet(address, '0xvalidsignature', 'msg', testDomain);

      assertValid(result);
      expect(typeof result.expiresAt).toBe('number');
      expect(result.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000 - 1500);
      // expiresAt is exactly the issued token's exp*1000 (not a separate Date.now()+ttl).
      const decoded = jwt.decode(result.token) as unknown as { exp: number };
      expect(result.expiresAt).toBe(decoded.exp * 1000);
    });

    it('THROWS on a JWT-issuance config error (a 5xx), not a 401 "authentication failed"', async () => {
      // Finding 1: SIWE succeeds and the address matches, but generateJWT fails on a
      // misconfigured secret → the fault must propagate (→ 5xx), NOT be masked as 401.
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'x'.repeat(31);
      await expect(
        authenticateWallet(
          '0x1234567890123456789012345678901234567890',
          '0xvalidsignature',
          'msg',
          testDomain,
        ),
      ).rejects.toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });

    it('should pass expectedDomain to siweMessage.verify', async () => {
      const address = '0x1234567890123456789012345678901234567890';

      await authenticateWallet(address, '0xsig', 'msg', 'norosi.xyz');

      // Verify that SiweMessage.verify was called with domain
      const mockInstance = (SiweMessage as unknown as jest.Mock).mock.results[0].value;
      expect(mockInstance.verify).toHaveBeenCalledWith({
        signature: '0xsig',
        domain: 'norosi.xyz',
      });
    });

    it('should reject invalid address mismatch', async () => {
      const address = '0xdifferentaddress';
      const signature = '0xvalidsignature';
      const message = 'test message';

      const result = await authenticateWallet(address, signature, message, testDomain);

      assertInvalid(result);
      expect(result.error).toBe('Address mismatch');
    });

    it('a SIWE verification failure returns a generic 401 result WITHOUT logging the raw reject (no PII)', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      // siwe@3 rejects a verification failure with a SiweResponse whose `data` is the
      // SiweMessage — wallet address, unconsumed nonce, user statement, URI, etc.
      (SiweMessage as unknown as jest.Mock).mockImplementationOnce(() => ({
        verify: jest.fn().mockRejectedValue({
          success: false,
          data: {
            address: '0xVICTIMADDRESS0000000000000000000000000000',
            nonce: 'secretnonce123',
            statement: 'user-controlled statement text',
            uri: 'https://norosi.xyz',
          },
          error: new Error('nonce mismatch'),
        }),
      }));

      const result = await authenticateWallet(
        '0x1234567890123456789012345678901234567890',
        '0xsig',
        'msg',
        testDomain,
      );

      assertInvalid(result);
      expect(result.error).toBe('Authentication failed'); // generic — no internal detail
      // The raw reject (SiweMessage: address / nonce / statement / URI) must NOT be logged.
      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).not.toContain('secretnonce123');
      expect(logged).not.toContain('0xVICTIMADDRESS');
      expect(logged).not.toContain('user-controlled statement');
      errorSpy.mockRestore();
    });

    it('RETHROWS an unexpected (non-SIWE) error so the route surfaces a 5xx, not a 401', async () => {
      (SiweMessage as unknown as jest.Mock).mockImplementationOnce(() => ({
        verify: jest.fn().mockRejectedValue(new Error('unexpected runtime/crypto fault')),
      }));

      await expect(
        authenticateWallet(
          '0x1234567890123456789012345678901234567890',
          '0xsig',
          'msg',
          testDomain,
        ),
      ).rejects.toThrow('unexpected runtime/crypto fault');
    });
  });

  describe('validateNonce', () => {
    it('THROWS on a JWT_SECRET config error (a 5xx), not a false "invalid nonce" (401)', () => {
      // Finding 1: a well-formed nonce that only fails because the signing secret is
      // misconfigured must surface as a server fault, not be masked as an invalid nonce.
      const nonce = generateNonce();
      const saved = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'x'.repeat(31);
      expect(() => validateNonce(nonce)).toThrow('JWT_SECRET');
      process.env.JWT_SECRET = saved;
    });
  });

  describe('verifyNonce', () => {
    it('should verify a freshly generated nonce', async () => {
      const nonce = generateNonce();
      const result = await verifyNonce(nonce);
      expect(result.valid).toBe(true);
    });

    it('should reject a tampered nonce', async () => {
      const nonce = generateNonce();
      // Flip a character in the hex string
      const tampered = nonce.slice(0, -2) + (nonce.slice(-2) === 'aa' ? 'bb' : 'aa');
      const result = await verifyNonce(tampered);
      expect(result.valid).toBe(false);
    });

    it('should reject an empty string', async () => {
      const result = await verifyNonce('');
      expect(result.valid).toBe(false);
    });

    it('should reject garbage input', async () => {
      const result = await verifyNonce('not-a-valid-nonce-at-all');
      expect(result.valid).toBe(false);
    });
  });
});
