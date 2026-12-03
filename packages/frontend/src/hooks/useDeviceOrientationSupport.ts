'use client';

import { useState, useEffect } from 'react';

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
 *   `requestPermission` as a capability signal and surface the UI immediately;
 *   the actual grant is requested at the moment the user taps the toggle.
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

    // iOS 13+ Safari capability signal — permission is requested later by
    // ViewToggle / DeviceOrientationControls under a user gesture.
    const reqPerm = (
      window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<PermissionState>;
      }
    ).requestPermission;
    if (typeof reqPerm === 'function') {
      setIsSupported(true);
      return;
    }

    // Non-iOS path: probe for actual event firing.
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
