'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useDispatch, useSelector } from 'react-redux';

import { CircleButton } from '@/components/ui/CircleButton';
import { InfomationIcon } from '@/components/ui/Icons';
import {
  selectArPermissionDenied,
  selectLastMapZoom,
  setArPermissionDenied,
  setViewMode,
} from '@/lib/slices/sensorSlice';
import ViewToggle from '@/components/features/ViewToggle';
import { useDeviceOrientationSupport } from '@/hooks/useDeviceOrientationSupport';
import { DateTimeStrip } from '@/components/features/DateTimeStrip';
import { Skeleton } from '@/components/ui/Skeleton';
import { getLayoutPadding } from '@/constants/layout';
import { useURLCoordinates } from '@/hooks/useURLCoordinates';
import { useTimingTracker } from '@/hooks/useTimingTracker';
import { usePathname } from '@/i18n/navigation';

const MapComponent = dynamic(() => import('@/components/features/MapComponent'), {
  ssr: false,
  loading: () => <Skeleton width="100%" height="100%" />,
});

// The Information dialog lives in ClientLayout (InfoDialogHost), which also opens it on the
// first visit; ⓘ asks it to open.
const openInfo = () => window.dispatchEvent(new CustomEvent('norosi:open-info'));

// Map-only route. The AR view lives on the sibling route `/ar/[[...coords]]`
// (Issue #80); ViewToggle switches between the two with a client-side
// navigation (Issue #386), so Redux and the wallet connection survive the trip.
export default function Home() {
  const tMap = useTranslations('Shell.map');
  // Coords are read from the pathname once, at mount. The map rewrites the URL on
  // every pan (useMapNavigation); Next syncs that into usePathname but not into
  // useParams, whose tree also stays stale on a Back into this page. Freezing the
  // mount value keeps a pan from feeding back into the map; a real navigation to
  // other coords changes the route tree and remounts this page.
  const pathname = usePathname();
  const [coords] = useState(() => pathname.split('/').filter(Boolean));
  const urlCoordinates = useURLCoordinates(coords);

  // Does the URL path look like a coordinate URL (starts with @, or %40 from some
  // browsers/routers)? No decoding here: a malformed percent sequence would throw during
  // render; the parser guards its own decode.
  const expectingUrlCoordinates = /^(@|%40)/.test(coords[0] ?? '');

  const dispatch = useDispatch();
  const isOrientationSupported = useDeviceOrientationSupport();
  const arPermissionDenied = useSelector(selectArPermissionDenied);
  const lastZoom = useSelector(selectLastMapZoom);

  // Keep Redux viewMode aligned with the URL for any consumer that still
  // reads it. The AR page asserts 'ar' on its own mount, so the last route
  // to mount wins — matching the URL exactly. Redux survives the client-side
  // switch (Issue #386), so also clear a stale AR-permission denial: the AR
  // fallback that sent the user here must not keep the AR toggle hidden
  // (below) on the next visit — a full reload used to do this implicitly.
  useEffect(() => {
    dispatch(setViewMode('map'));
    dispatch(setArPermissionDenied(false));
  }, [dispatch]);

  // Track time spent on home page (fires on unmount with total duration)
  useTimingTracker('map_view', { viewport_zoom: lastZoom ?? 0 });

  return (
    <>
      {/* The map runs under the header's hatched stripe and behind the floating
          bottom Bar (Figma); bottom-anchored map UI lifts itself with getBarClearance().
          The top controls sit at top-6 so they stay 16px below the stripe. */}
      <main
        className="fixed inset-0"
        style={getLayoutPadding({ underStripe: true, underBar: true })}
      >
        <div className="w-full h-full relative">
          <MapComponent
            urlCoordinates={urlCoordinates}
            expectingUrlCoordinates={expectingUrlCoordinates}
          />

          <DateTimeStrip className="absolute left-[max(env(safe-area-inset-left,0px),1rem)] top-1/2 -translate-y-1/2 z-10" />

          <div className="absolute top-6 left-[max(env(safe-area-inset-left,0px),1rem)] z-20">
            <CircleButton
              icon={<InfomationIcon />}
              aria-label={tMap('showInformation')}
              size="sm"
              onClick={openInfo}
            />
          </div>

          {isOrientationSupported && !arPermissionDenied && (
            <div className="absolute top-6 right-[max(env(safe-area-inset-right,0px),1rem)] z-20">
              <ViewToggle />
            </div>
          )}
        </div>
      </main>
    </>
  );
}
