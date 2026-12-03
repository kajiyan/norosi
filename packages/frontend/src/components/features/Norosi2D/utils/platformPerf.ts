/**
 * @fileoverview Platform-specific performance helpers for Norosi2D
 *
 * WHY THIS EXISTS: the smoke look is produced by an SVG reference filter
 * (`canvas.style.filter = url(#...)`, see hooks/useFilter.ts). WebKit on
 * iOS/iPadOS executes CSS reference filters in SOFTWARE on the CPU (the
 * CoreImage-accelerated path is gated behind the default-off
 * `AcceleratedFiltersEnabled` preference through Safari 26), and because the
 * chain contains blur/morphology/tile ("moves pixels" primitives) EVERY canvas
 * repaint re-runs the whole 7-primitive chain over the full filter region at
 * deviceScaleFactor resolution (WebKit bug 269905: no cross-frame caching for
 * CSS reference filters on HTML elements). Halving the repaint frequency
 * therefore halves the dominant per-frame cost on iOS.
 *
 * Blink/Skia (Chrome) runs the same filter on the GPU, so non-iOS platforms
 * keep the uncapped frame rate. Desktop macOS Safari shares the software path
 * but has enough CPU headroom and is intentionally NOT gated here.
 */

import { IOS_ANIMATION_FPS_CAP } from '../constants';

/** Cached detection result (UA parsing is not free; value never changes at runtime) */
let cachedIsIOSWebKit: boolean | null = null;

/**
 * Detects iOS/iPadOS WebKit (every browser on iOS uses WebKit)
 *
 * @remarks
 * iPadOS 13+ reports a macOS UA ("MacIntel"); it is distinguished from real
 * macs via maxTouchPoints. Same pattern as TextMarquee.tsx.
 */
export function isIOSWebKit(): boolean {
  if (cachedIsIOSWebKit !== null) return cachedIsIOSWebKit;
  if (typeof navigator === 'undefined') return false; // SSR: don't cache

  cachedIsIOSWebKit =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);

  return cachedIsIOSWebKit;
}

/**
 * Test helper: clears the cached platform detection
 */
export function clearPlatformPerfCache(): void {
  cachedIsIOSWebKit = null;
  cachedWebGL2 = null;
  cachedSmokeRendererMode = null;
}

/**
 * How the smoke post-processing is rendered
 * - 'webgl': GPU post-process pipeline (Issue #290) — no CSS reference filter
 * - 'css': the original SVG reference filter via canvas.style.filter
 */
export type SmokeRendererMode = 'webgl' | 'css';

let cachedWebGL2: boolean | null = null;
let cachedSmokeRendererMode: SmokeRendererMode | null = null;

/**
 * Probes WebGL2 availability with a scratch canvas (cached)
 */
export function isWebGL2Available(): boolean {
  if (cachedWebGL2 !== null) return cachedWebGL2;
  if (typeof document === 'undefined') return false; // SSR: don't cache

  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    cachedWebGL2 = gl !== null;
    // Free the scratch context immediately (iOS has a small context pool)
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    cachedWebGL2 = false;
  }
  return cachedWebGL2;
}

/**
 * Selects the smoke renderer for this page load
 *
 * @remarks
 * Default: WebGL only on iOS WebKit — the platform where the CSS reference
 * filter runs in software (see file header). Other platforms keep the
 * battle-tested CSS path until the WebGL look has soaked.
 *
 * QA override via query param (full page load only, not SPA navigations):
 * `?smoke=webgl` / `?smoke=css`. The desktop parity harness relies on this.
 *
 * This is the INITIAL mode: Norosi2D downgrades webgl → css at runtime if
 * pipeline creation fails or the GL context is lost.
 */
export function getSmokeRendererMode(): SmokeRendererMode {
  if (cachedSmokeRendererMode !== null) return cachedSmokeRendererMode;
  if (typeof window === 'undefined') return 'css'; // SSR: don't cache

  const override = new URLSearchParams(window.location.search).get('smoke');
  if (override === 'webgl' || override === 'css') {
    cachedSmokeRendererMode = override === 'webgl' && !isWebGL2Available() ? 'css' : override;
    return cachedSmokeRendererMode;
  }

  cachedSmokeRendererMode = isIOSWebKit() && isWebGL2Available() ? 'webgl' : 'css';
  return cachedSmokeRendererMode;
}

/**
 * Returns the default minimum interval between animation frames in seconds,
 * or null for no cap (platform renders reference filters on the GPU)
 */
export function getDefaultFrameInterval(): number | null {
  return isIOSWebKit() ? 1 / IOS_ANIMATION_FPS_CAP : null;
}

/**
 * Creates a timestamp-gated frame limiter
 *
 * @param intervalSeconds - Minimum seconds between rendered frames (null = no cap)
 * @returns Gate function: pass the current time in seconds, get whether to render
 *
 * @remarks
 * Uses interval accumulation (`lastRenderTime += interval`) so the average rate
 * stays exact regardless of rAF cadence (60Hz vs 120Hz ProMotion). If the clock
 * falls more than one interval behind (tab suspension, long main-thread stall)
 * it snaps to the current time instead of rendering a catch-up burst.
 */
export function createFrameGate(intervalSeconds: number | null): (timeSeconds: number) => boolean {
  if (intervalSeconds === null || intervalSeconds <= 0) {
    return () => true;
  }

  // Tolerance for float accumulation at the interval boundary (e.g. rAF
  // timestamps summing to 2/60 vs an interval of 1/30 differ by 1 ulp)
  const EPSILON = 1e-6;
  let lastRenderTime: number | null = null;

  return (timeSeconds: number): boolean => {
    if (lastRenderTime === null) {
      lastRenderTime = timeSeconds;
      return true;
    }

    if (timeSeconds - lastRenderTime + EPSILON < intervalSeconds) {
      return false;
    }

    lastRenderTime += intervalSeconds;
    if (timeSeconds - lastRenderTime + EPSILON >= intervalSeconds) {
      lastRenderTime = timeSeconds;
    }
    return true;
  };
}
