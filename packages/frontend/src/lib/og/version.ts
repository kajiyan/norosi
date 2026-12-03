// OG renderer output version (Issue #184). Bump whenever the rendered PNG changes
// (font set, layout, colors) so stale images are not served after a deploy. It is
// woven into BOTH cache layers:
//   - the private S3 object key (`s3-cache.ts`) → the origin regenerates
//   - the public `/api/og/<token>?v=…` URL (item page metadata) → browser and social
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
