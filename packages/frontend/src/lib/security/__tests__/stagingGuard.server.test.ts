/**
 * Issue #323 Phase 1 — staging admin request gate. Table-driven, params injected
 * (no env juggling). `server-only` is stubbed so the module loads under jsdom.
 */
import { createHash } from 'crypto';

jest.mock('server-only', () => ({}));

import { basicAuthHeaderMatches, isStagingAdminRequestAllowed } from '../stagingGuard.server';

const AUTH = 'Basic dXNlcjpwYXNz'; // "user:pass"
const HASH = createHash('sha256').update(AUTH).digest('hex');

describe('basicAuthHeaderMatches', () => {
  it('matches the header against its own SHA-256', () => {
    expect(basicAuthHeaderMatches(AUTH, HASH)).toBe(true);
  });

  it('rejects a wrong header', () => {
    expect(basicAuthHeaderMatches('Basic d3Jvbmc=', HASH)).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(basicAuthHeaderMatches(null, HASH)).toBe(false);
  });

  it('fails closed on an empty / malformed expected hash', () => {
    expect(basicAuthHeaderMatches(AUTH, '')).toBe(false);
    expect(basicAuthHeaderMatches(AUTH, undefined)).toBe(false);
    expect(basicAuthHeaderMatches(AUTH, 'not-a-sha256')).toBe(false);
    expect(basicAuthHeaderMatches(AUTH, HASH.slice(0, 63))).toBe(false); // wrong length
  });
});

describe('isStagingAdminRequestAllowed', () => {
  it('allows staging only with a matching Authorization header', () => {
    expect(isStagingAdminRequestAllowed(AUTH, { stage: 'dev', expectedAuthSha256: HASH })).toBe(
      true,
    );
  });

  it('rejects staging with a wrong / missing header or unconfigured hash', () => {
    expect(
      isStagingAdminRequestAllowed('Basic bad', { stage: 'dev', expectedAuthSha256: HASH }),
    ).toBe(false);
    expect(isStagingAdminRequestAllowed(null, { stage: 'dev', expectedAuthSha256: HASH })).toBe(
      false,
    );
    expect(isStagingAdminRequestAllowed(AUTH, { stage: 'dev', expectedAuthSha256: '' })).toBe(
      false,
    );
  });

  it('rejects production even with a matching header', () => {
    expect(
      isStagingAdminRequestAllowed(AUTH, { stage: 'production', expectedAuthSha256: HASH }),
    ).toBe(false);
  });

  it('rejects any set STAGE other than dev — NODE_ENV is not consulted for a set stage', () => {
    // A set-but-unknown STAGE must NOT fall through to the local (NODE_ENV) branch,
    // even with NODE_ENV=development + a valid header (STAGE-authoritative contract).
    for (const stage of ['preview', 'staging', 'prod', 'DEV']) {
      expect(
        isStagingAdminRequestAllowed(AUTH, {
          stage,
          nodeEnv: 'development',
          expectedAuthSha256: HASH,
        }),
      ).toBe(false);
    }
  });

  it('local dev (STAGE unset) STILL requires a matching Authorization header (fail-closed)', () => {
    // Matching header + configured hash → allowed.
    expect(
      isStagingAdminRequestAllowed(AUTH, {
        stage: undefined,
        nodeEnv: 'development',
        expectedAuthSha256: HASH,
      }),
    ).toBe(true);
    // Missing header or unconfigured hash → denied even in development (LAN-exposed /
    // tunnelled dev server must not offer an unauthenticated wipe).
    expect(
      isStagingAdminRequestAllowed(null, {
        stage: undefined,
        nodeEnv: 'development',
        expectedAuthSha256: HASH,
      }),
    ).toBe(false);
    expect(
      isStagingAdminRequestAllowed(AUTH, {
        stage: undefined,
        nodeEnv: 'development',
        expectedAuthSha256: '',
      }),
    ).toBe(false);
    // Non-development local (e.g. test/production NODE_ENV) → denied regardless.
    expect(
      isStagingAdminRequestAllowed(AUTH, {
        stage: undefined,
        nodeEnv: 'production',
        expectedAuthSha256: HASH,
      }),
    ).toBe(false);
    expect(
      isStagingAdminRequestAllowed(AUTH, {
        stage: undefined,
        nodeEnv: 'test',
        expectedAuthSha256: HASH,
      }),
    ).toBe(false);
  });
});
