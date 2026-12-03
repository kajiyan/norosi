'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useDispatch, useSelector } from 'react-redux';

import { CircleButton } from '@/components/ui/CircleButton';
import { InfomationIcon } from '@/components/ui/Icons';
import { InfoDialogContent } from '@/components/features/InfoDialogContent';
import ViewToggle from '@/components/features/ViewToggle';
import { DateTimeStrip } from '@/components/features/DateTimeStrip';
import { Skeleton } from '@/components/ui/Skeleton';
import { getLayoutPadding } from '@/constants/layout';
import {
  selectArPermissionDenied,
  selectViewMode,
  setArPermissionGranted,
  setViewMode,
} from '@/lib/slices/sensorSlice';
import { useDeviceOrientationSupport } from '@/hooks/useDeviceOrientationSupport';
import { useHardExitFromArRoute } from '@/hooks/useHardExitFromArRoute';
import { useTimingTracker } from '@/hooks/useTimingTracker';
import {
  AR_ENGINE,
  buildMapPath,
  consumeIosPermissionHandoff,
  consumePendingViewModeChange,
  hardReplace,
  setPendingViewModeChange,
} from '@/lib/navigation/arBoundary';
import { tracker } from '@/lib/analytics';

// The 8th Wall AR route (migration GO 2026-07-06; see packages/frontend/ar8/
// README.md). With NEXT_PUBLIC_AR_ENGINE=8thwall the ViewToggle routes here
// (buildArPath); with the default (onnx) this route stays unlinked and /ar is
// the AR view — `/ar` (ONNX) itself is untouched either way.
//
// The 8th Wall engine owns the camera + WebGL context + run loop and depends on
// `window`, so the scene is a client component loaded with `ssr: false` and is
// NOT imported at module top level (mirrors how `/ar` loads `ARView`).
//
// Deliberately NOT ported from /ar: the popup-wallet guard/toast — the ONNX
// /ar route carried COOP `same-origin` (COI for WASM threads), which blocked
// wallet popups there; this route has no COI headers so popups just work. (The
// guard itself was retired in #286 after the ONNX removal.)
// Also no `active={!mintAnimationActive}` equivalent: pausing the engine's run
// loop during the mint animation is not supported (engine owns the loop).
const ARView8 = dynamic(() => import('@/components/features/ar8/ARView8'), {
  ssr: false,
  loading: () => <Skeleton width="100%" height="100%" />,
});

export default function Ar8Page() {
  const params = useParams<{ coords?: string[] }>();
  // The coords segment is NOT parsed on the AR routes (same as /ar): it exists
  // to be PRESERVED across the toggle round-trip — buildArPath carried it in,
  // and the AR→Map exits hand it to buildMapPath so the map re-centres where
  // the user was. AR's own GPS always comes from live geolocation
  // (norosiPlacement's watch); Redux is wiped by the hard navigation and is
  // re-seeded by that watch, not by the URL (Codex P2 on PR #271).

  const dispatch = useDispatch();
  const arPermissionDenied = useSelector(selectArPermissionDenied);
  const viewMode = useSelector(selectViewMode);
  const isOrientationSupported = useDeviceOrientationSupport();
  const [infoDialogOpen, setInfoDialogOpen] = useState(false);

  // Re-hydrate the iOS DeviceOrientation grant that ViewToggle persisted to
  // sessionStorage just before the hard navigation to this route (same as /ar,
  // Codex P2 on PR #98) — without it the in-page motion-permission request
  // would wait for another user gesture.
  useEffect(() => {
    if (consumeIosPermissionHandoff()) {
      dispatch(setArPermissionGranted(true));
    }
  }, [dispatch]);

  // Analytics: replay the view_mode_changed event persisted just before the
  // hard navigation INTO this route (ViewToggle can't fire it directly — the
  // hard nav tears the page down before GTM flushes). Read-and-clear →
  // exactly-once.
  useEffect(() => {
    const pending = consumePendingViewModeChange();
    if (pending) {
      tracker.track('view_mode_changed', {
        from_mode: pending.from,
        to_mode: pending.to,
        ar_engine: AR_ENGINE,
      });
    }
  }, []);

  // Track first effect run so the mount-time `setViewMode('ar')` doesn't race
  // against the fallback redirect (same guard as /ar's page: `viewMode` may
  // still be 'map' from a previous session — stale state, not a fallback
  // request).
  const isFirstRunRef = useRef(true);

  useEffect(() => {
    if (isFirstRunRef.current) {
      isFirstRunRef.current = false;
      dispatch(setViewMode('ar'));
      return;
    }
    // Route-level permission/stability fallback, mirroring /ar (Codex P1 on
    // PR #98): ARView8 / norosiPlacement dispatch `setArPermissionDenied(true)`
    // and/or `setViewMode('map')` on camera/geolocation/orientation denial and
    // on the WebGL context-loss threshold. Without this handler those
    // dispatches would strand the user on a broken AR screen. Hard navigation
    // (`hardReplace`) for the same COOP-boundary reason as /ar (see
    // lib/navigation/arBoundary.ts).
    if (arPermissionDenied || viewMode === 'map') {
      const coordsArr = Array.isArray(params.coords) ? params.coords : undefined;
      // Analytics: AR→Map fallback; replayed as view_mode_changed on map mount.
      setPendingViewModeChange('ar', 'map');
      hardReplace(buildMapPath(coordsArr));
    }
  }, [arPermissionDenied, viewMode, dispatch, params.coords]);

  useTimingTracker('ar_view');

  // Headers are DOCUMENT-scoped: this route's ENFORCING CSP would ride along
  // on a chrome soft-nav (Next <Link>) into routes that must stay Report-Only —
  // convert those exits into hard navigations (Codex P2 on PR #272).
  useHardExitFromArRoute('/ar');

  const handleOpenInfo = useCallback(() => setInfoDialogOpen(true), []);

  return (
    <>
      {/* The AR route renders under the same global `ClientLayout` chrome (fixed
          header z-40 + bottom bar z-50) as `/ar`, so reserve their space with
          getLayoutPadding() — the sky canvas and these controls must not sit
          under, and be obscured/blocked by, that chrome (Codex on PR #254). */}
      <main className="fixed inset-0" style={getLayoutPadding()}>
        <div className="w-full h-full relative">
          <ARView8 />

          <DateTimeStrip className="absolute left-[max(env(safe-area-inset-left,0px),1rem)] top-1/2 -translate-y-1/2 z-10" />

          <div className="absolute top-4 left-[max(env(safe-area-inset-left,0px),1rem)] z-20">
            <CircleButton
              icon={<InfomationIcon />}
              aria-label="Show information"
              size="sm"
              onClick={handleOpenInfo}
            />
          </div>

          {isOrientationSupported && !arPermissionDenied && (
            <div className="absolute top-4 right-[max(env(safe-area-inset-right,0px),1rem)] z-20">
              <ViewToggle />
            </div>
          )}
        </div>
      </main>

      <InfoDialogContent isOpen={infoDialogOpen} onClose={() => setInfoDialogOpen(false)} />
    </>
  );
}
