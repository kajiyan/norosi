'use client';

import React, { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useDispatch, useSelector } from 'react-redux';
import { selectLastMapViewport, setArPermissionDenied } from '@/lib/slices/sensorSlice';
import { buildCoordinateUrl } from '@/lib/coordinateUrl';
import { splitLocale } from '@/i18n/config';
import { CircleButton } from '@/components/ui/CircleButton';
import { ArIcon, MapIcon } from '@/components/ui/Icons';
import { logger } from '@/lib/logger';
import { tracker } from '@/lib/analytics';
import { usePathname, useRouter } from '@/i18n/navigation';
import { AR_ENGINE, buildArPath, buildMapPath } from '@/lib/navigation/arBoundary';

type RequestPermissionFn = () => Promise<PermissionState>;
type ViewModeName = 'map' | 'ar';

/**
 * iOS 13+ Safari requires DeviceOrientationEvent.requestPermission() to be
 * invoked from a user gesture before any motion event fires. We perform the
 * request here, at the moment the user taps to switch to AR, so the same tap
 * both opens the iOS native motion prompt and (on grant) triggers route
 * navigation. The `await` between the click and `router.push` is fine —
 * iOS only requires the `requestPermission()` call itself to be inside the
 * user-gesture stack, which it is.
 */
export function getIOSRequestPermission(): RequestPermissionFn | null {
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
  const router = useRouter();
  const pathname = usePathname(); // without the locale prefix
  const t = useTranslations('Shell.map');
  const isOnAr = pathname?.startsWith('/ar') ?? false;
  const lastMapViewport = useSelector(selectLastMapViewport);

  const toggle = useCallback(async () => {
    // From window.location, not usePathname()/useParams(): the map rewrites its URL on
    // every pan outside Next's router (useMapNavigation), so only the browser has the
    // position. buildArPath / buildMapPath keep just the `@lat,lon[,zoomz]` segment (the
    // `ar` one is dropped).
    let coords = splitLocale(window.location.pathname).path.split('/');
    // While an NFT is selected the map's URL is `/?select=<tokenId>`, with no position:
    // carry the viewport the map saved (seeded at mount, updated on every move), so AR
    // and the way back keep the place.
    if (!isOnAr && !coords.some((s) => /^(@|%40)/.test(s)) && lastMapViewport) {
      const { latitude, longitude, zoom } = lastMapViewport;
      coords = buildCoordinateUrl(latitude, longitude, zoom).split('/');
    }
    // A client-side navigation (Issue #386): the Map and AR routes are siblings
    // under the same layout and ship identical headers, so Redux, the wallet
    // connection and the layout chrome survive the switch. The analytics event
    // is fired inline — nothing tears the page down before it reaches the
    // dataLayer. `router` adds the locale prefix (next-intl).
    const go = (from: ViewModeName, to: ViewModeName, href: string) => {
      tracker.track('view_mode_changed', { from_mode: from, to_mode: to, ar_engine: AR_ENGINE });
      router.push(href);
    };

    // AR → Map: no preflight needed.
    if (isOnAr) {
      go('ar', 'map', buildMapPath(coords));
      return;
    }

    // Map → AR
    const requestPermission = getIOSRequestPermission();
    if (!requestPermission) {
      // Non-iOS: no motion-permission gesture is needed.
      go('map', 'ar', buildArPath(coords));
      return;
    }

    // iOS: open native permission dialog first
    try {
      const result = await requestPermission();
      if (result === 'granted') {
        // Recover from a previously-denied state (e.g. user re-enabled in Settings)
        dispatch(setArPermissionDenied(false));
        go('map', 'ar', buildArPath(coords));
      } else {
        logger.info('ViewToggle', 'iOS motion permission not granted', { result });
        dispatch(setArPermissionDenied(true));
      }
    } catch (e) {
      logger.warn('ViewToggle', 'iOS motion permission request threw', {
        msg: (e as Error)?.message,
      });
      dispatch(setArPermissionDenied(true));
    }
  }, [dispatch, isOnAr, router, lastMapViewport]);

  return (
    <CircleButton
      icon={isOnAr ? <MapIcon /> : <ArIcon />}
      aria-label={isOnAr ? t('switchToMap') : t('switchToAr')}
      size="sm"
      variant="white"
      onClick={toggle}
    />
  );
}
