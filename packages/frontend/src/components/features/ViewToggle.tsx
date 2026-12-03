'use client';

import React, { useCallback } from 'react';
import { useParams, usePathname } from 'next/navigation';
import { useDispatch } from 'react-redux';
import { setArPermissionDenied, setArPermissionGranted } from '@/lib/slices/sensorSlice';
import { CircleButton } from '@/components/ui/CircleButton';
import { ArIcon, MapIcon } from '@/components/ui/Icons';
import { logger } from '@/lib/logger';
import {
  buildArPath,
  buildMapPath,
  hardNavigate,
  setIosPermissionHandoff,
  setPendingViewModeChange,
} from '@/lib/navigation/arBoundary';

type RequestPermissionFn = () => Promise<PermissionState>;

/**
 * iOS 13+ Safari requires DeviceOrientationEvent.requestPermission() to be
 * invoked from a user gesture before any motion event fires. We perform the
 * request here, at the moment the user taps to switch to AR, so the same tap
 * both opens the iOS native motion prompt and (on grant) triggers route
 * navigation. The `await` between the click and `hardNavigate` is fine —
 * iOS only requires the `requestPermission()` call itself to be inside the
 * user-gesture stack, which it is.
 */
function getIOSRequestPermission(): RequestPermissionFn | null {
  if (typeof window === 'undefined' || !window.DeviceOrientationEvent) return null;
  const fn = (
    window.DeviceOrientationEvent as unknown as {
      requestPermission?: RequestPermissionFn;
    }
  ).requestPermission;
  return typeof fn === 'function' ? fn.bind(window.DeviceOrientationEvent) : null;
}

export default function ViewToggle() {
  const dispatch = useDispatch();
  const pathname = usePathname();
  const params = useParams<{ coords?: string[] }>();
  // Intentionally loose: matches BOTH AR routes (`/ar` = ONNX, `/ar8` =
  // 8th Wall) so the AR→Map direction works regardless of engine. The Map→AR
  // direction picks the engine inside buildArPath (see AR_ENGINE).
  const isOnAr = pathname?.startsWith('/ar') ?? false;

  const toggle = useCallback(async () => {
    const coords = Array.isArray(params.coords) ? params.coords : undefined;

    // AR → Map: no preflight needed. Hard navigation is required because the
    // two routes carry different COOP headers; soft navigation would keep
    // /ar's `crossOriginIsolated`-enabling COOP in the browsing context,
    // preventing wallet popups on / from communicating via window.opener.
    // See lib/navigation/arBoundary.ts for the full rationale.
    if (isOnAr) {
      // Analytics: persist the transition; replayed once on the map page's mount
      // (hardNavigate would race a tracker.track call and drop the event).
      setPendingViewModeChange('ar', 'map');
      hardNavigate(buildMapPath(coords));
      return;
    }

    // Map → AR
    const requestPermission = getIOSRequestPermission();
    if (!requestPermission) {
      // Non-iOS: switch immediately (DeviceOrientationControls needs no permission)
      setPendingViewModeChange('map', 'ar');
      hardNavigate(buildArPath(coords));
      return;
    }

    // iOS: open native permission dialog first
    try {
      const result = await requestPermission();
      if (result === 'granted') {
        // Recover from a previously-denied state (e.g. user re-enabled in Settings)
        dispatch(setArPermissionDenied(false));
        // Hand off the grant so DeviceOrientationControls can skip its click wait
        // (= 3rd-stage iOS deadlock fix). The Redux dispatch is in-memory only
        // and would be wiped by the hard navigation below; persist the grant in
        // sessionStorage so /ar can re-hydrate it on mount and the user
        // doesn't have to tap a second time to wake up motion sensors.
        dispatch(setArPermissionGranted(true));
        setIosPermissionHandoff();
        setPendingViewModeChange('map', 'ar');
        hardNavigate(buildArPath(coords));
      } else {
        logger.info('ViewToggle', 'iOS motion permission not granted', { result });
        dispatch(setArPermissionDenied(true));
        dispatch(setArPermissionGranted(false));
      }
    } catch (e) {
      logger.warn('ViewToggle', 'iOS motion permission request threw', {
        msg: (e as Error)?.message,
      });
      dispatch(setArPermissionDenied(true));
      dispatch(setArPermissionGranted(false));
    }
  }, [dispatch, isOnAr, params.coords]);

  return (
    <CircleButton
      icon={isOnAr ? <MapIcon /> : <ArIcon />}
      aria-label={isOnAr ? 'Switch to Map view' : 'Switch to AR view'}
      size="sm"
      variant="white"
      onClick={toggle}
    />
  );
}
