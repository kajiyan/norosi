# Dynamic OG Image Generation — Deployment Guide

## Overview

`/api/og/[tokenId]` is a Next.js API Route that generates Open Graph images for each token by:

1. Calling `tokenURI()` on-chain via viem (RPC)
2. Extracting the SVG from the base64-encoded metadata
3. Stripping CSS animations to produce a static frame
4. Wrapping in a 1200x630 branded layout
5. Rendering to PNG via `@resvg/resvg-js`
6. Caching to S3 (managed by SST)

## Local Development

**No extra setup required.** When `OG_S3_BUCKET` is not set, S3 caching is bypassed entirely.

```bash
pnpm dev   # from packages/frontend (next dev on http://localhost:3000)
# Then test:
curl -o test.png http://localhost:3000/api/og/{MINTED_TOKEN_ID}
open test.png
```

**Requirements:**

- A minted token on Polygon Amoy (the tokenId must exist on-chain)
- Network access to the configured Polygon Amoy RPC (`RPC_URL`; when unset, OG generation falls back to the keyless public RPC `polygon-amoy-bor-rpc.publicnode.com` — Alchemy is not required)

**Behavior:**

- Every request generates the image on-the-fly (no caching)
- Response header: `Cache-Control: public, max-age=3600`
- Typical latency: 2-5 seconds (RPC call + SVG rendering)

## AWS Deployment

### Architecture

```
CloudFront (CDN)
  ├── /api/og/* → Next.js (Lambda)
  │                 ├── Check S3 cache
  │                 ├── Cache hit → return PNG
  │                 └── Cache miss → generate → upload S3 → return PNG
  └── S3 Bucket: OgImageCache (og/<render-ver>/<chainId>/<contract>/{tokenId}.png)
```

### S3 Bucket (SST 自動管理)

S3 バケットは `packages/infra/sst.config.ts` で SST リソースとして定義されています:

```typescript
const ogBucket = new sst.aws.Bucket('OgImageCache');
```

- **バケット作成**: `sst deploy` 時に自動作成（dev/prod で別バケット）
- **IAM 権限**: `link: [ogBucket]` により Lambda に自動付与（手動設定不要）
- **環境変数**: `OG_S3_BUCKET`, `OG_S3_REGION`, `OG_S3_PREFIX` が Lambda に自動注入
- **削除ポリシー**: dev は `sst remove` で削除、prod は `retain`（`app.removal` 設定に従う）

### CloudFront (managed by SST — no manual setup)

`sst.aws.Nextjs` (OpenNext) already creates and manages the CloudFront distribution; do
NOT add behaviors in the console (that drifts from IaC). Its server cache behavior is
already correct for OG images (`packages/infra/.sst/platform` → `ssr-site.ts`):

- **Cache key includes all query strings** (`queryStringBehavior: "all"`), so the versioned
  `/api/og/<tokenId>?v=<OG_RENDER_VERSION>-<first 8 hex digits of the contract address>` URL
  (e.g. `?v=v2-cd33d337`, built by `ogImageUrlVersion` in `src/lib/og/version.ts`) is part of
  the key — an `OG_RENDER_VERSION` bump, or a switch to a new contract, is a new edge object
  that refreshes automatically.
- **Origin Request Policy: Managed-AllViewerExceptHostHeader** — the viewer `Host` is
  deliberately NOT forwarded to the Lambda origin (forwarding it would break the Function URL).

To customize caching, change it in `sst.config.ts` (the `cachePolicy` arg or a `transform`),
never by editing the distribution directly.

### Verify

```bash
# Test the endpoint. NOTE: staging (stg.norosi.xyz) sits behind CloudFront Basic Auth
# when BASIC_AUTH_CREDENTIALS is set (sst.config.ts) → add -u on staging (prod has none).
curl -u '<user>:<pass>' -o test.png https://stg.norosi.xyz/api/og/{tokenId}
file test.png  # Should show: PNG image data, 1200 x 630

# Check S3 cache. dev and prod EACH create their own SST-named OgImageCache bucket (random
# suffix), so set the stage-specific name explicitly — an account-wide
# `aws s3 ls | grep ogimage` may match both. The authoritative name is the OG Lambda's
# OG_S3_BUCKET env var (Lambda → Configuration → Environment variables, or the S3 console).
BUCKET="<paste the stage's OgImageCache bucket name>"
# Objects are nested under og/<render-ver>/<chainId>/<contract>/ — list recursively:
aws s3 ls --recursive "s3://$BUCKET/og/"

# Validate OG tags (add -u '<user>:<pass>' on staging as above)
curl -su '<user>:<pass>' https://stg.norosi.xyz/item/amoy/0xCF3.../12345 | grep 'og:image'
```

## Cache Invalidation

If a token's SVG changes (e.g. new references increase wave count) WITHOUT an
`OG_RENDER_VERSION` bump, purge both cache layers for that token.

Objects are keyed by render version / chain / contract (see `src/lib/og/s3-cache.ts`):
`og/<OG_RENDER_VERSION>/<chainId>/<contract-address-lowercase>/<tokenId>.png`
(e.g. `og/v2/80002/0xe60.../12345.png` on Amoy) — NOT a flat `og/<tokenId>.png`.

```bash
# Set the stage's bucket explicitly — the authoritative name is the OG Lambda's OG_S3_BUCKET
# env var (an account-wide `aws s3 ls | grep ogimage` may match both dev and prod):
BUCKET="<paste the stage's OgImageCache bucket name>"

# Delete every cached variant of the token (across render versions / chains / contracts):
aws s3 rm "s3://$BUCKET/og/" --recursive --exclude "*" --include "*/{tokenId}.png"

# If CloudFront caches /api/og/* (see "CloudFront Configuration" above), also invalidate
# the edge — an S3 delete alone leaves the CDN serving the old PNG until TTL. The cached
# object carries the `?v=` query, so use a terminal wildcard to cover the query variants
# (a queryless "/api/og/<id>" path does NOT match "/api/og/<id>?v=v2-cd33d337"):
aws cloudfront create-invalidation --distribution-id <DIST_ID> --paths "/api/og/{tokenId}*"
```

The next crawler request will regenerate it. (For a global re-render, bumping
`OG_RENDER_VERSION` is simpler — it changes both the S3 key and the `?v=` URL, and SST's
cache key includes query strings, so the CloudFront edge refreshes automatically. A contract
cutover needs nothing: the contract address is part of both the S3 key and the `?v=` value.)

## Troubleshooting

| Issue                | Cause                              | Fix                                                                                                                                         |
| -------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 404 on `/api/og/`    | Token not minted (nonexistent id)  | Expected — unminted ids return a cacheable 404; use a minted tokenId (unexpected errors are 500; transient RPC/render return retryable 503) |
| Blank/broken image   | SVG filter not supported by resvg  | Check resvg-js version, update if needed                                                                                                    |
| Slow first request   | Cold start + RPC call + PNG render | Normal (2-5s). Subsequent requests served from S3/CDN cache                                                                                 |
| S3 permission denied | SST link not configured            | Ensure `ogBucket` is in `link: [signalsTable, ogBucket]` in sst.config.ts                                                                   |
| Image not updating   | S3/CDN cache still has old version | Purge S3 + CloudFront for the token (see Cache Invalidation)                                                                                |

## File Reference

| File                                 | Purpose                                       |
| ------------------------------------ | --------------------------------------------- |
| `src/app/api/og/[tokenId]/route.tsx` | API Route handler                             |
| `src/lib/og/generate-og-image.ts`    | On-chain SVG fetch + PNG rendering            |
| `src/lib/og/strip-animations.ts`     | Remove CSS animations from Fumi.sol SVG       |
| `src/lib/og/s3-cache.ts`             | S3 get/put/check utilities                    |
| `next.config.ts`                     | `serverExternalPackages: ['@resvg/resvg-js']` |
| `packages/infra/sst.config.ts`       | S3 bucket definition (`OgImageCache`)         |
