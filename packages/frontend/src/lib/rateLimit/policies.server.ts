import { checkRateLimit } from './index';
import type { RateLimitResult } from '@/lib/stores';
import type {
  RateLimitMetricContext,
  RateLimitRouteOperation,
} from '@/lib/observability/rateLimitMetrics';

/**
 * Typed central rate-limit policy registry.
 *
 * Before this, every route inline-called `checkRateLimit(key, max, windowMs)` with literal
 * numbers and hand-built key strings. This module is the single source of truth for every
 * rate-limited bucket: its key prefix, subject scope (IP vs wallet), window, and per-stage max.
 *
 * Production, local, and test retain the pre-registry limits. The dev stage uses explicit
 * calibration limits for the shared-NAT venue test. Dev keys receive a namespace so their
 * counters cannot collide with the legacy production counters while the two stages still
 * share one Redis database. A namespace does not isolate Redis command/storage capacity, so
 * shared-database calibration is allowed only through the operator-confirmed, retry-free,
 * 50-client-capped staging runner after provider headroom has been checked. Unbounded/ad-hoc
 * load still requires a dedicated database.
 */

export type PolicyStage = 'dev' | 'production' | 'local' | 'test';
export type PolicyScope = 'ip' | 'wallet';

export interface PolicyDefinition {
  /** Bucket key prefix; the subject (IP or wallet) is appended verbatim. */
  keyPrefix: string;
  scope: PolicyScope;
  /** Closed operation label used by rate-limit observability. */
  routeOperation: RateLimitRouteOperation;
  windowMs: number;
  maxByStage: Record<PolicyStage, number>;
}

function uniform(max: number): Record<PolicyStage, number> {
  return { dev: max, production: max, local: max, test: max };
}

/**
 * Change only the dev calibration limit. Production, local, and test deliberately preserve
 * the legacy value so a staging-capacity change can never relax the public deployment.
 */
function withDevMax(legacyMax: number, devMax: number): Record<PolicyStage, number> {
  return { dev: devMax, production: legacyMax, local: legacyMax, test: legacyMax };
}

export const POLICY_DEFINITIONS = {
  WEATHER_IP: {
    keyPrefix: 'weather:ip:',
    scope: 'ip',
    routeOperation: 'weather',
    windowMs: 60000,
    maxByStage: withDevMax(10, 100),
  },
  ELEVATION_IP: {
    keyPrefix: 'elev:ip:',
    scope: 'ip',
    routeOperation: 'elevation',
    windowMs: 60000,
    maxByStage: uniform(30),
  },
  AUTH_NONCE_IP: {
    keyPrefix: 'nonce:',
    scope: 'ip',
    routeOperation: 'auth-nonce',
    windowMs: 60000,
    maxByStage: withDevMax(10, 100),
  },
  AUTH_VERIFY_IP: {
    keyPrefix: 'auth:ip:',
    scope: 'ip',
    routeOperation: 'auth-verify',
    windowMs: 60000,
    maxByStage: withDevMax(20, 100),
  },
  AUTH_VERIFY_WALLET: {
    keyPrefix: 'auth:wallet:',
    scope: 'wallet',
    routeOperation: 'auth-verify',
    windowMs: 60000,
    maxByStage: uniform(5),
  },
  AUTH_STATUS_IP: {
    keyPrefix: 'auth:status:ip:',
    scope: 'ip',
    routeOperation: 'auth-status',
    windowMs: 60000,
    maxByStage: withDevMax(20, 100),
  },
  AUTH_LOGOUT_IP: {
    keyPrefix: 'auth:logout:ip:',
    scope: 'ip',
    routeOperation: 'auth-logout',
    windowMs: 60000,
    maxByStage: withDevMax(10, 100),
  },
  SIGNATURE_IP: {
    keyPrefix: 'sig:ip:',
    scope: 'ip',
    routeOperation: 'signature',
    windowMs: 60000,
    maxByStage: withDevMax(20, 100),
  },
  SIGNATURE_WALLET: {
    keyPrefix: 'sig:wallet:',
    scope: 'wallet',
    routeOperation: 'signature',
    windowMs: 60000,
    maxByStage: uniform(5),
  },
  // Signals create is per-HOUR (3600000 ms), not per-minute.
  SIGNAL_CREATE_IP: {
    keyPrefix: 'signal:',
    scope: 'ip',
    routeOperation: 'signals-create',
    windowMs: 3600000,
    maxByStage: withDevMax(10, 100),
  },
  SIGNAL_READ_IP: {
    keyPrefix: 'signal-read:',
    scope: 'ip',
    routeOperation: 'signals-read',
    windowMs: 60000,
    maxByStage: withDevMax(60, 100),
  },
  ADMIN_SESSION_START_IP: {
    keyPrefix: 'admin:session-start:',
    scope: 'ip',
    routeOperation: 'admin-session-start',
    windowMs: 60000,
    maxByStage: uniform(20),
  },
  ADMIN_SIGNALS_RESET_IP: {
    keyPrefix: 'admin:signals-reset:',
    scope: 'ip',
    routeOperation: 'admin-signals-reset',
    windowMs: 60000,
    maxByStage: uniform(20),
  },
  CSP_REPORT_IP: {
    keyPrefix: 'csp:ip:',
    scope: 'ip',
    routeOperation: 'csp-report',
    windowMs: 60000,
    maxByStage: uniform(100),
  },
  OG_OVERALL_IP: {
    keyPrefix: 'og:ip:',
    scope: 'ip',
    routeOperation: 'og-overall',
    windowMs: 60000,
    maxByStage: uniform(60),
  },
  OG_GENERATION_IP: {
    keyPrefix: 'og:gen:ip:',
    scope: 'ip',
    routeOperation: 'og-generation',
    windowMs: 60000,
    maxByStage: uniform(20),
  },
} satisfies Record<string, PolicyDefinition>;

export type PolicyId = keyof typeof POLICY_DEFINITIONS;

export type PolicyRateLimitResult = RateLimitResult & {
  rateLimitMetric: RateLimitMetricContext;
};

/**
 * API routes intentionally NOT rate-limited. `/api/config` is a small, cacheable, read-only
 * config endpoint (Issue #323 Phase 2); documented here so the registry is the single place
 * that reasons about coverage.
 */
export const RATE_LIMIT_EXEMPT_ROUTES = ['/api/config'] as const;

/**
 * Resolve the deploy stage for limit selection. A configured STAGE is authoritative and only
 * deployed stages are accepted. STAGE may be absent only in local development and tests;
 * production-like runtimes fail closed instead of silently inheriting the dev calibration.
 */
export function resolveStage(stage: string | undefined, nodeEnv: string | undefined): PolicyStage {
  if (stage !== undefined) {
    if (stage === 'production' || stage === 'dev') return stage;
    throw new Error(`Unsupported rate-limit STAGE: ${stage || '(empty)'}`);
  }
  if (nodeEnv === 'test') return 'test';
  if (nodeEnv === 'development') return 'local';
  throw new Error('STAGE is required for a deployed rate-limit policy');
}

export function resolvePolicy(
  stage: PolicyStage,
  policyId: PolicyId,
): { max: number; windowMs: number } {
  const def = POLICY_DEFINITIONS[policyId];
  return { max: def.maxByStage[stage], windowMs: def.windowMs };
}

/**
 * Check a policy for a subject. Production/local/test retain the legacy key exactly, preserving
 * active production counters. Dev prefixes every policy key with `dev:` so its counters cannot
 * mix with production in the currently shared Redis database. Wallet subjects are lowercased
 * so the JWT address always keys consistently. The returned closed metadata contains no
 * subject or store key; `rateLimitErrorResponse` uses it for safe blocked-response telemetry.
 */
export async function checkRateLimitPolicy(
  policyId: PolicyId,
  subject: string,
): Promise<PolicyRateLimitResult> {
  const def = POLICY_DEFINITIONS[policyId];
  const stage = resolveStage(process.env.STAGE, process.env.NODE_ENV);
  const normalizedSubject = def.scope === 'wallet' ? subject.toLowerCase() : subject;
  const legacyKey = `${def.keyPrefix}${normalizedSubject}`;
  const key = stage === 'dev' ? `dev:${legacyKey}` : legacyKey;
  const { max, windowMs } = resolvePolicy(stage, policyId);
  const result = await checkRateLimit(key, max, windowMs);
  return {
    ...result,
    rateLimitMetric: {
      stage,
      routeOperation: def.routeOperation,
      kind: def.scope,
    },
  };
}
