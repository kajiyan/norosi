// experimentGate.server.ts imports 'server-only', which throws outside an RSC bundle.
jest.mock('server-only', () => ({}));

import { isExperimentEnabled } from '../experimentGate';
import { isMintOverrideAllowed } from '../experimentGate.server';

describe('isExperimentEnabled (client hostname gate, #169)', () => {
  it('hard-denies production hosts', () => {
    expect(isExperimentEnabled('norosi.xyz')).toBe(false);
    expect(isExperimentEnabled('www.norosi.xyz')).toBe(false);
  });

  it('allows staging + local hosts', () => {
    expect(isExperimentEnabled('stg.norosi.xyz')).toBe(true);
    expect(isExperimentEnabled('localhost')).toBe(true);
    expect(isExperimentEnabled('127.0.0.1')).toBe(true);
  });

  it('denies unknown / empty hosts (default closed, SSR-safe value)', () => {
    expect(isExperimentEnabled('example.com')).toBe(false);
    expect(isExperimentEnabled('preview.vercel.app')).toBe(false);
    expect(isExperimentEnabled('')).toBe(false);
  });

  it('does not throw when called with no argument', () => {
    // jsdom provides window.location.hostname = 'localhost'; the point is it never throws.
    expect(() => isExperimentEnabled()).not.toThrow();
  });
});

describe('isMintOverrideAllowed (server gate, fail-closed, #169)', () => {
  it('STAGE is authoritative when set', () => {
    expect(isMintOverrideAllowed('dev', 'production')).toBe(true);
    expect(isMintOverrideAllowed('dev', 'development')).toBe(true);
    expect(isMintOverrideAllowed('production', 'development')).toBe(false);
    expect(isMintOverrideAllowed('production', 'production')).toBe(false);
  });

  it('falls back to NODE_ENV only when STAGE is unset', () => {
    expect(isMintOverrideAllowed(undefined, 'development')).toBe(true);
    expect(isMintOverrideAllowed(undefined, 'production')).toBe(false);
    expect(isMintOverrideAllowed(undefined, undefined)).toBe(false);
  });
});
