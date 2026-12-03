import { createHmac, hkdfSync } from 'crypto';
import { checkRateLimit } from './index';
import type { RateLimitResult } from '@/lib/stores';
import { jwtSecretSchema } from '@/lib/config/envFieldSchemas';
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
  /** Bucket key prefix; the subject's keyed hash (never the raw IP or wallet) follows it. */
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
 * Store key format version. v1 (until 2026-10) appended the raw IP or wallet address; v2
 * appends a keyed hash, so the store never receives the raw identifier. The version sits
 * before the policy prefix, so no v2 key can equal a v1 key.
 */
const SUBJECT_KEY_VERSION = 'v2';

/** HKDF info for the subject key; no other key in NOROSI is derived with it. */
const SUBJECT_KEY_INFO = 'norosi-rate-limit-subject-v2';

/**
 * The secret key for subject hashes: HKDF-SHA256 from JWT_SECRET with its own info label,
 * so it never equals the JWT signing key or the nonce key. Every instance derives the same
 * key, so one subject shares one counter across instances. Throws (with no secret detail)
 * when JWT_SECRET is missing or weak; there is no fallback key.
 */
function subjectKey(): Buffer {
  const secret = jwtSecretSchema.safeParse(process.env.JWT_SECRET);
  if (!secret.success) throw new Error('Rate-limit subject key is not configured');
  return Buffer.from(hkdfSync('sha256', secret.data, '', SUBJECT_KEY_INFO, 32));
}

/**
 * HMAC-SHA256 of the subject, bound to the stage and policy so the same IP or wallet gives
 * unrelated values across policies and stages.
 */
function hashSubject(stage: PolicyStage, policyId: PolicyId, subject: string): string {
  return createHmac('sha256', subjectKey())
    .update(`${stage}\0${policyId}\0${subject}`)
    .digest('hex');
}

/**
 * The store key for a subject under a policy: `v2:<prefix><hmac>`, with `dev:` in front on
 * the dev stage so its counters cannot mix with production in the currently shared Redis
 * database. Wallet addresses are lowercased first, so the JWT address always keys
 * consistently. Throws when the hash key is unavailable.
 */
export function rateLimitStoreKey(
  policyId: PolicyId,
  subject: string,
  stage: PolicyStage = resolveStage(process.env.STAGE, process.env.NODE_ENV),
): string {
  const def = POLICY_DEFINITIONS[policyId];
  const normalizedSubject = def.scope === 'wallet' ? subject.toLowerCase() : subject;
  const hashed = hashSubject(stage, policyId, normalizedSubject);
  return `${stage === 'dev' ? 'dev:' : ''}${SUBJECT_KEY_VERSION}:${def.keyPrefix}${hashed}`;
}

/**
 * Check a policy for a subject, counted under its keyed hash (see `rateLimitStoreKey`). If
 * the hash key is unavailable the request is blocked like a store outage, never counted
 * under the raw subject. The returned closed metadata contains no subject or store key;
 * `rateLimitErrorResponse` uses it for safe blocked-response telemetry.
 */
export async function checkRateLimitPolicy(
  policyId: PolicyId,
  subject: string,
): Promise<PolicyRateLimitResult> {
  const def = POLICY_DEFINITIONS[policyId];
  const stage = resolveStage(process.env.STAGE, process.env.NODE_ENV);
  const rateLimitMetric = { stage, routeOperation: def.routeOperation, kind: def.scope };

  let key: string;
  try {
    key = rateLimitStoreKey(policyId, subject, stage);
  } catch {
    // Fail closed (Issue #60), as for a store outage: no raw subject, no fixed key.
    console.error('[NOROSI] Rate limit subject key unavailable; request blocked');
    return {
      allowed: false,
      remaining: 0,
      retryAfter: 60,
      reason: 'store-unavailable',
      rateLimitMetric,
    };
  }

  const { max, windowMs } = resolvePolicy(stage, policyId);
  const result = await checkRateLimit(key, max, windowMs);
  return { ...result, rateLimitMetric };
}
