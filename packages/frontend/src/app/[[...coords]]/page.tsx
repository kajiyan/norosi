'use client';

import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useDispatch, useSelector } from 'react-redux';
import { useAccount } from 'wagmi';

import { CircleButton } from '@/components/ui/CircleButton';
import { InfomationIcon } from '@/components/ui/Icons';
import { InfoDialogContent } from '@/components/features/InfoDialogContent';
import { selectArPermissionDenied, selectLastMapZoom, setViewMode } from '@/lib/slices/sensorSlice';
import ViewToggle from '@/components/features/ViewToggle';
import { useDeviceOrientationSupport } from '@/hooks/useDeviceOrientationSupport';
import { DateTimeStrip } from '@/components/features/DateTimeStrip';
import { Skeleton } from '@/components/ui/Skeleton';
import { getLayoutPadding } from '@/constants/layout';
import { useURLCoordinates } from '@/hooks/useURLCoordinates';
import { useTimingTracker } from '@/hooks/useTimingTracker';
import { AR_ENGINE, consumePendingViewModeChange } from '@/lib/navigation/arBoundary';
import { tracker } from '@/lib/analytics';
import { useWalletReconnectStatus } from '@/components/providers/walletReconnectStatus';

const MapComponent = dynamic(() => import('@/components/features/MapComponent'), {
  ssr: false,
  loading: () => <Skeleton width="100%" height="100%" />,
});

// Map-only route. The AR view lives on `/ar/[[...coords]]` (Issue #80) where
// strict COOP/COEP unlock `crossOriginIsolated` for WASM multi-threading.
// ViewToggle navigates between the two routes via the Next.js router.
export default function Home() {
  const params = useParams<{ coords?: string[] }>();
  const urlCoordinates = useURLCoordinates(params.coords);

  // Check if URL path looks like coordinate URL (starts with @ or %40)
  // Need to handle URL-encoded @ symbol (%40) from some browsers/routers
  const firstCoord = params.coords?.[0];
  const decodedFirstCoord = firstCoord ? decodeURIComponent(firstCoord) : undefined;
  const expectingUrlCoordinates = !!decodedFirstCoord?.startsWith('@');

  const dispatch = useDispatch();
  const isOrientationSupported = useDeviceOrientationSupport();
  const arPermissionDenied = useSelector(selectArPermissionDenied);
  const lastZoom = useSelector(selectLastMapZoom);
  const [infoDialogOpen, setInfoDialogOpen] = useState(false);

  // Keep Redux viewMode aligned with the URL for any consumer that still
  // reads it. The AR page asserts 'ar' on its own mount, so the last route
  // to mount wins — matching the URL exactly.
  useEffect(() => {
    dispatch(setViewMode('map'));
  }, [dispatch]);

  // Analytics: replay the view_mode_changed event persisted just before the hard
  // navigation INTO this map route (the AR→Map toggle, the popup-wallet guard, or
  // the AR fallback redirect). Read-and-clear → exactly-once + StrictMode-safe.
  useEffect(() => {
    const pending = consumePendingViewModeChange();
    if (pending) {
      tracker.track('view_mode_changed', {
        from_mode: pending.from,
        to_mode: pending.to,
        // Which AR engine this build routes to (attribute of the transition;
        // the mode domain stays 'map'|'ar').
        ar_engine: AR_ENGINE,
      });
    }
  }, []);

  // Issue #100 / #135: cross-boundary new-mint handoff. When the AR popup-wallet
  // guard redirected the user from /ar with `flow: 'new'`, this page is the
  // landing point. We:
  //   1. Wait for the wallet connection to settle before opening. Opening
  //      NewMintModal mid-reconnect would briefly show `isConnected=false`, and
  //      `handleSubmit` would route to the off-chain Light path — silently
  //      dropping the user's mint intent. Two gates:
  //        a. wagmi `status` (covers wagmi's own reconnect/connect in-flight), and
  //        b. `reconnectSettled` from WalletReconnectProvider (Issue #135) — covers
  //           the window where wagmi `status` is already 'disconnected' but NOROSI's
  //           custom useWalletReconnect is about to run / in flight. Both must pass.
  //      If reconnect ultimately fails (status 'disconnected' + settled), we still
  //      open the modal — Light is the only flow available (Phase 1 fallback).
  //   2. Consume the `?action=mint` query exactly once. The URL flag is
  //      removed via replaceState so refresh / share / back buttons don't
  //      re-fire the auto-open. (The sessionStorage leg of this intent — the
  //      Issue #100 popup-wallet guard's handoff from the ONNX /ar route —
  //      was retired in #286; the query param stays as a deep-link entry.)
  //   3. Dispatch `norosi:open-new-mint` one rAF later so ClientLayout's
  //      listener is guaranteed to be mounted (the listener registers on
  //      ClientLayout's top-level useEffect, which runs *after* this child
  //      effect per React's bottom-up effect ordering — synchronous
  //      dispatch would miss it).
  const { status } = useAccount();
  const { reconnectSettled } = useWalletReconnectStatus();
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (status === 'reconnecting' || status === 'connecting') return;
    // #135: hold until the custom reconnect has settled. MUST sit above the
    // read-and-clear of the URL flag so the intent survives the wait and is
    // consumed exactly once when reconnectSettled flips true.
    if (!reconnectSettled) return;

    const url = new URL(window.location.href);
    if (url.searchParams.get('action') !== 'mint') return;

    url.searchParams.delete('action');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);

    // NOTE: deliberately no cleanup that cancels this rAF. Real-browser
    // verification (PR #131) showed wagmi sometimes transitions
    // `'disconnected' → 'connected'` shortly after we consume the intent
    // (Base Account auto-reconnect completes). The effect cleanup would
    // then cancel the in-flight rAF, AND the next effect run early-returns
    // because the URL-flag consume is read-and-clear, so the modal would
    // silently never open. Letting rAF complete unconditionally is safe —
    // it dispatches one custom event and exits.
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('norosi:open-new-mint'));
    });
  }, [status, reconnectSettled]);

  // Track time spent on home page (fires on unmount with total duration)
  useTimingTracker('map_view', { viewport_zoom: lastZoom ?? 0 });

  const handleOpenInfo = useCallback(() => setInfoDialogOpen(true), []);

  return (
    <>
      <main className="fixed inset-0" style={getLayoutPadding()}>
        <div className="w-full h-full relative">
          <MapComponent
            urlCoordinates={urlCoordinates}
            expectingUrlCoordinates={expectingUrlCoordinates}
          />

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
