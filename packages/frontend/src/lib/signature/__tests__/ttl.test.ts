/**
 * Tests for the EIP-712 mint signature TTL helper (Issue #57).
 *
 * Covers F3 / F4 from the Issue #57 PR plan:
 * - F3: TTL falls back to SIGNATURE_TTL_SECONDS_DEFAULT on missing /
 *       non-numeric / out-of-range env values.
 * - F4: TTL respects valid in-range env override.
 */

import {
  SIGNATURE_TTL_SECONDS_DEFAULT,
  SIGNATURE_TTL_SECONDS_MAX,
  resolveSignatureTtlSeconds,
} from '../ttl';

describe('resolveSignatureTtlSeconds (Issue #57)', () => {
  const originalEnv = process.env.MINT_SIGNATURE_TTL_SECONDS;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.MINT_SIGNATURE_TTL_SECONDS;
    } else {
      process.env.MINT_SIGNATURE_TTL_SECONDS = originalEnv;
    }
  });

  describe('default fallback (F3)', () => {
    it('returns the default when the env var is unset', () => {
      delete process.env.MINT_SIGNATURE_TTL_SECONDS;
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var is non-numeric', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = 'foo';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var is empty', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var is zero', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '0';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var is negative', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '-1';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var exceeds the upper bound', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = String(SIGNATURE_TTL_SECONDS_MAX + 1);
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    // Codex P2 round-2 regression: parseInt('5m', 10) === 5, which would
    // silently shrink the replay window to 5 seconds in production if an
    // operator typed "5m" meaning "5 minutes". Number('5m') returns NaN,
    // which the validator correctly rejects.
    it('returns the default when the env var has a numeric prefix but trailing non-numeric ("5m")', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '5m';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var has a numeric prefix but trailing non-numeric ("300seconds")', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '300seconds';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var is a decimal value ("300.5")', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '300.5';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });

    it('returns the default when the env var is whitespace only', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '   ';
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_DEFAULT);
    });
  });

  describe('valid overrides (F4)', () => {
    it('returns the configured value when the env var is in range', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '600';
      expect(resolveSignatureTtlSeconds()).toBe(600);
    });

    it('returns the boundary value 1 (minimum accepted)', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = '1';
      expect(resolveSignatureTtlSeconds()).toBe(1);
    });

    it('returns the boundary value SIGNATURE_TTL_SECONDS_MAX (maximum accepted)', () => {
      process.env.MINT_SIGNATURE_TTL_SECONDS = String(SIGNATURE_TTL_SECONDS_MAX);
      expect(resolveSignatureTtlSeconds()).toBe(SIGNATURE_TTL_SECONDS_MAX);
    });
  });

  describe('module surface', () => {
    it('exports the documented default (300s)', () => {
      expect(SIGNATURE_TTL_SECONDS_DEFAULT).toBe(300);
    });

    it('exports the documented upper bound (3600s)', () => {
      expect(SIGNATURE_TTL_SECONDS_MAX).toBe(3600);
    });
  });
});
