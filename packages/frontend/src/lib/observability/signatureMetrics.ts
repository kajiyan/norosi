/**
 * Embedded Metric Format (EMF) emitters for `/api/signature` (Issue #153 Phase 4).
 *
 * Same `console.log(JSON.stringify(payload))` mechanism as `emfMetrics.ts` /
 * `cspMetrics.ts` — in Lambda a single console.log of an EMF payload is enough
 * for CloudWatch to extract a custom metric (no PutMetricData, no IAM grant,
 * zero added latency). See `emfMetrics.ts` for the AWS-side pickup.
 *
 * Namespace `NOROSI/Signature`. FOUR metrics, two dimension shapes:
 *   - `WarmKeyMismatch403`  Dimensions `[['Stage']]`          — security-critical:
 *       the address from `SIGNER_PRIVATE_KEY` no longer equals the on-chain
 *       `authorizedSigner()` (every mint 403s). **PROD-ALARMED (page).**
 *   - `SignerVerifyOk`      Dimensions `[['Stage']]`          — the signer
 *       verification ran and passed. Ongoing positive-liveness counter (the
 *       positive half of the #155 removal gate; the pre-#151 owner() fallback
 *       shim + its `SignerOwnerFallback` metric were removed in #155).
 *   - `LookupUnavailable503` Dimensions `[['Stage']]`         — a mint refused
 *       because the weather or the elevation could not be fetched (PR #440: no
 *       stand-in is signed any more, so an Open-Meteo / GSI outage shows up only
 *       as failed mints). **PROD-ALARMED (notify).**
 *   - `SignatureReject`     Dimensions `[['Stage','Reason']]` — every routine
 *       non-rate-limit reject (401 / 403 / 400). NOT alarmed; Logs-Insights
 *       forensics only. Rate-limit 429/503 impact belongs to `NOROSI/RateLimit`.
 *
 * NOTE the single-key `[['Stage']]` dimension set is a NEW shape in this repo
 * (cspMetrics uses `[['Stage','Mode']]`, emfMetrics `[['Stage','Operation']]`).
 * Each prod alarm MUST specify `dimensions: { Stage: 'production' }` with NO
 * second key, or it sits silent in INSUFFICIENT_DATA — the unit tests assert
 * both shapes.
 *
 * Cardinality discipline (mirrors `cspMetrics.ts`): only `Stage` (+ `Reason`,
 * a closed 3-value set) are Dimensions. `requestId` is a PLAIN JSON FIELD,
 * never a Dimension — an unbounded id must not drive CloudWatch's custom-metric
 * bill. NEVER add wallet / IP / raw-reason to a Dimensions tuple.
 *
 * Server-only by reachability (the sole caller is the `/api/signature` route),
 * no `'server-only'` marker for parity with `emfMetrics.ts` / `cspMetrics.ts`.
 */

const NAMESPACE = 'NOROSI/Signature';

/** Closed set of non-rate-limit benign rejects → the `Reason` dimension. */
export type SignatureRejectReason = 'auth' | 'validation' | 'address-mismatch';

const VALID_REJECT_REASONS = new Set<SignatureRejectReason>([
  'auth',
  'validation',
  'address-mismatch',
]);

/**
 * Clamp an arbitrary reason to the closed set. Defaults to `validation` (a
 * benign, NON-alarmed label) so a caller typo can never fail-open into a
 * security-relevant series. The alarmed metrics are separate metric NAMES, so
 * this clamp only guards the forensic `SignatureReject` series cardinality.
 */
function classifyRejectReason(raw: SignatureRejectReason): SignatureRejectReason {
  return VALID_REJECT_REASONS.has(raw) ? raw : 'validation';
}

/**
 * Shared emitter for the three single-dimension (`[['Stage']]`) Count metrics.
 * Kept intra-module (NOT the cross-file `emfPayload` helper deferred to #153
 * Phase 4 P3) so this file has one copy of the `_aws` boilerplate, not two.
 */
function emitStageCount(
  metricName: string,
  level: 'error' | 'warn' | 'info',
  requestId: string,
): void {
  const stage = process.env.STAGE ?? 'unknown';
  const payload = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [['Stage']],
          Metrics: [{ Name: metricName, Unit: 'Count' }],
        },
      ],
    },
    Stage: stage,
    [metricName]: 1,
    requestId,
    level,
  };
  console.log(JSON.stringify(payload));
}

/**
 * Emit the **security-critical** warm-key mismatch (HTTP 403): the address
 * derived from `SIGNER_PRIVATE_KEY` no longer equals the on-chain
 * `authorizedSigner()`. A DISTINCT metric NAME (not a `Category` dimension
 * value) so the prod alarm targets only this series — a benign-reject
 * classification slip can never leak into the alarmed series at `threshold ≥ 1`.
 */
export function emitWarmKeyMismatch403(meta: { requestId: string }): void {
  emitStageCount('WarmKeyMismatch403', 'error', meta.requestId);
}

/**
 * Emit a mint refused (HTTP 503, nothing signed) because the weather or the elevation could not be
 * fetched — before the lookups (the weather breaker is open and the cell has no fresh answer) or
 * after them, including lookups the route's budget cut short (a hung provider). Not for the 503
 * sent before the lookups when too little of the budget is left: that is the server's slowness.
 */
export function emitLookupUnavailable503(meta: { requestId: string }): void {
  emitStageCount('LookupUnavailable503', 'warn', meta.requestId);
}

/**
 * Emit when signer verification RAN and PASSED (`authorizedSigner()` ===
 * derived signer). Ongoing positive-liveness counter proving the verification
 * branch executes (the positive half of the #155 removal gate; the owner()
 * fallback shim was removed in #155).
 */
export function emitSignerVerifyOk(meta: { requestId: string }): void {
  emitStageCount('SignerVerifyOk', 'info', meta.requestId);
}

/**
 * Emit a routine non-rate-limit reject (401 / 403 / 400). NOT alarmed —
 * forensic drill-down only (Logs Insights by `Reason` / `requestId`).
 * HTTP 429/503 impact is owned by `NOROSI/RateLimit`.
 */
export function emitSignatureReject(
  reason: SignatureRejectReason,
  meta: { requestId: string },
): void {
  const stage = process.env.STAGE ?? 'unknown';
  const safeReason = classifyRejectReason(reason);
  const payload = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [['Stage', 'Reason']],
          Metrics: [{ Name: 'SignatureReject', Unit: 'Count' }],
        },
      ],
    },
    Stage: stage,
    Reason: safeReason,
    SignatureReject: 1,
    requestId: meta.requestId,
    level: 'warn',
  };
  console.log(JSON.stringify(payload));
}

export { VALID_REJECT_REASONS };
