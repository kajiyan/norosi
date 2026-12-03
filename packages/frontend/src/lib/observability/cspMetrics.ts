/**
 * Embedded Metric Format (EMF) emitters for CSP violation reports received at
 * `/api/csp-report`. Same `console.log(JSON.stringify(payload))` mechanism as
 * `emfMetrics.ts` — see that file's docblock for the AWS-side pickup.
 *
 * Phase 1 (Issue #137) is Report-Only mode. Phase 2 will add `enforce` to the
 * Mode dimension when prod promotes the header key.
 *
 * Server-only by reachability (callers are API routes), no `'server-only'`
 * marker for parity with `emfMetrics.ts`.
 *
 * Metric series design:
 *   - Dimensions are `[Stage, Mode]` only → 4 series total (2 stages × 2 modes).
 *     The SST alarm at `packages/infra/sst.config.ts` matches this exact key set;
 *     diverging from it leaves the alarm in INSUFFICIENT_DATA and silent.
 *   - `Directive`, `BlockedHostBucket`, `BlockedHost` are plain JSON fields so
 *     they don't drive metric cardinality (an attacker-controlled URL cannot
 *     explode CloudWatch's custom-metric bill). CloudWatch Logs Insights
 *     queries the fields for drill-down.
 *
 * Privacy: `BlockedHost` is the host portion only — path, query, fragment, and
 * userinfo are stripped inside `classifyBlockedUri`. Callers MAY pass the raw
 * `blocked-uri` from the browser report; the redaction happens here, not at
 * the call site, so a forgotten clamp at the call site cannot leak PII.
 */

const NAMESPACE = 'NOROSI/CSP';
const METRIC_NAME = 'CspViolation';

const KNOWN_DIRECTIVES = new Set([
  'default-src',
  'script-src',
  'script-src-elem',
  'script-src-attr',
  'style-src',
  'style-src-elem',
  'style-src-attr',
  'img-src',
  'font-src',
  'connect-src',
  'frame-src',
  'child-src',
  'frame-ancestors',
  'worker-src',
  'manifest-src',
  'media-src',
  'object-src',
  'base-uri',
  'form-action',
  'report-uri',
  'report-to',
  'trusted-types',
  'require-trusted-types-for',
  'upgrade-insecure-requests',
  'block-all-mixed-content',
  'sandbox',
]);

export type CspMode = 'report-only' | 'enforce';
const VALID_MODES = new Set<CspMode>(['report-only', 'enforce']);

export type CspBucket =
  | 'inline'
  | 'eval'
  | 'data'
  | 'blob'
  | 'wallet'
  | 'analytics'
  | 'rpc'
  | 'map'
  | 'thegraph'
  | 'forbidden'
  | 'external'
  | 'unknown';

const VALID_BUCKETS = new Set<CspBucket>([
  'inline',
  'eval',
  'data',
  'blob',
  'wallet',
  'analytics',
  'rpc',
  'map',
  'thegraph',
  'forbidden',
  'external',
  'unknown',
]);

const MAX_HOST_LEN = 256;

/**
 * Clamp browser-reported disposition to a closed set. Browsers send `report`
 * for Report-Only policies and `enforce` for enforcing ones; anything else is
 * either a future addition or a forged report. Default to `report-only` so a
 * malformed value doesn't poison the enforce-mode time series.
 */
export function classifyMode(raw: unknown): CspMode {
  return VALID_MODES.has(raw as CspMode) ? (raw as CspMode) : 'report-only';
}

export function classifyDirective(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const lower = raw.toLowerCase().slice(0, 64);
  return KNOWN_DIRECTIVES.has(lower) ? lower : 'unknown';
}

/**
 * Project the browser-reported `blocked-uri` into a bounded bucket label plus
 * an optional host. Path, query, fragment, and userinfo are dropped — only the
 * host survives, and even that is clamped to 256 chars. The bucket label set
 * is closed (13 values) so it cannot blow up CloudWatch cardinality.
 *
 * The `forbidden` bucket exists specifically so an Issue #61 boundary
 * violation (browser observed contacting Open-Meteo / GSI / OpenTopoData
 * directly) lights up immediately in Logs Insights rather than disappearing
 * into the `external` bucket.
 */
export function classifyBlockedUri(raw: unknown): { bucket: CspBucket; host?: string } {
  if (typeof raw !== 'string' || raw.length === 0) return { bucket: 'unknown' };
  // Safari and some legacy browsers report the bare CSP keyword token
  // (`"data"`, `"blob"`, `"inline"`, `"eval"`).
  if (raw === 'inline' || raw === 'eval' || raw === 'data' || raw === 'blob') {
    return { bucket: raw };
  }
  // Chromium / Firefox report `data:` / `data:image/png;base64,...` and
  // `blob:` / `blob:https://example/uuid` for data and blob URI violations.
  // Project to the keyword bucket WITHOUT URL-parsing the rest — the data:
  // payload can be hundreds of KB of base64 with raw user content, and the
  // blob: URL's inner origin doesn't add observability value over the bucket.
  // Without this, those reports would fall through into `unknown` because
  // `new URL('data:...').host` returns the empty string.
  if (raw.startsWith('data:')) return { bucket: 'data' };
  if (raw.startsWith('blob:')) return { bucket: 'blob' };
  let host: string;
  try {
    host = new URL(raw).host;
  } catch {
    return { bucket: 'unknown' };
  }
  if (!host) return { bucket: 'unknown' };
  const clamped = host.slice(0, MAX_HOST_LEN);
  if (/walletconnect|coinbase|web3modal|gemini/.test(host)) {
    return { bucket: 'wallet', host: clamped };
  }
  if (/googletagmanager|google-analytics|analytics\.google/.test(host)) {
    return { bucket: 'analytics', host: clamped };
  }
  if (/alchemy|polygon-rpc|polygon\.technology|infura/.test(host)) {
    return { bucket: 'rpc', host: clamped };
  }
  if (/openfreemap|cartocdn|openstreetmap/.test(host)) {
    return { bucket: 'map', host: clamped };
  }
  if (/thegraph/.test(host)) return { bucket: 'thegraph', host: clamped };
  if (/open-meteo|cyberjapandata2\.gsi|opentopodata/.test(host)) {
    return { bucket: 'forbidden', host: clamped };
  }
  return { bucket: 'external', host: clamped };
}

function emitCspMetricRaw(args: {
  mode: CspMode;
  directive: string;
  bucket: CspBucket;
  host?: string;
}): void {
  const stage = process.env.STAGE ?? 'unknown';
  const payload = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          Dimensions: [['Stage', 'Mode']],
          Metrics: [{ Name: METRIC_NAME, Unit: 'Count' }],
        },
      ],
    },
    Stage: stage,
    Mode: args.mode,
    Directive: args.directive,
    BlockedHostBucket: args.bucket,
    ...(args.host ? { BlockedHost: args.host } : {}),
    [METRIC_NAME]: 1,
    level: 'warn',
  };
  console.log(JSON.stringify(payload));
}

/**
 * Emit a single CSP violation observed from a browser-supplied report. Caller
 * passes the raw `blocked-uri` value as `blockedUri` — `classifyBlockedUri`
 * applies the host-only projection here, so callers cannot accidentally leak
 * a full URL (with query / fragment / userinfo) into the metric stream.
 */
export function emitCspViolation(fields: {
  mode: string;
  directive: string;
  blockedUri: string;
}): void {
  const safeMode = classifyMode(fields.mode);
  const safeDirective = classifyDirective(fields.directive);
  const { bucket, host } = classifyBlockedUri(fields.blockedUri);
  emitCspMetricRaw({ mode: safeMode, directive: safeDirective, bucket, host });
}

export { VALID_BUCKETS, VALID_MODES, KNOWN_DIRECTIVES };
