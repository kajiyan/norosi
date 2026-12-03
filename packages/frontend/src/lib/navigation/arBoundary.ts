// Path builders for the Map (`/`) ⇄ AR (`/ar`) routes, plus the locale-switch
// reload helper.
//
// The two routes are siblings under app/[locale], and switching between them
// is an ordinary Next.js client-side navigation (Issue #386): Redux, the wallet
// connection and the layout chrome survive the switch. It used to be a full
// document load (`window.location.assign`) because the ONNX-era `/ar` carried
// its own COOP/COEP headers (PR #98 / #282) and, later, the 8th Wall `/ar` a
// route-scoped enforcing CSP (PR #272) — response headers are document-scoped,
// so a soft navigation would have leaked one route's policy onto the other.
// Every route now ships identical headers (see next.config.ts), so nothing
// needs a reload any more, and the sessionStorage handoffs that bridged Redux
// across it (iOS motion grant, pending `view_mode_changed`) are gone with it.

// Catch-all coords segments are always of the shape `@lat,lon[,zoomz]`
// (see app/[locale]/[[...coords]] route). Anything else is rejected to prevent an
// open-redirect via raw URL params: a decoded `%2Fevil.com` segment would
// otherwise turn `buildMapPath` into `//evil.com`, which the browser then
// treats as a scheme-relative cross-origin URL (Codex P1 on PR #98).
const COORDS_SEGMENT_PATTERN = /^@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?z)?$/;

function safeCoordsPath(coords?: string[]): string {
  if (!coords || coords.length === 0) return '';
  // Next.js' `useParams()` may surface catch-all segments percent-encoded
  // (the leading `@` shows up as `%40` in real browser tests, even though
  // jest mocks pass already-decoded strings). Decode before the regex check
  // so coords-preserving navigation actually round-trips through `/ar/@…,…`
  // ⇄ `/@…,…`. The decode is safe vs the open-redirect threat: even a
  // crafted `%2Fevil.com` decodes to `/evil.com`, which still fails the
  // strict `@lat,lon[,zoomz]` regex below.
  const safe = coords
    .map((s) => {
      if (typeof s !== 'string') return s;
      try {
        return decodeURIComponent(s);
      } catch {
        // malformed % sequence — fall through with raw value; the regex
        // will reject it.
        return s;
      }
    })
    .filter((s) => typeof s === 'string' && COORDS_SEGMENT_PATTERN.test(s));
  return safe.length > 0 ? '/' + safe.join('/') : '';
}

/**
 * The AR engine selected at BUILD time. Since the ONNX removal
 * (`onnx-skyseg-final` tag), `/ar` (8th Wall) is the ONLY AR route, so this
 * no longer picks a route — it remains as (a) ARView8's engine-boot gate
 * (anything other than `'8thwall'` renders the inert placeholder, which CI
 * and flag-less local builds rely on) and (b) the `ar_engine` analytics
 * param on view_mode_changed (`'onnx'` survives in the type for historical
 * GA4 data). Deploys set `8thwall` via packages/infra/sst.config.ts.
 */
export const AR_ENGINE: 'onnx' | '8thwall' =
  process.env.NEXT_PUBLIC_AR_ENGINE === '8thwall' ? '8thwall' : 'onnx';

/** Returns the URL path for the AR route (`/ar`), preserving the coords
 *  segment if any. Coords that don't match the strict `@lat,lon[,zoomz]`
 *  shape are dropped. (The route lived at `/ar8` during the 8th Wall
 *  migration; renamed back once the ONNX implementation was retired.) */
export function buildArPath(coords?: string[]): string {
  return `/ar${safeCoordsPath(coords)}`;
}

/** Returns the URL path for the Map (root) route, preserving the coords segment if any.
 *  Coords that don't match the strict `@lat,lon[,zoomz]` shape are dropped. */
export function buildMapPath(coords?: string[]): string {
  return safeCoordsPath(coords) || '/';
}

/** Full-document navigation that replaces the current history entry. Only the
 *  language switch uses it: a locale change is a deliberate reload (the server
 *  re-renders every page in the new locale). Not for the Map ⇄ AR switch. */
export function hardReplace(path: string): void {
  if (typeof window === 'undefined') return;
  window.location.replace(path);
}
