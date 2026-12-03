'use client';

import { useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useDispatch, useSelector } from 'react-redux';

import { CircleButton } from '@/components/ui/CircleButton';
import { InfomationIcon } from '@/components/ui/Icons';
import ViewToggle from '@/components/features/ViewToggle';
import { DateTimeStrip } from '@/components/features/DateTimeStrip';
import { Skeleton } from '@/components/ui/Skeleton';
import { getLayoutPadding } from '@/constants/layout';
import {
  selectArPermissionDenied,
  selectViewMode,
  setArPermissionDenied,
  setViewMode,
} from '@/lib/slices/sensorSlice';
import { useTimingTracker } from '@/hooks/useTimingTracker';
import { AR_ENGINE, buildMapPath } from '@/lib/navigation/arBoundary';
import { tracker } from '@/lib/analytics';

// The 8th Wall AR route (migration GO 2026-07-06; see packages/frontend/ar8/
// README.md). The engine boots only with NEXT_PUBLIC_AR_ENGINE=8thwall; any
// other value renders ARView8's inert placeholder (CI, flag-less local builds).
//
// The 8th Wall engine owns the camera + WebGL context + run loop and depends on
// `window`, so the scene is a client component loaded with `ssr: false` and is
// NOT imported at module top level.
//
// Map ⇄ AR is a client-side navigation (Issue #386): this route and the Map
// route are siblings under app/[locale] with identical headers, so Redux, the
// wallet connection and the layout chrome survive the switch, and ARView8's
// effect cleanup (XR8.stop → camera off) runs on every exit — the toggle, the
// Bar links and browser Back alike.
//
// Deliberately NOT ported from the ONNX-era /ar: the popup-wallet guard/toast
// (that route carried COOP `same-origin` for WASM threads, which blocked wallet
// popups; no route has COOP now, so popups just work — the guard itself was
// retired in #286). Also no `active={!mintAnimationActive}` equivalent: pausing
// the engine's run loop during the mint animation is not supported (engine owns
// the loop).
const ARView8 = dynamic(() => import('@/components/features/ar8/ARView8'), {
  ssr: false,
  loading: () => <Skeleton width="100%" height="100%" />,
});

// The Information dialog lives in ClientLayout (InfoDialogHost); ⓘ asks it to open. Its
// portal sits above the AR scene as before.
const openInfo = () => window.dispatchEvent(new CustomEvent('norosi:open-info'));

export default function Ar8Page() {
  const params = useParams<{ coords?: string[] }>();
  // The coords segment is NOT parsed on the AR route: it exists to be PRESERVED
  // across the toggle round-trip — buildArPath carried it in, and the AR→Map
  // exits hand it to buildMapPath so the map re-centres where the user was.
  // AR's own GPS always comes from live geolocation (norosiPlacement's watch),
  // not from the URL (Codex P2 on PR #271).

  const router = useRouter();
  const tMap = useTranslations('Shell.map');
  const dispatch = useDispatch();
  const arPermissionDenied = useSelector(selectArPermissionDenied);
  const viewMode = useSelector(selectViewMode);

  // Track first effect run so the mount-time `setViewMode('ar')` doesn't race
  // against the fallback redirect. Redux survives the client-side navigation
  // (Issue #386), so on entry `viewMode` is still 'map' from the Map page and
  // `arPermissionDenied` may be a stale `true` from an earlier AR fallback —
  // stale state, not a fallback request. A fresh entry starts clean; otherwise
  // the second effect run would bounce the user straight back to the map.
  const isFirstRunRef = useRef(true);

  useEffect(() => {
    if (isFirstRunRef.current) {
      isFirstRunRef.current = false;
      dispatch(setArPermissionDenied(false));
      dispatch(setViewMode('ar'));
      return;
    }
    // Route-level permission/stability fallback (Codex P1 on PR #98): ARView8 /
    // norosiPlacement dispatch `setArPermissionDenied(true)` and/or
    // `setViewMode('map')` on camera/geolocation/orientation denial and on the
    // WebGL context-loss threshold. Without this handler those dispatches would
    // strand the user on a broken AR screen. `replace`, so Back does not return
    // to the broken AR entry.
    if (arPermissionDenied || viewMode === 'map') {
      const coordsArr = Array.isArray(params.coords) ? params.coords : undefined;
      tracker.track('view_mode_changed', {
        from_mode: 'ar',
        to_mode: 'map',
        ar_engine: AR_ENGINE,
      });
      router.replace(buildMapPath(coordsArr));
    }
  }, [arPermissionDenied, viewMode, dispatch, router, params.coords]);

  // Leaving AR by ANY route — the toggle, a Bar link, browser Back — must put Redux
  // back to the map mode: with the client-side navigation only the Map page used to
  // do this on mount, so an exit to /collection left `viewMode === 'ar'` and
  // `cacheCleanupMiddleware` kept skipping its periodic cleanups (Codex P2 on #389).
  // The same dispatch is the middleware's AR-exit catch-up trigger.
  useEffect(() => {
    return () => {
      dispatch(setViewMode('map'));
    };
  }, [dispatch]);

  useTimingTracker('ar_view');

  return (
    <>
      {/* The AR route renders under the same global `ClientLayout` chrome (fixed
          header z-40 + bottom bar z-50) as the Map, so reserve their space with
          getLayoutPadding() — the sky canvas and these controls must not sit
          under, and be obscured/blocked by, that chrome (Codex on PR #254). Only the
          header's transparent hatched stripe is overlapped (Figma); the top controls
          sit at top-6 so they stay 16px below it.
          HUD over the canvas: the engine's <a-scene> lives in a body-level host BEHIND
          this <main> (ARView8's navigation contract), and these full-viewport layers
          are transparent but would still swallow every tap — norosiPlacement's
          `scene` click (Norosi selection) must reach the canvas. So <main> is
          pointer-events-none and only the controls opt back in (Codex P1 on #389). */}
      <main
        className="fixed inset-0 pointer-events-none"
        style={getLayoutPadding({ underStripe: true })}
      >
        <div className="w-full h-full relative">
          <ARView8 />

          <DateTimeStrip className="absolute left-[max(env(safe-area-inset-left,0px),1rem)] top-1/2 -translate-y-1/2 z-10" />

          <div className="pointer-events-auto absolute top-6 left-[max(env(safe-area-inset-left,0px),1rem)] z-20">
            <CircleButton
              icon={<InfomationIcon />}
              aria-label={tMap('showInformation')}
              size="sm"
              onClick={openInfo}
            />
          </div>

          {/* The way back to the map: always shown here, even on a device without motion
              sensors (a desktop opening a saved /ar link). Only the map page gates the
              toggle on AR support. */}
          <div className="pointer-events-auto absolute top-6 right-[max(env(safe-area-inset-right,0px),1rem)] z-20">
            <ViewToggle />
          </div>
        </div>
      </main>
    </>
  );
}
