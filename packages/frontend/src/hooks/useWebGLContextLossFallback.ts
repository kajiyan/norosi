import { useEffect, useRef } from 'react';

import { RECOVERY_CONFIG } from '@/config/gpsConfig';
import { logger } from '@/lib/logger';

// Issue #66: Detect repeated WebGL context losses on iPhone Safari iOS 17+
// (WebKit bug #261331 / #262628) and surface a fallback to the caller before
// the user lands in a Canvas-remount loop ending with "問題が繰り返し起きました".
// The hook owns only the rolling window + threshold accounting; the caller
// supplies the recovery / fallback handlers so this stays decoupled from the
// route, navigation, and toast layers (testable in isolation).
export interface UseWebGLContextLossFallbackOptions {
  // Existing single-loss recovery handler (e.g., Canvas remount). Invoked for
  // every `webglcontextlost` UNTIL the threshold fires; afterwards it is
  // suppressed so the caller does not keep trying a doomed remount.
  onSingleLoss: () => void;
  // Fallback handler when CONTEXT_LOSS_THRESHOLD events occur within
  // CONTEXT_LOSS_WINDOW_MS. Caller is expected to leave AR view (e.g.,
  // dispatch(setViewMode('map'))) — the hook itself performs no navigation.
  onThresholdExceeded: (info: { count: number; windowMs: number }) => void;
  // Called when `webglcontextrestored` fires (browser auto-restore). Lets the
  // caller cancel any recovery work scheduled by `onSingleLoss` (e.g., a
  // pending Canvas remount timeout) so a quickly-restored context is not torn
  // down by a stale timer. Without this, transient losses produce unnecessary
  // remount churn and can race with the threshold-exceeded redirect path
  // (Codex P2 on PR #110).
  onRestored?: () => void;
  // Reset the rolling window on `webglcontextrestored`. Defaults to `false`
  // because WebKit on iOS often restores then re-loses within seconds; keeping
  // the counter live surfaces that pattern faster. Opt in to reset only when
  // the caller is confident a successful restore means stable state.
  resetOnRestored?: boolean;
}

export function useWebGLContextLossFallback(
  canvasElement: HTMLCanvasElement | null,
  options: UseWebGLContextLossFallbackOptions,
): void {
  const { onSingleLoss, onThresholdExceeded, onRestored, resetOnRestored = false } = options;
  const timestampsRef = useRef<number[]>([]);
  const fallbackFiredRef = useRef(false);

  useEffect(() => {
    if (!canvasElement) return;

    const onLost = (event: Event) => {
      event.preventDefault();

      // Once we have given up on AR and dispatched the fallback, drop further
      // losses on the floor — the caller is mid-navigation and a remount now
      // would only delay the redirect or fight the route change.
      if (fallbackFiredRef.current) {
        return;
      }

      logger.warn('ARView', 'WebGL context lost');

      const now = Date.now();
      const cutoff = now - RECOVERY_CONFIG.CONTEXT_LOSS_WINDOW_MS;
      timestampsRef.current = [...timestampsRef.current.filter((t) => t > cutoff), now];

      if (timestampsRef.current.length >= RECOVERY_CONFIG.CONTEXT_LOSS_THRESHOLD) {
        fallbackFiredRef.current = true;
        const info = {
          count: timestampsRef.current.length,
          windowMs: RECOVERY_CONFIG.CONTEXT_LOSS_WINDOW_MS,
        };
        logger.warn('ARView', 'context-loss-fallback', info);
        onThresholdExceeded(info);
        return;
      }

      onSingleLoss();
    };

    const onRestoredInternal = () => {
      logger.info('ARView', 'WebGL context restored');
      if (resetOnRestored) {
        timestampsRef.current = [];
      }
      // Notify caller AFTER the logger/reset above so caller-side cleanup
      // (e.g., cancelling a pending Canvas remount timeout) runs on the same
      // tick. If the caller throws, the throw propagates and the listener
      // remains attached for the next event.
      onRestored?.();
    };

    canvasElement.addEventListener('webglcontextlost', onLost as EventListener, false);
    canvasElement.addEventListener(
      'webglcontextrestored',
      onRestoredInternal as EventListener,
      false,
    );
    return () => {
      canvasElement.removeEventListener('webglcontextlost', onLost as EventListener);
      canvasElement.removeEventListener(
        'webglcontextrestored',
        onRestoredInternal as EventListener,
      );
    };
  }, [canvasElement, onSingleLoss, onThresholdExceeded, onRestored, resetOnRestored]);
}
