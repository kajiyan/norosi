/**
 * Embedded Metric Format (EMF) emitters for CloudWatch.
 *
 * In Lambda, a single `console.log(JSON.stringify(emfPayload))` is enough for
 * CloudWatch to extract a custom metric from the log event — no PutMetricData
 * call, no IAM grants. See:
 *   https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html
 *
 * Server-only. Do not import from client components; the calling sites
 * (`lib/rateLimit/index.ts`, `lib/auth/hmacNonce.ts`) are already server-only
 * paths so there is no `'server-only'` marker here, but the file should never
 * be reachable from the browser bundle.
 */

export type SharedStoreOperation = 'rate-limit-check' | 'nonce-consume';
type ObservableStage = 'dev' | 'production' | 'local' | 'test' | 'unknown';

const NAMESPACE = 'NOROSI/SharedStore';
const METRIC_NAME = 'SharedStoreFailure';

function resolveObservableStage(raw: string | undefined): ObservableStage {
  return raw === 'dev' || raw === 'production' || raw === 'local' || raw === 'test'
    ? raw
    : 'unknown';
}

/**
 * Emit a `SharedStoreFailure` count of 1 to CloudWatch when the shared store
 * (Upstash Redis) call raises. Dimensions are `Stage` and `Operation`, keeping
 * the active series count bounded at `len(stages) * len(operations)`.
 * The raw error is intentionally ignored because SDK messages may contain a
 * Redis endpoint, credential-bearing URL, key, or request data.
 *
 * Fire-and-forget: synchronous `console.log`, no await, no rethrow.
 */
export function emitSharedStoreFailure(operation: SharedStoreOperation, _error: unknown): void {
  // Preserve the existing call signature while deliberately discarding raw store details.
  void _error;
  const stage = resolveObservableStage(process.env.STAGE);

  const payload = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [['Stage', 'Operation']],
          Metrics: [{ Name: METRIC_NAME, Unit: 'Count' }],
        },
      ],
    },
    Stage: stage,
    Operation: operation,
    [METRIC_NAME]: 1,
    failureClass: 'store-operation-failed',
    level: 'error',
  };

  console.log(JSON.stringify(payload));
}

export type ElevationProxyMode = 'default' | 'ar';

const ELEVATION_NAMESPACE = 'NOROSI/Elevation';
const ELEVATION_METRIC_NAME = 'ElevationProxyFailure';

/**
 * Emit an `ElevationProxyFailure` count of 1 to CloudWatch when the
 * `/api/elevation` proxy exhausts all upstream sources (GSI + Open-Meteo) in
 * default mode. AR mode never emits this — its `{1.6, 'default'}` fallback is
 * intentional UX, not an outage.
 *
 * Dimensions: `Stage` and `Mode` only. We deliberately exclude the H3 r11
 * cell id even though it would aid post-hoc debugging — it is a coarse user
 * location identifier (~50m) and the privacy goal of Issue #61 is to avoid
 * server-side location logging beyond what's strictly necessary. Active
 * series count stays bounded at `len(stages) * 2`.
 *
 * Fire-and-forget: synchronous `console.log`, no await, no rethrow.
 */
export function emitElevationProxyFailure(mode: ElevationProxyMode, error: unknown): void {
  const stage = process.env.STAGE ?? 'unknown';
  const errorName = error instanceof Error ? error.constructor.name : 'Unknown';
  const errorMessage = error instanceof Error ? error.message : String(error);

  const payload = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: ELEVATION_NAMESPACE,
          Dimensions: [['Stage', 'Mode']],
          Metrics: [{ Name: ELEVATION_METRIC_NAME, Unit: 'Count' }],
        },
      ],
    },
    Stage: stage,
    Mode: mode,
    [ELEVATION_METRIC_NAME]: 1,
    errorName,
    errorMessage,
    level: 'error',
  };

  console.log(JSON.stringify(payload));
}
