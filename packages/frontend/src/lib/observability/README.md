# Incident lookup runbook (PR1B-2)

How to go from a user-reported **incident ID** to the server-side evidence for
that exact request. Written for venue/experiment operations where the only
artifact is a screenshot or a copied ID.

## What the incident ID is

Error surfaces (mint error dialog, read-service retry banners) show a copyable
line:

- `Server incident ID: <uuid>` — the application's per-request `requestId`,
  minted once at route entry and reused across the response body, log lines,
  and EMF metric records. **This ID exists in CloudWatch.**
- `Client incident ID: <uuid>` — minted in the browser because the server
  response carried no usable `requestId` (network failure, truncated body,
  CDN error page). **This ID does NOT exist in server logs** — it only proves
  two user reports refer to the same client-side failure.

Precedence when parsing a failed response: `X-Request-Id` header → body
`requestId` → client-minted (see `lib/api/retryIssue.ts` and
`readResponseIncident` in `hooks/useMintingLogic.ts`).

## Looking up a Server incident ID

Log group (stg): `/aws/lambda/norosi-dev-NorosiWebServerApnortheast1Function-*`.

CloudWatch Logs Insights (requires `logs:StartQuery` / `logs:GetQueryResults`).
Use the substring form first — it matches BOTH the JSON/EMF records and the
plain-text `API Error:` line from `SecureErrorHandler` (whose `requestId` is
not a discovered JSON field):

```text
fields @timestamp, @message
| filter @message like "<incident-id>"
| sort @timestamp asc
```

For EMF/JSON records only, the structured filter also works:

```text
fields @timestamp, @message
| filter requestId = "<incident-id>"
| sort @timestamp asc
```

If the operator role lacks `StartQuery` (the current experiment IAM does), use
the `FilterLogEvents` fallback:

```bash
# Quoted-term pattern: matches the ID as a substring in BOTH JSON events and
# the plain-text `API Error:` line (a `{ $.requestId = ... }` JSON selector
# would miss the text-form 5xx entry).
aws logs filter-log-events \
  --log-group-name "<log-group>" \
  --filter-pattern '"<incident-id>"' \
  --start-time <epoch-ms> --end-time <epoch-ms>
```

What you will find per route:

- `/api/signature` rejects → `NOROSI/Signature` EMF records
  (`emitSignatureReject`, plain `requestId` field with a closed `Reason`).
- Rate-limit 429/503 → `NOROSI/RateLimit` EMF records; see the operator
  runbook in [`../rateLimit/README.md`](../rateLimit/README.md) for the
  aggregate queries and the `SharedStoreFailure` alarm procedure.
- Unhandled 5xx → the `API Error:` console line from `SecureErrorHandler`
  (carries the same route-entry `requestId` since PR1B-2b).

## Rules (fixed by #339/#332 — do not regress)

- `requestId` is **always a plain log/EMF field, never a metric dimension**
  (high cardinality) and is never sent to GA4.
- Do **not** investigate by raw IP or wallet address; those are never logged.
- The application `requestId` is **not** CloudFront's `x-edge-request-id` —
  do not cross-search them.
- Log retention is 30 days; export evidence (ID list, aggregates, deploy SHA)
  before it lapses when an experiment post-mortem is expected.
