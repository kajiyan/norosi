/**
 * Closed, low-cardinality rate-limit impact metrics.
 *
 * `requestId` is deliberately a plain log field, never a CloudWatch dimension.
 * Subjects (IP / wallet), Redis keys, coordinates, and raw errors are not accepted
 * by this API, so callers cannot accidentally publish them.
 */

export type RateLimitRouteOperation =
  | 'weather'
  | 'elevation'
  | 'auth-nonce'
  | 'auth-verify'
  | 'auth-status'
  | 'auth-logout'
  | 'signature'
  | 'signals-create'
  | 'signals-read'
  | 'admin-session-start'
  | 'admin-signals-reset'
  | 'csp-report'
  | 'og-overall'
  | 'og-generation';

export type RateLimitKind = 'ip' | 'wallet';
export type RateLimitBlockedOutcome = 'limit-exceeded' | 'store-unavailable';

export interface RateLimitMetricContext {
  stage: 'dev' | 'production' | 'local' | 'test';
  routeOperation: RateLimitRouteOperation;
  kind: RateLimitKind;
}

const NAMESPACE = 'NOROSI/RateLimit';

/**
 * Emit exactly one route-impact metric for an HTTP 429 or rate-limit-store 503.
 *
 * Store failures also retain the existing `NOROSI/SharedStore` root-cause metric.
 * The two streams answer different questions: which dependency failed, and which
 * route returned a blocked response.
 */
export function emitRateLimitBlocked(
  outcome: RateLimitBlockedOutcome,
  context: RateLimitMetricContext,
  requestId: string,
): void {
  const metricName =
    outcome === 'store-unavailable' ? 'RateLimitStoreUnavailable' : 'RateLimitExceeded';
  const payload = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [['Stage', 'RouteOperation', 'Kind']],
          Metrics: [{ Name: metricName, Unit: 'Count' }],
        },
      ],
    },
    Stage: context.stage,
    RouteOperation: context.routeOperation,
    Kind: context.kind,
    [metricName]: 1,
    requestId,
    level: outcome === 'store-unavailable' ? 'error' : 'warn',
  };

  console.log(JSON.stringify(payload));
}
