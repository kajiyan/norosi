// Hard navigation across the `/` ⇄ AR-route boundary.
//
// Why this exists: response headers are DOCUMENT-scoped, and the AR route
// carries a different header set from the rest of the app (today: `/ar8`'s
// route-scoped ENFORCING CSP; historically also the ONNX `/ar` route's COOP
// `same-origin` + COEP `require-corp` — see the `onnx-skyseg-final` git tag
// for that subsystem, removed after the 8th Wall migration). Next.js
// client-side navigation (router.push / router.replace) reuses the original
// document and therefore its original headers, so crossing this boundary
// with a soft navigation leaks one route's policy onto another.
//
// `window.location.assign` / `window.location.replace` issue a brand-new
// HTTP request, which is the only way browsers will apply the destination
// route's headers.

// Catch-all coords segments are always of the shape `@lat,lon[,zoomz]`
// (see app/[[...coords]] route). Anything else is rejected to prevent an
// open-redirect via raw URL params: a decoded `%2Fevil.com` segment would
// otherwise turn `buildMapPath` into `//evil.com`, which the browser then
// treats as a scheme-relative cross-origin URL on `window.location.assign`
// (Codex P1 on PR #98).
const COORDS_SEGMENT_PATTERN = /^@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?(?:,\d+z)?$/;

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
 * (`onnx-skyseg-final` tag), `/ar8` (8th Wall) is the ONLY AR route, so this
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
 *  migration; renamed back once the ONNX implementation was retired —
 *  `/ar8` now 308-redirects here via next.config.ts.) */
export function buildArPath(coords?: string[]): string {
  return `/ar${safeCoordsPath(coords)}`;
}

/** Returns the URL path for the Map (root) route, preserving the coords segment if any.
 *  Coords that don't match the strict `@lat,lon[,zoomz]` shape are dropped. */
export function buildMapPath(coords?: string[]): string {
  return safeCoordsPath(coords) || '/';
}

/** Hard-navigates (pushes a new history entry) to a path that lives across
 *  the COI boundary from the caller. */
export function hardNavigate(path: string): void {
  if (typeof window === 'undefined') return;
  window.location.assign(path);
}

/** Hard-navigates by replacing the current history entry. Use when the
 *  caller should not be reachable via the back button (e.g. fallback
 *  redirect from a broken AR page). */
export function hardReplace(path: string): void {
  if (typeof window === 'undefined') return;
  window.location.replace(path);
}

// ─── iOS DeviceOrientation permission handoff ──────────────────────────────
//
// iOS Safari requires DeviceOrientationEvent.requestPermission() to be called
// from a user-gesture stack. ViewToggle runs that call on the user's AR-toggle
// tap (on `/`) and, on grant, dispatches setArPermissionGranted(true) so that
// DeviceOrientationControls on `/ar` can skip its own click-wait gate (the
// "3rd-stage iOS deadlock fix", Issue #54). But the hard navigation we now do
// between `/` and `/ar` (Issue #80, required for crossOriginIsolated to take
// effect) wipes the Redux store, so that grant signal evaporates before /ar
// mounts. Without persistence across the reload, iOS users have to tap a
// second time to wake up motion sensors after first entering AR.
//
// sessionStorage survives the same-tab reload and is cleared when the tab
// closes, so the grant can't leak into a future browsing session.

const IOS_PERMISSION_HANDOFF_KEY = 'norosi.iosMotionPermissionGranted';

/** Persist the iOS DeviceOrientation grant across the hard navigation to /ar. */
export function setIosPermissionHandoff(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(IOS_PERMISSION_HANDOFF_KEY, '1');
  } catch {
    // sessionStorage can throw in private browsing or quota-full states.
    // Worst case: the user has to tap once more on /ar to wake up sensors.
  }
}

/** Read and clear the iOS permission handoff. Returns true if a previous
 *  page persisted a grant that the caller should re-apply to Redux. */
export function consumeIosPermissionHandoff(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const value = window.sessionStorage.getItem(IOS_PERMISSION_HANDOFF_KEY);
    if (value) {
      window.sessionStorage.removeItem(IOS_PERMISSION_HANDOFF_KEY);
      return true;
    }
  } catch {
    // ignored — see setIosPermissionHandoff
  }
  return false;
}

// (The Issue #100 pending-mint-intent handoff that lived here — written by
// the AR popup-wallet guard's redirectToMap before the hard exit from the
// ONNX /ar route — was retired in #286 along with that guard; the
// `?action=mint` deep link on the Map page remains as the query-param
// mint-intent entry point.)

// ─── Cross-boundary view_mode_changed analytics handoff ────────────────────
//
// The map ⇄ AR toggle is a HARD navigation (above), so a `tracker.track` call
// fired right before it would race the page teardown and frequently be lost
// before GTM flushes the hit. Instead we persist the pending transition here
// and replay it once on the destination page's mount. Read-and-clear + per-tab
// sessionStorage scoping guarantee exactly one event per transition (and make
// it React StrictMode double-invoke safe: the second mount read returns null).

const VIEW_MODE_CHANGE_HANDOFF_KEY = 'norosi.pendingViewModeChanged';

type ViewModeName = 'map' | 'ar';

/** Persist a pending view_mode_changed across the hard navigation, to be
 *  replayed on the destination page's mount. */
export function setPendingViewModeChange(from: ViewModeName, to: ViewModeName): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(VIEW_MODE_CHANGE_HANDOFF_KEY, JSON.stringify({ from, to }));
  } catch {
    // private browsing / quota — the event is lost but navigation still proceeds.
  }
}

/** Read and clear the pending view_mode_changed. Returns the {from,to} payload
 *  if a previous page persisted one (so the caller fires the analytics event),
 *  else null. One-shot: the key is removed on read, and a malformed/partial
 *  payload is treated as no pending event. */
export function consumePendingViewModeChange(): { from: ViewModeName; to: ViewModeName } | null {
  if (typeof window === 'undefined') return null;
  try {
    const v = window.sessionStorage.getItem(VIEW_MODE_CHANGE_HANDOFF_KEY);
    if (v) {
      window.sessionStorage.removeItem(VIEW_MODE_CHANGE_HANDOFF_KEY);
      const parsed = JSON.parse(v) as { from?: unknown; to?: unknown };
      const valid = (m: unknown): m is ViewModeName => m === 'map' || m === 'ar';
      if (valid(parsed.from) && valid(parsed.to)) {
        return { from: parsed.from, to: parsed.to };
      }
    }
  } catch {
    // malformed JSON / storage error — treat as no pending event.
  }
  return null;
}
