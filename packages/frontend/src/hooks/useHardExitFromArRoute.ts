import { useEffect } from 'react';

import { hardNavigate } from '@/lib/navigation/arBoundary';

/**
 * While mounted on an AR route, converts SOFT (client-side) anchor navigations
 * that LEAVE the route into full-document loads.
 *
 * Why: response headers are DOCUMENT-scoped, and the AR route carries
 * route-scoped headers that must not outlive it (a Next `<Link>` in the
 * global chrome — e.g. ClientLayout's Home / collection links — performs a
 * same-document navigation that keeps the current document's headers alive):
 * the AR route carries a route-scoped ENFORCING CSP (Codex P2 on PR #272).
 * (The ONNX-era `/ar` had the same guard for its COOP/COEP isolation —
 * removed with that subsystem, see the `onnx-skyseg-final` git tag. The
 * 8th Wall route lived at `/ar8` during the migration and is `/ar` again.)
 *
 * A capture-phase document listener runs BEFORE Next's Link click handler and
 * swaps the soft navigation for `hardNavigate`, so the destination document
 * gets its own headers. The AR-route exits owned by this codebase (ViewToggle
 * and the fallback redirects) were already hard navigations; this covers the
 * chrome links around them.
 *
 * Interception deliberately SKIPS: already-handled clicks, non-left buttons,
 * modified clicks (new-tab/download intents), `target` ≠ self, `download`
 * links, external origins, same-document hash changes, and navigations that
 * stay within the route (an exact prefix match or a slash boundary —
 * `/archive` or the retired `/ar8` alias never gets swallowed).
 */
export function useHardExitFromArRoute(routePrefix: '/ar'): void {
  useEffect(() => {
    const onClickCapture = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as
        | HTMLAnchorElement
        | null
        | undefined;
      if (!anchor) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === routePrefix || url.pathname.startsWith(`${routePrefix}/`)) return;
      if (url.pathname === window.location.pathname && url.hash) return;
      e.preventDefault();
      e.stopPropagation();
      hardNavigate(url.pathname + url.search + url.hash);
    };
    document.addEventListener('click', onClickCapture, true);
    return () => document.removeEventListener('click', onClickCapture, true);
  }, [routePrefix]);
}
