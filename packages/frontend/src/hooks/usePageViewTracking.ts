'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { tracker } from '@/lib/analytics';
import { withoutMapPosition } from '@/lib/coordinateUrl';

/**
 * Tracks page views on App Router route changes.
 *
 * Sends exactly ONE `page_view` after the initial client mount and one per
 * client-side route change, on every host (Issue #156 PR-B). The production
 * Google tag runs with `send_page_view=false` (set externally at the GTM
 * cutover), so this manual event is the canonical page view there; on the
 * research host the config tag already suppresses its automatic page_view and
 * relies on this event. On production hosts the tracker's transform replaces the raw
 * pathname/title with the sanitized route template before anything is pushed.
 * (The old production first-render skip — needed while the auto page_view was
 * live — was removed in PR-B; reinstating it would zero production landing
 * views.)
 *
 * Uses usePathname only (not useSearchParams) to avoid a Suspense boundary —
 * NOROSI routes don't use query params for routing.
 *
 * Place this hook in providers.tsx or ClientLayout to cover all routes.
 */
export function usePageViewTracking() {
  const pathname = usePathname();
  // Moving the map (its `/@lat,lng,zoomz` segment) is not a new page.
  const route = withoutMapPosition(pathname ?? '/');

  useEffect(() => {
    tracker.track('page_view', {
      page_path: pathname,
      page_title: document.title,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per route, not per map move
  }, [route]);
}
