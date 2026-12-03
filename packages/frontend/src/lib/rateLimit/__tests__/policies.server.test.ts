/**
 * Stage-aware rate-limit policy registry.
 *
 * Production, local, and test remain byte-identical to the pre-registry values. Only the
 * explicit dev allowlist may use the venue calibration max, and only dev keys gain a namespace.
 * What reaches Redis (hashed subjects only) is covered in policies.redis.test.ts.
 */

const mockCheckRateLimit = jest.fn().mockResolvedValue({ allowed: true, remaining: 1 });
jest.mock('@/lib/rateLimit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

import {
  POLICY_DEFINITIONS,
  resolvePolicy,
  resolveStage,
  checkRateLimitPolicy,
  type PolicyId,
  type PolicyStage,
} from '../policies.server';

const STAGES: PolicyStage[] = ['dev', 'production', 'local', 'test'];

const maxByStage = (
  legacyMax: number,
  devMax: number = legacyMax,
): Record<PolicyStage, number> => ({
  dev: devMax,
  production: legacyMax,
  local: legacyMax,
  test: legacyMax,
});

const EXPECTED: Record<
  PolicyId,
  {
    keyPrefix: string;
    scope: 'ip' | 'wallet';
    maxByStage: Record<PolicyStage, number>;
    windowMs: number;
  }
> = {
  WEATHER_IP: {
    keyPrefix: 'weather:ip:',
    scope: 'ip',
    maxByStage: maxByStage(10, 100),
    windowMs: 60000,
  },
  AUTH_NONCE_IP: {
    keyPrefix: 'nonce:',
    scope: 'ip',
    maxByStage: maxByStage(10, 100),
    windowMs: 60000,
  },
  AUTH_VERIFY_IP: {
    keyPrefix: 'auth:ip:',
    scope: 'ip',
    maxByStage: maxByStage(20, 100),
    windowMs: 60000,
  },
  AUTH_VERIFY_WALLET: {
    keyPrefix: 'auth:wallet:',
    scope: 'wallet',
    maxByStage: maxByStage(5),
    windowMs: 60000,
  },
  AUTH_STATUS_IP: {
    keyPrefix: 'auth:status:ip:',
    scope: 'ip',
    maxByStage: maxByStage(20, 100),
    windowMs: 60000,
  },
  AUTH_LOGOUT_IP: {
    keyPrefix: 'auth:logout:ip:',
    scope: 'ip',
    maxByStage: maxByStage(10, 100),
    windowMs: 60000,
  },
  SIGNATURE_IP: {
    keyPrefix: 'sig:ip:',
    scope: 'ip',
    maxByStage: maxByStage(20, 100),
    windowMs: 60000,
  },
  SIGNATURE_WALLET: {
    keyPrefix: 'sig:wallet:',
    scope: 'wallet',
    maxByStage: maxByStage(5),
    windowMs: 60000,
  },
  SIGNAL_CREATE_IP: {
    keyPrefix: 'signal:',
    scope: 'ip',
    maxByStage: maxByStage(10, 100),
    windowMs: 3600000,
  },
  SIGNAL_READ_IP: {
    keyPrefix: 'signal-read:',
    scope: 'ip',
    maxByStage: maxByStage(60, 100),
    windowMs: 60000,
  },
  ADMIN_SESSION_START_IP: {
    keyPrefix: 'admin:session-start:',
    scope: 'ip',
    maxByStage: maxByStage(20),
    windowMs: 60000,
  },
  ADMIN_SIGNALS_RESET_IP: {
    keyPrefix: 'admin:signals-reset:',
    scope: 'ip',
    maxByStage: maxByStage(20),
    windowMs: 60000,
  },
  CSP_REPORT_IP: {
    keyPrefix: 'csp:ip:',
    scope: 'ip',
    maxByStage: maxByStage(100),
    windowMs: 60000,
  },
  OG_OVERALL_IP: {
    keyPrefix: 'og:ip:',
    scope: 'ip',
    maxByStage: maxByStage(60),
    windowMs: 60000,
  },
  OG_GENERATION_IP: {
    keyPrefix: 'og:gen:ip:',
    scope: 'ip',
    maxByStage: maxByStage(20),
    windowMs: 60000,
  },
};

const DEV_CALIBRATED_POLICIES: PolicyId[] = [
  'WEATHER_IP',
  'AUTH_NONCE_IP',
  'AUTH_VERIFY_IP',
  'AUTH_STATUS_IP',
  'AUTH_LOGOUT_IP',
  'SIGNATURE_IP',
  'SIGNAL_CREATE_IP',
  'SIGNAL_READ_IP',
];

const EXPECTED_OPERATIONS: Record<
  PolicyId,
  (typeof POLICY_DEFINITIONS)[PolicyId]['routeOperation']
> = {
  WEATHER_IP: 'weather',
  AUTH_NONCE_IP: 'auth-nonce',
  AUTH_VERIFY_IP: 'auth-verify',
  AUTH_VERIFY_WALLET: 'auth-verify',
  AUTH_STATUS_IP: 'auth-status',
  AUTH_LOGOUT_IP: 'auth-logout',
  SIGNATURE_IP: 'signature',
  SIGNATURE_WALLET: 'signature',
  SIGNAL_CREATE_IP: 'signals-create',
  SIGNAL_READ_IP: 'signals-read',
  ADMIN_SESSION_START_IP: 'admin-session-start',
  ADMIN_SIGNALS_RESET_IP: 'admin-signals-reset',
  CSP_REPORT_IP: 'csp-report',
  OG_OVERALL_IP: 'og-overall',
  OG_GENERATION_IP: 'og-generation',
};

describe('stage-aware rate-limit policy registry (PR1B-RL2A)', () => {
  const ids = Object.keys(EXPECTED) as PolicyId[];
  const originalStage = process.env.STAGE;

  afterEach(() => {
    if (originalStage === undefined) delete process.env.STAGE;
    else process.env.STAGE = originalStage;
    mockCheckRateLimit.mockClear();
  });

  it('registers exactly the 16 known policies', () => {
    expect([...Object.keys(POLICY_DEFINITIONS)].sort()).toEqual([...ids].sort());
  });

  it.each(ids)('%s: keyPrefix + scope match the snapshot', (id) => {
    expect(POLICY_DEFINITIONS[id].keyPrefix).toBe(EXPECTED[id].keyPrefix);
    expect(POLICY_DEFINITIONS[id].scope).toBe(EXPECTED[id].scope);
    expect(POLICY_DEFINITIONS[id].routeOperation).toBe(EXPECTED_OPERATIONS[id]);
  });

  it('keeps every route-operation/kind pair unique across policy tiers', () => {
    const pairs = ids.map(
      (id) => `${POLICY_DEFINITIONS[id].routeOperation}/${POLICY_DEFINITIONS[id].scope}`,
    );
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it.each(ids)('%s: resolves the exact max/window on every stage', (id) => {
    for (const stage of STAGES) {
      expect(resolvePolicy(stage, id)).toEqual({
        max: EXPECTED[id].maxByStage[stage],
        windowMs: EXPECTED[id].windowMs,
      });
    }
  });

  it('keeps every production max at the legacy value', () => {
    expect(
      Object.fromEntries(ids.map((id) => [id, POLICY_DEFINITIONS[id].maxByStage.production])),
    ).toEqual({
      WEATHER_IP: 10,
      AUTH_NONCE_IP: 10,
      AUTH_VERIFY_IP: 20,
      AUTH_VERIFY_WALLET: 5,
      AUTH_STATUS_IP: 20,
      AUTH_LOGOUT_IP: 10,
      SIGNATURE_IP: 20,
      SIGNATURE_WALLET: 5,
      SIGNAL_CREATE_IP: 10,
      SIGNAL_READ_IP: 60,
      ADMIN_SESSION_START_IP: 20,
      ADMIN_SIGNALS_RESET_IP: 20,
      CSP_REPORT_IP: 100,
      OG_OVERALL_IP: 60,
      OG_GENERATION_IP: 20,
    });
  });

  it('changes exactly the eight experiment-facing dev IP policies', () => {
    const changed = ids.filter(
      (id) =>
        POLICY_DEFINITIONS[id].maxByStage.dev !== POLICY_DEFINITIONS[id].maxByStage.production,
    );
    expect(changed.sort()).toEqual([...DEV_CALIBRATED_POLICIES].sort());
    for (const id of DEV_CALIBRATED_POLICIES) {
      expect(POLICY_DEFINITIONS[id].scope).toBe('ip');
      expect(POLICY_DEFINITIONS[id].maxByStage.dev).toBe(100);
    }
  });

  it.each(['AUTH_VERIFY_WALLET', 'SIGNATURE_WALLET'] as const)(
    '%s remains 5/min on every stage',
    (id) => {
      for (const stage of STAGES) {
        expect(resolvePolicy(stage, id)).toEqual({ max: 5, windowMs: 60000 });
      }
    },
  );

  describe.each(['dev', 'production'] as const)('checkRateLimitPolicy under STAGE=%s', (stage) => {
    beforeEach(() => {
      process.env.STAGE = stage;
    });

    it.each(ids)('%s builds a hashed key and the expected store arguments', async (id) => {
      const subject =
        EXPECTED[id].scope === 'wallet'
          ? '0xABC0000000000000000000000000000000000000'
          : '203.0.113.7';
      const result = await checkRateLimitPolicy(id, subject);
      const stagePrefix = stage === 'dev' ? 'dev:' : '';
      expect(mockCheckRateLimit).toHaveBeenCalledWith(
        expect.stringMatching(
          new RegExp(`^${stagePrefix}v2:${EXPECTED[id].keyPrefix}[0-9a-f]{64}$`),
        ),
        EXPECTED[id].maxByStage[stage],
        EXPECTED[id].windowMs,
      );
      expect(result.rateLimitMetric).toEqual({
        stage,
        routeOperation: EXPECTED_OPERATIONS[id],
        kind: EXPECTED[id].scope,
      });
    });
  });

  describe('wallet normalization', () => {
    beforeEach(() => {
      process.env.STAGE = 'production';
    });

    it('lowercases a wallet subject so the JWT address keys consistently', async () => {
      await checkRateLimitPolicy('SIGNATURE_WALLET', '0xDeAdBeef00000000000000000000000000000000');
      await checkRateLimitPolicy('SIGNATURE_WALLET', '0xdeadbeef00000000000000000000000000000000');
      const [[mixedCase, max, windowMs], [lowerCase]] = mockCheckRateLimit.mock.calls;
      expect(mixedCase).toBe(lowerCase);
      expect([max, windowMs]).toEqual([5, 60000]);
    });
  });

  describe('resolveStage', () => {
    it('uses an explicit deployed stage regardless of NODE_ENV', () => {
      expect(resolveStage('dev', 'production')).toBe('dev');
      expect(resolveStage('production', 'test')).toBe('production');
    });

    it('allows an unset STAGE only for local development and tests', () => {
      expect(resolveStage(undefined, 'development')).toBe('local');
      expect(resolveStage(undefined, 'test')).toBe('test');
    });

    it.each(['', 'staging', 'prod', 'local', 'test'])(
      'rejects unsupported configured STAGE=%p',
      (stage) => {
        expect(() => resolveStage(stage, 'test')).toThrow('Unsupported rate-limit STAGE');
      },
    );

    it.each(['', 'production', 'preview'])(
      'rejects an unset STAGE in a deployed-like NODE_ENV=%p',
      (nodeEnv) => {
        expect(() => resolveStage(undefined, nodeEnv)).toThrow(
          'STAGE is required for a deployed rate-limit policy',
        );
      },
    );
  });
});
