/**
 * Platform UA helpers shared across features.
 *
 * `isMobileDevice` was extracted from `useVideoStream.ts` (its original home)
 * so that non-AR chunks can import it without pulling in three.js — that hook's
 * module top-level does `import * as THREE from 'three'` and the package has no
 * `sideEffects` field, so importing from there drags three.js into any consumer
 * chunk. `useVideoStream.ts` re-exports this function, keeping existing AR
 * consumers (`Ar8NftBridge.tsx`) source-compatible.
 *
 * Both helpers are SSR-safe (return `false` without `navigator`), but they are
 * UA snapshots — call them inside effects/handlers, not at module scope.
 */

/**
 * Mobile UA 判定 (iOS / Android / その他既知のモバイル系)。
 * Issue #63 / NFT mobile cap で AR 描画コストを調整するために共有 export。
 */
export const isMobileDevice = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
};

/**
 * iPadOS presenting a desktop UA ("Request Desktop Website" is the iPadOS
 * Safari default): the UA string contains no "iPad", but the platform reports
 * `MacIntel` with a multi-touch screen — real Macs report `maxTouchPoints` 0.
 * Same heuristic as `Genkouyoushi/utils/platformDetection.ts` `isIOS()`.
 *
 * Kept separate from `isMobileDevice` on purpose: AR consumers rely on the
 * historical regex-only behavior, and widening it would silently change their
 * device caps. Combine as `isMobileDevice() || isIPadDesktopUa()` where a
 * desktop-only guarantee is needed (e.g. MetaMask-extension detection).
 */
export const isIPadDesktopUa = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
};
