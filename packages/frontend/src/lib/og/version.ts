// OG renderer output version (Issue #184). Bump whenever the rendered PNG changes
// (font set, layout, colors) so stale images are not served after a deploy. It is
// woven into BOTH cache layers:
//   - the private S3 object key (`s3-cache.ts`) → the origin regenerates
//   - the public `/api/og/<token>?v=…` URL (item page metadata, built by
//     `ogImageUrlVersion` below) → browser and social
//     scrapers key on the full URL incl. query, so they refetch (an immutable,
//     unversioned URL would otherwise keep serving the old PNG for up to a year).
//     CloudFront refreshes too if it keys on the query string (OpenNext's server
//     behavior forwards query strings); otherwise a one-time `/api/og/*` CloudFront
//     invalidation at deploy covers the CDN layer. Already-posted social embeds that
//     stored the old URL cannot be retroactively refreshed — only future fetches.
//
// Kept dependency-free (no AWS SDK import) so server pages can import it cheaply.
//
// v1 = pre-#184 system-font renders; v2 = bundled Noto Sans JP + Norosi fonts.
export const OG_RENDER_VERSION = 'v2';

/**
 * The `v=` value of the public `/api/og/<tokenId>?v=…` URL: the renderer version plus the
 * first 8 hex digits of the contract address, e.g. `v2-cd33d337`.
 *
 * The contract part exists for a contract cutover. TokenIds are derived from coordinates,
 * so a replacement contract reuses them; without it the immutable URL of a token would
 * keep serving the previous contract's image from browser, social and CDN caches.
 */
export function ogImageUrlVersion(contractAddress: string): string {
  return `${OG_RENDER_VERSION}-${contractAddress.slice(2, 10).toLowerCase()}`;
}
