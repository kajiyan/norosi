# Rate limiting

Shared-store rate limiter used by every authenticated and quota-bearing
API route (`app/api/auth/*`, `app/api/signature`, `app/api/signals`,
`app/api/weather`).

## Backends

Backend selection is driven by env vars at process start
([`lib/stores/index.ts`](../stores/index.ts)):

| Backend | When selected                                | Persistence              |
| ------- | -------------------------------------------- | ------------------------ |
| Upstash | `UPSTASH_REDIS_REST_URL` + `_TOKEN` both set | Shared across all Lambda |
| Memory  | otherwise (local dev only)                   | Per-process              |

**In production the Upstash backend is mandatory** (Issue #60). If
`NODE_ENV=production` and either env var is missing, the factory throws
on the first call from `getRateLimitStore` / `getNonceConsumeStore` so
Lambda init fails loudly rather than degrading to a per-instance
in-memory store that would let SIWE nonces replay across cold starts.

## Fail-closed contract

[`checkRateLimit()`](./index.ts) catches errors from the underlying store
and returns

```ts
{ allowed: false, remaining: 0, retryAfter: 60, reason: 'store-unavailable' }
```

so the request **is refused** while the store is down. The
[`rateLimitErrorResponse()`](./response.ts) helper maps the result to
HTTP status:

| Result                                        | HTTP | Error code (in body)  |
| --------------------------------------------- | ---- | --------------------- |
| `allowed: false, reason: 'limit-exceeded'`    | 429  | `RATE_LIMIT_EXCEEDED` |
| `allowed: false, reason: 'store-unavailable'` | 503  | `SERVICE_UNAVAILABLE` |

Clients see 503 when the limiter is unavailable — they should retry
after the `Retry-After` header (default 60s) rather than treat it as
their own over-limit.

This is a deliberate fail-closed policy (Issue #60). During the brief
window an Upstash outage degrades the service we prefer 503 errors to
serving requests with no rate limiting in effect.

`RateLimitResult` is a discriminated union: allowed results contain only
`remaining`; blocked results require `remaining: 0`, a positive
`retryAfter`, and one of the two closed reasons above. The Upstash fixed
window uses `PEXPIRE`/`PTTL`, keeps millisecond precision, repairs a
missing expiry inside the Lua operation, and validates the exact EVAL
tuple before trusting it. Malformed count/PTTL data throws into the same
fail-closed 503 path. Memory and Upstash both reset at the exact window
boundary; a legitimate `PTTL=0` maps to `Retry-After: 1`, never a fresh
full-window delay.

## Trusted client IP

[`getClientId()`](./index.ts) reads the request header named by the
`TRUST_PROXY_HEADER` env var. SST injects
`TRUST_PROXY_HEADER=cloudfront-viewer-address` in dev and production
(both stages live behind CloudFront, which writes that header itself —
end users cannot influence it).

If `TRUST_PROXY_HEADER` is set but the named header is missing on a
request, `getClientId()` returns the literal string
`'untrusted-no-header'`, putting every such request into a single
rate-limit bucket. That fail-safe makes header stripping useless as a
bypass.

When `TRUST_PROXY_HEADER` is unset (local development), the function
falls back to the legacy detection chain
(`x-forwarded-for[0]` → `x-real-ip` → `127.0.0.1` in dev).

An allowlist (`cloudfront-viewer-address`, `cf-connecting-ip`,
`x-real-ip`) guards typos: any other value falls back to the legacy
chain with a `console.warn` rather than locking the deploy out of rate
limiting.

## Observability

When the catch fires, [`emitSharedStoreFailure()`](../observability/emfMetrics.ts)
prints a CloudWatch Embedded Metric Format (EMF) line. CloudWatch auto-
extracts a counter from that single log event — no `PutMetricData` call,
no extra IAM grant.

- **Namespace**: `NOROSI/SharedStore`
- **Metric**: `SharedStoreFailure` (Count)
- **Dimensions**: `Stage` (`dev` | `production`) × `Operation`
  (`rate-limit-check` | `nonce-consume`)

A matching `aws.cloudwatch.MetricAlarm` in
[`packages/infra/sst.config.ts`](../../../../infra/sst.config.ts) fires on
`Sum >= 3` over 5 minutes (production only) and publishes to the
`NorosiAlerts` SNS topic — see [DEPLOYMENT.md](../../../../infra/DEPLOYMENT.md#observability)
for the email setup.

### CloudWatch Logs Insights query

To audit recent shared-store failures without waiting for an alarm:

```
fields @timestamp, Stage, Operation, failureClass
| filter SharedStoreFailure = 1
| sort @timestamp desc
| limit 50
```

Raw store errors, URLs, IPs, wallet addresses, and Redis keys are deliberately
absent from this event.

Every typed policy that actually returns a blocked response also emits one
closed route-impact event:

- **Namespace**: `NOROSI/RateLimit`
- **Metrics**: `RateLimitExceeded` for HTTP 429 and
  `RateLimitStoreUnavailable` for a limiter-store HTTP 503
- **Dimensions**: `Stage` × `RouteOperation` × `Kind` (`ip` | `wallet`)
- **Plain field**: application `requestId` (never a dimension)

The event contains no bucket subject, raw IP, wallet address, Redis key,
coordinates, or raw error. An allowed result emits no event. A limiter-store
503 emits both this route-impact metric and the existing
`NOROSI/SharedStore/SharedStoreFailure` root-cause metric.

Use these queries to measure blocked dev traffic and inspect individual
requests:

```
fields Stage, RouteOperation, Kind
| filter Stage = "dev" and RateLimitExceeded = 1
| stats count(*) as blocked429 by RouteOperation, Kind
| sort blocked429 desc
```

```
fields @timestamp, RouteOperation, Kind, requestId
| filter Stage = "dev" and RateLimitExceeded = 1
| sort @timestamp desc
```

For limiter-store 503 impact, replace `RateLimitExceeded = 1` with
`RateLimitStoreUnavailable = 1`. To correlate all application log events for
one response:

```
fields @timestamp, @message
| filter requestId = "<application-request-id>"
| sort @timestamp asc
```

This UUID is the application's `X-Request-Id`, not CloudFront's
`x-edge-request-id`. Do not investigate by raw IP or wallet address.

## Operator runbook — `SharedStoreFailure-*` alarm fires (503 spike)

Symptom: client/HTTP observations or the route-impact EMF stream show 503s on
rate-limited routes, or the `SharedStoreFailure-rate-limit-check` /
`-nonce-consume` alarm transitions to ALARM. Do not assume CloudFront standard
access logs exist; use them only after their deployment and retention have
been verified separately.

1. **Check Upstash status**: [https://status.upstash.com](https://status.upstash.com)
   and the database in the Upstash console (region: ap-northeast-1).
2. **Resolve DNS** from a Lambda-equivalent network:
   `dig +short <upstash-host>`. If NXDOMAIN, the database was archived
   (Free-tier auto-archive after 14 days of inactivity — see
   DEPLOYMENT.md's Upstash row).
3. **Restore quickly** if a long outage is expected:
   - Restore the archived database from Upstash console snapshot, OR
   - Provision a new database, update `UPSTASH_REDIS_REST_URL` /
     `UPSTASH_REDIS_REST_TOKEN` in `packages/infra/.env` _and_ in the
     GitHub `dev` / `production` environment secrets, then
     `pnpm run deploy:dev` or `deploy:prod`.
4. **If degradation is short**: the alarm self-resolves once
   `SharedStoreFailure` drops to zero for 5 evaluation periods —
   `okActions` re-publishes a recovery email and 503s stop within
   ~60 seconds of Upstash recovering.

## Edge runtime warning

`checkRateLimit()` and `verifyAndConsumeHmacNonce()` are Node-runtime only
(the latter imports `crypto`). If a future route handler moves either to
Edge, the EMF log line ends up in `us-east-1` Lambda@Edge log groups
regardless of the primary region — the CloudWatch alarm defined in
`sst.config.ts` (ap-northeast-1) would stop firing. Keep these paths on
the Node runtime.

## Related

- [Issue #60](https://github.com/kajiyan/Geo-relational_NFT/issues/60) — fail-closed migration (this doc)
- [Issue #62](https://github.com/kajiyan/Geo-relational_NFT/issues/62) — observability (PR #114)
- [PR #107](https://github.com/kajiyan/Geo-relational_NFT/pull/107) — `nonce-consume` fail-closed
