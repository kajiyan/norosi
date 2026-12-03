'use client';

import { useState, useEffect } from 'react';
import { isMobileDevice } from '@/lib/platform/isMobileDevice';

/**
 * Detects whether the AR (DeviceOrientation) flow should be exposed in the UI.
 *
 * Returns:
 *   - true  : supported device — ViewToggle / AR entry points may be shown
 *   - false : unsupported (e.g. desktop without IMU, or DeviceOrientationEvent missing)
 *   - null  : still detecting (during SSR or the very first render)
 *
 * iOS 13+ Safari note:
 *   iOS only fires `deviceorientation` after
 *   `DeviceOrientationEvent.requestPermission()` is granted from a user gesture.
 *   The previous "wait for an event, default to false on timeout" detection
 *   would lock to false on iPhone and hide the AR toggle, since the
 *   permission request lives inside ARView and ARView can only be mounted via
 *   that very toggle (deadlock). We therefore treat the presence of
 *   `requestPermission` on a phone, tablet or other touch device as a
 *   capability signal and surface the UI immediately; the actual grant is
 *   requested at the moment the user taps the toggle. Chrome now ships
 *   `requestPermission` on every platform, desktop included, so it is not enough
 *   on a desktop without touch input: that one still has to pass the event probe
 *   below. The probe only works while the motion permission is already granted
 *   (Chrome's current default) — the spec dispatches no events before that —
 *   which is why touch devices (iPadOS, Windows and ChromeOS convertibles all
 *   present desktop UAs) are not probed.
 *
 * Non-iOS path:
 *   keep the event-based probe so true desktop browsers (no IMU) collapse to
 *   false. Timeout is 2s to absorb slower sensor warm-up on some Android/Mac
 *   devices.
 */
export function useDeviceOrientationSupport(): boolean | null {
  const [isSupported, setIsSupported] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') {
      // SSR / hydration: keep null so the hook caller does not flicker.
      return;
    }
    if (!window.DeviceOrientationEvent) {
      setIsSupported(false);
      return;
    }

    // Phone/tablet/touch capability signal (iOS 13+, and Chrome's permission API)
    // — permission is requested later by ViewToggle / DeviceOrientationControls
    // under a user gesture.
    const reqPerm = (
      window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<PermissionState>;
      }
    ).requestPermission;
    // `> 1` as in isIPadDesktopUa: some desktops (pen digitizers, remote desktop) report 1.
    if (typeof reqPerm === 'function' && (isMobileDevice() || navigator.maxTouchPoints > 1)) {
      setIsSupported(true);
      return;
    }

    // Everything else (desktops without touch included): probe for actual sensor readings.
    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        setIsSupported(false);
      }
    }, 2000);

    const handler = (e: DeviceOrientationEvent) => {
      if (!resolved && (e.alpha !== null || e.beta !== null || e.gamma !== null)) {
        resolved = true;
        clearTimeout(timeout);
        setIsSupported(true);
        window.removeEventListener('deviceorientation', handler);
      }
    };

    window.addEventListener('deviceorientation', handler);

    return () => {
      clearTimeout(timeout);
      window.removeEventListener('deviceorientation', handler);
    };
  }, []);

  return isSupported;
}
