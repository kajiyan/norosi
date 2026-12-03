'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';

import { logger } from '@/lib/logger';
import { setArPermissionDenied, setViewMode } from '@/lib/slices/sensorSlice';
import { useToast } from '@/components/ui/Toast';
import { useWebGLContextLossFallback } from '@/hooks/useWebGLContextLossFallback';
import type { NearbyNFT } from '@/hooks/useNearbyNFTs';

import { attachGpsDebug, type GpsDebugCleanup } from './gpsDebug';
import type { NorosiPlacement } from './norosiPlacement';
import { attachVendorCssNeutralizer, scrubVendorGlobalCss } from './vendorCssNeutralizer';
import { attachAr8EngineTheme } from './ar8EngineTheme';

// The React data bridge (→ onNfts), rendered only when the engine boots
// (ENGINE_8THWALL) so onnx/CI builds never pull the data path chunk. The SYNTHETIC
// variant does NOT call useNearbyNFTs (no subgraph fetch) — a pure fixture; the
// real variant does.
const NFT_SYNTHETIC = process.env.NEXT_PUBLIC_AR8_NFT_SYNTHETIC === '1';
const Ar8NftBridge = dynamic(
  () => (NFT_SYNTHETIC ? import('./Ar8NftBridgeSynthetic') : import('./Ar8NftBridge')),
  { ssr: false },
);
// The NFTDetailPanel overlay (Redux selection → panel), rendered only when the
// engine boots so onnx/CI builds never pull the detail-panel chunk.
const Ar8DetailOverlay = dynamic(() => import('./Ar8DetailOverlay'), { ssr: false });

/**
 * ARView8 — the 8th Wall Sky Effects AR view (the `/ar` route; the module's
 * AR8 name records its /ar8-era lineage).
 *
 * Post-GO (2026-07-06, see ar8/README.md): the migration decision is made — this
 * is the production 8th Wall implementation, pending Phase-6 parity and the
 * Phase-7 ViewToggle wiring. The full NFT path (GPS → Redux → useNearbyNFTs →
 * placement → billboard → tap → NFTDetailPanel) runs whenever the engine boots;
 * it is no longer behind a debug flag.
 *
 * Boots the SELF-HOSTED 8th Wall engine (vendored under `public/vendor/8thwall/`,
 * git-lfs) and renders the production-faithful sky scene: the REAL camera sky
 * stays visible (the sky layer has no background, so its render target clears
 * transparent) and only Norosi/NFT content composites into the segmented sky
 * region — the same result as `/ar`. It is a client component loaded via
 * `dynamic(ssr: false)` because the engine owns the camera + WebGL context + run
 * loop via `XR8.run()` and depends on `window`. `/ar` (ONNX) is untouched.
 *
 * Binding decision (plan §5.1 / ar8/README.md): the **A-Frame** binding
 * (`<a-scene xrlayers>` + `<a-entity xrlayerscene="name: sky">`) is used because it
 * is the one device-verified in `public/ar8-poc/index.html` — the lowest-risk path.
 * The vanilla `XR8.Threejs` binding and the unproven R3F bridge (Option B) are not
 * pursued.
 *
 * The `xrloaded`-gate (plan / ar8-poc): xr.js defines `window.XR8` via an internal
 * async chunk import that can lose a race against A-Frame's component init on a
 * slower self-hosted delivery → `Can't find variable: XR8` and the sky composites
 * over a default region. So we do NOT put the scene in the initial DOM: we inject
 * the engine scripts, then build the `<a-scene>` ONLY after the engine's `xrloaded`
 * event (window.XR8 ready), with a `window.XR8` polling safety-net.
 *
 * Flag: the engine boots ONLY when `NEXT_PUBLIC_AR_ENGINE === '8thwall'`. Any other
 * value (default / `onnx`) renders the placeholder and performs NO network fetch,
 * so the `/ar8` startup smoke test stays green without shipping/booting a
 * proprietary binary in CI. This is the SAME flag the Phase-7 ViewToggle will use
 * as the engine-boot gate (no second engine flag).
 *
 * Navigation contract: leaving `/ar8` — via a hard reload OR an in-app soft
 * navigation (the global ClientLayout chrome renders `<Link>`s over the scene) —
 * runs the cleanup, which calls `XR8.stop()` to release the camera MediaStream +
 * render loop. Without that, a soft-nav-away would leave the camera running
 * (Codex P1). The engine module + injected scripts stay resident, so a remount
 * restarts via the new scene's `XR8.run()`. React StrictMode is off
 * (`reactStrictMode: false`), so the only remount the guards cover is a genuine
 * route re-enter / re-keyed parent with the engine left resident.
 */

const ENGINE_8THWALL = process.env.NEXT_PUBLIC_AR_ENGINE === '8thwall';
// Opt-in Gate-3 GPS-placement debug aid — see ./gpsDebug. Default off; on adds
// N/E/S/W world markers + a GPS/heading HUD on top of the production scene.
const GPS_DEBUG = process.env.NEXT_PUBLIC_AR8_GPS_DEBUG === '1';
// Opt-in Norosi render debug aid (Gate 4 heritage) — adds one static production
// smoke shader to the sky layer at a fixed offset. Default off.
const NOROSI_DEBUG = process.env.NEXT_PUBLIC_AR8_NOROSI_DEBUG === '1';

// Self-hosted engine scripts, loaded in THIS order: 8frame defines AFRAME;
// xrextras + landing-page register A-Frame components; xr.js boots window.XR8 and
// fires `xrloaded`. (Same set as the verified PoC, incl. the SLAM preload on
// xr.js — see loadScriptsInOrder.)
const ENGINE_SCRIPTS = [
  '/vendor/8thwall/8frame-1.5.0.min.js',
  '/vendor/8thwall/xrextras/xrextras.js',
  '/vendor/8thwall/landing-page/landing-page.js',
  '/vendor/8thwall/xr/xr.js',
] as const;

const ENGINE_TIMEOUT_MS = 20000;

const ERROR_ASSETS = 'The 8th Wall engine assets under /vendor/8thwall/ failed to load.';
const ERROR_INIT = 'The 8th Wall engine didn’t finish initializing. Reload the page to try again.';

declare global {
  interface Window {
    XR8?: unknown;
  }
}

type Status = 'placeholder' | 'loading' | 'ready' | 'error';

export default function ARView8() {
  const containerRef = useRef<HTMLDivElement>(null);
  // The exact <a-scene> node we appended — removed by reference in cleanup (a
  // re-query through containerRef could miss it after a ref swap) and used as the
  // per-mount "already started" guard.
  const sceneRef = useRef<HTMLElement | null>(null);
  const [status, setStatus] = useState<Status>(ENGINE_8THWALL ? 'loading' : 'placeholder');
  const [errorMsg, setErrorMsg] = useState('');
  // The imperative placement's setNFTs, captured once attached; the bridge pushes the
  // nearby-NFT diff through it. nftBridgeReady gates rendering the bridge until then.
  const placementSetNftsRef = useRef<NorosiPlacement['setNFTs'] | null>(null);
  const [nftBridgeReady, setNftBridgeReady] = useState(false);
  const handleNfts = useCallback((nfts: NearbyNFT[]) => {
    placementSetNftsRef.current?.(nfts);
  }, []);
  const dispatch = useDispatch();
  const { addToast } = useToast();

  // Issue #66 parity — WebGL context-loss handling. The accounting (rolling
  // 30 s window, threshold 3) is the SAME hook /ar uses, attached to the
  // engine's canvas (populated by A-Frame at `renderstart`, captured below).
  // The two callbacks differ from /ar only where the engine forces it:
  //  - single loss: /ar remounts its R3F <Canvas> (canvasKey) for a fresh
  //    context; that lever does not exist here — the engine owns the context,
  //    and 8frame's bundled Three.js already preventDefault()s the loss and
  //    re-initialises GL state on the browser's auto-restore. XR8.pause()/
  //    resume() semantics on a LOST context are unverified, so they are
  //    deliberately NOT invoked. Single losses are therefore left to the
  //    engine + browser (no-op here); the hook still counts them.
  //  - threshold: identical to /ar — toast, then setViewMode('map') after a
  //    ~300 ms display window; the route-level fallback effect in the /ar8
  //    page performs the actual hardReplace exit (same as the permission
  //    fallbacks).
  const [engineCanvas, setEngineCanvas] = useState<HTMLCanvasElement | null>(null);
  const onContextLossThresholdExceeded = useCallback(() => {
    addToast({
      type: 'warning',
      message: 'AR view became unstable. Switched to Map view.',
      duration: 6000,
    });
    window.setTimeout(() => {
      dispatch(setViewMode('map'));
    }, 300);
  }, [addToast, dispatch]);
  const noopContextLoss = useCallback(() => {}, []);
  useWebGLContextLossFallback(engineCanvas, {
    onSingleLoss: noopContextLoss,
    onThresholdExceeded: onContextLossThresholdExceeded,
  });

  useEffect(() => {
    if (!ENGINE_8THWALL) return;

    let cancelled = false;
    let pollId: ReturnType<typeof setInterval> | undefined;
    let gpsCleanup: GpsDebugCleanup | undefined;
    let placementCleanup: (() => void) | undefined;
    let nftPermClick: ((e: Event) => void) | undefined;
    const onXrLoaded = () => startScene();

    // Neutralize the vendored scripts' hostile GLOBAL CSS (xrextras injects an
    // unlayered `* { font-family: inherit; box-sizing: inherit }` that beats the
    // app's entire @layer'd Tailwind cascade — serif chrome on iOS Safari; see
    // ./vendorCssNeutralizer). Attached BEFORE the engine scripts so the head
    // observer scrubs the rule in the same microtask it is injected — the app
    // chrome never paints serif.
    const cssNeutralizerCleanup = attachVendorCssNeutralizer();
    // NOROSI theme for the engine's built-in UI (motion prompt / loading /
    // error chrome; hides the powered-by badge — license basis in the module).
    // Attached before the scripts so the theme <style> exists (and is kept
    // LAST in <head>) from the very first engine style injection.
    const engineThemeCleanup = attachAr8EngineTheme();

    // Inject the engine scripts sequentially (await each `load` before the next;
    // `async = false` is belt-and-suspenders). The `data-ar8-engine` marker makes
    // RE-injection idempotent on a remount: an existing tag is reused, never
    // re-executed (re-running xr.js would double-boot the engine). A reused tag
    // that is still mid-download is AWAITED via its own load/error — the
    // `data-ar8-loaded` flag distinguishes "injected" from "executed", so the
    // chain never resolves before xr.js has actually run (Codex P2).
    function loadScriptsInOrder(): Promise<void> {
      return ENGINE_SCRIPTS.reduce<Promise<void>>(
        (chain, src) =>
          chain.then(
            () =>
              new Promise<void>((resolve, reject) => {
                // On error, REMOVE the failed tag before rejecting: a dead <script>
                // never fires load/error again, so leaving it would hang the reuse
                // await on a later remount. Removing it lets the remount re-create
                // and re-attempt the load (Codex P2).
                const fail = (el: HTMLScriptElement) => {
                  el.remove();
                  reject(new Error(`load failed: ${src}`));
                };
                const existing = document.querySelector<HTMLScriptElement>(
                  `script[data-ar8-engine="${src}"]`,
                );
                if (existing) {
                  if (existing.dataset.ar8Loaded === '1') {
                    resolve();
                  } else {
                    existing.addEventListener(
                      'load',
                      () => {
                        scrubVendorGlobalCss();
                        resolve();
                      },
                      { once: true },
                    );
                    existing.addEventListener('error', () => fail(existing), { once: true });
                  }
                  return;
                }
                const s = document.createElement('script');
                s.src = src;
                s.async = false;
                s.dataset.ar8Engine = src;
                // World tracking (xrweb) needs the SLAM chunk, which the engine
                // only loads via this preload attribute (no runtime lazy-load).
                // The production NFT path world-anchors the Norosi, so SLAM is
                // always preloaded (the Gate-1 "sky-only, SLAM-free" build is no
                // longer a shipping configuration post-GO).
                if (src.endsWith('/xr/xr.js')) {
                  s.setAttribute('data-preload-chunks', 'slam');
                }
                s.addEventListener(
                  'load',
                  () => {
                    s.dataset.ar8Loaded = '1';
                    // Scrub right after THIS script evaluated (a classic script's
                    // load event fires post-execution). This — not the observer —
                    // is what covers scripts that finish AFTER an unmount: the
                    // cleanup disconnects the observer, but these resident tags
                    // keep loading and would otherwise re-inject the hostile
                    // global CSS onto the next route for the rest of the chain,
                    // or forever if a later script hangs (Codex P2).
                    scrubVendorGlobalCss();
                    resolve();
                  },
                  { once: true },
                );
                s.addEventListener('error', () => fail(s), { once: true });
                document.head.appendChild(s);
              }),
          ),
        Promise.resolve(),
      );
    }

    function startScene() {
      // sceneRef guards same-mount re-entry — the immediate XR8 check, the
      // `xrloaded` event, and the poll all funnel here; `cancelled` guards an
      // async resolve after unmount.
      if (cancelled || sceneRef.current) return;
      const container = containerRef.current;
      if (!container) return;
      if (pollId) clearInterval(pollId);
      window.removeEventListener('xrloaded', onXrLoaded);

      const scene = document.createElement('a-scene');
      // Camera-permission denial → Map fallback (faithful to /ar's intent in
      // `handleCameraError`: NotAllowedError sends the user back to the Map).
      // The engine owns the camera (no app getUserMedia to observe), but its
      // A-Frame binding re-emits the camera pipeline status object on the scene
      // as `camerastatuschange`. Only the documented `status` field is
      // guaranteed; denial is distinguished in two layers (Codex P2):
      //  1. The vendored xr.js maps getUserMedia NotAllowedError →
      //     `{ status: 'failed', reason: 'DENY_CAMERA' }` and forwards that
      //     object to the scene event unmodified (verified in the pinned
      //     bundle). A present non-DENY reason (NO_CAMERA / UNSPECIFIED) is a
      //     hardware/other fault → keep the engine's xrextras-runtime-error
      //     overlay, mirroring /ar where only the permission branch leaves.
      //  2. If `reason` is ABSENT (an engine variant that drops the internal
      //     field), fall back to the documented Permissions API: a 'denied'
      //     camera permission state confirms the denial.
      // The route-level effect in the /ar8 page then performs the actual
      // hardReplace → buildMapPath.
      scene.addEventListener('camerastatuschange', (e: Event) => {
        const detail = (e as CustomEvent<{ status?: string; reason?: string }>).detail;
        if (detail?.status !== 'failed') return;
        const denied = () => {
          console.log('[VIEW_SWITCH] Camera permission denied → fallback to MapView');
          dispatch(setArPermissionDenied(true));
          dispatch(setViewMode('map'));
        };
        if (detail.reason === 'DENY_CAMERA') {
          denied();
          return;
        }
        if (detail.reason != null) return; // non-permission fault → engine overlay
        // try/catch around the CALL as well as .catch() on the promise: WebIDL
        // says promise-returning methods convert sync throws into rejections,
        // but polyfilled/older implementations may throw synchronously on an
        // unsupported permission name (Codex P3) — either way the overlay stays.
        try {
          navigator.permissions
            ?.query?.({ name: 'camera' as PermissionName })
            .then((st) => {
              if (st.state === 'denied') denied();
            })
            .catch(() => {
              // Permissions API unavailable / camera name unsupported — cannot
              // distinguish, keep the engine overlay (pre-P2 behaviour).
            });
        } catch {
          // Same: keep the engine overlay.
        }
      });
      // Loading screen colours + spinner via xrextras' own documented schema
      // (the sanctioned API — no CSS fight where one exists): NOROSI dark token
      // for both phases and the dashed-ring brand spinner (the <a-assets> img
      // below; xrextras copies its src onto the built-in spinning image).
      scene.setAttribute(
        'xrextras-loading',
        `loadBackgroundColor: #0a0a0a; cameraBackgroundColor: #0a0a0a; loadImage: #norosiLoadSpinner`,
      );
      scene.setAttribute('xrextras-runtime-error', '');
      // Desktop/unsupported-device landing screen, branded via the component's
      // own documented schema (backgroundColor/textColor/font are applied as
      // INLINE styles by the component — attributes are the only clean seam).
      // var(--font-inter) resolves in inline styles (next/font defines it on
      // <html>); the theme CSS hides the landing attribution logo.
      scene.setAttribute(
        'landing-page',
        `backgroundColor: #0a0a0a; textColor: white; font: var(--font-inter), sans-serif`,
      );
      // NOTE: the PoC carried `sky-coaching-overlay` + an app `sky-recenter`
      // component here, copied from the official example. Vendoring research
      // later proved `sky-coaching-overlay` is NOT registered by ANY vendored
      // bundle (grep across 8frame/xrextras/xr/landing-page = 0 hits) — the
      // attribute was a no-op, its `.hide` event never fired, and the
      // `sky-recenter` re-emit was dead code. Both removed.
      scene.setAttribute('renderer', 'colorManagement: true');
      scene.setAttribute('xrlayers', '');
      // Engine WORLD tracking, so the GPS-placed Norosi anchor to the world
      // instead of riding the camera. The engine requires `xrconfig` when
      // `xrlayers` and `xrweb` are combined, and `xrweb` needs the SLAM chunk
      // (preloaded on xr.js in loadScriptsInOrder; the engine does NOT lazy-load
      // it). `scale: absolute` makes 1 world unit = 1 metre — the default
      // `responsive` normalizes units to the start pose, which would break the
      // true-metre ENU placement (/ar parity).
      scene.setAttribute('xrweb', 'scale: absolute');
      scene.setAttribute('xrconfig', '');
      // Static markup only — no interpolation, so there is no innerHTML injection
      // surface. The sky layer is intentionally EMPTY: with no opaque background,
      // its render target clears transparent, so the REAL camera sky shows through
      // and only rendered meshes (Norosi) composite into the segmented sky pixels —
      // production-faithful to /ar. (The PoC's space-texture <a-sky> + placeholder
      // cube + their ambient light lived here until all gates passed; the /ar8-poc
      // static page keeps that verified scene as reference.)
      scene.innerHTML = `
        <a-assets>
          <img id="norosiLoadSpinner" src="/images/ar8/load-spinner.svg" />
        </a-assets>
        <a-camera position="0 3 0"></a-camera>
        <a-entity xrlayerscene="name: sky; edgeSmoothness: 0.6"></a-entity>`;

      // Phase-4 (Gate 4): drop ONE production Norosi smoke into the SKY layer to
      // verify the shader composites there (reuses the R3F GLSL via 8frame's THREE).
      // Opt-in; no effect on the default sky-only scene.
      if (NOROSI_DEBUG) {
        const skyLayer = scene.querySelector('[xrlayerscene]');
        if (skyLayer) {
          // Dynamic import so the Norosi modules (+ their `three` dependency,
          // ~600 kB) are NOT bundled into the default /ar8 chunk: with the flag unset
          // at build time this whole block is DCE'd, so the imports are dropped (Codex).
          Promise.all([import('./norosiSmoke'), import('./norosiText')])
            .then(([smokeMod, textMod]) => {
              if (cancelled || !sceneRef.current) return;
              smokeMod.registerNorosiSmokeComponent();
              textMod.registerNorosiTextComponent();
              const smoke = document.createElement('a-entity');
              smoke.setAttribute('norosi-smoke', '');
              smoke.setAttribute('position', '0 0 -40');
              skyLayer.appendChild(smoke);
              // Scrolling message band overlaid on the smoke (vertical, like the
              // production Norosi): same base as the smoke, nudged 0.1 in front.
              const text = document.createElement('a-entity');
              text.setAttribute('norosi-text', '');
              text.setAttribute('position', '0 0 -39.9');
              skyLayer.appendChild(text);
            })
            .catch((e: unknown) => {
              logger.error('ARView8', 'norosi debug load failed', { msg: (e as Error)?.message });
            });
        }
      }

      // Production NFT path: GPS-anchored Norosi placement (world-tracked, in the
      // sky). Dynamic import keeps the placement chunk (and `three`) out of the
      // initial /ar8 bundle; it only ever loads once the engine boots.
      //
      // Request iOS motion permission SYNCHRONOUSLY on the first tap. The placement
      // chunk loads async, so its own listener would miss the engine's landing-page
      // tap (Codex); register here, before the import. Page-wide grant ⇒ the
      // placement's orientation listeners then receive events.
      const doe = window.DeviceOrientationEvent as unknown as
        | { requestPermission?: () => Promise<unknown> }
        | undefined;
      if (doe && typeof doe.requestPermission === 'function') {
        nftPermClick = () => {
          // Non-granted / rejected → Map fallback, faithful to /ar's
          // `DeviceOrientationControls` (without orientation the geo-wrapper can
          // never north-align, so every Norosi would sit at a wrong real-world
          // bearing — a silent failure worse than leaving the route).
          const denied = () => {
            console.log('[VIEW_SWITCH] Orientation permission denied → fallback to MapView');
            dispatch(setArPermissionDenied(true));
            dispatch(setViewMode('map'));
          };
          doe
            .requestPermission?.()
            .then((result) => {
              if (result !== 'granted') denied();
            })
            .catch(denied);
          if (nftPermClick) document.removeEventListener('click', nftPermClick, true);
          nftPermClick = undefined;
        };
        document.addEventListener('click', nftPermClick, true);
      }
      const placementSkyLayer = scene.querySelector('[xrlayerscene]');
      if (placementSkyLayer) {
        import('./norosiPlacement')
          .then(({ attachNorosiPlacement }) => {
            if (cancelled || !sceneRef.current) return;
            const placement = attachNorosiPlacement(scene, placementSkyLayer);
            placementCleanup = placement.cleanup;
            placementSetNftsRef.current = placement.setNFTs;
            setNftBridgeReady(true);
          })
          .catch((e: unknown) => {
            logger.error('ARView8', 'norosi placement load failed', {
              msg: (e as Error)?.message,
            });
          });
      }

      // Record the node BEFORE appending so cleanup can always remove this exact
      // element. A-Frame's <a-scene> canvas is fullscreen-fixed by default (the
      // live camera AR view, like /ar); the global header/bottom-bar chrome floats
      // on top via their z-index.
      sceneRef.current = scene;
      container.appendChild(scene);
      // Capture the engine's WebGL canvas for the context-loss hook. A-Frame
      // populates `sceneEl.canvas` when rendering starts (`renderstart`); the
      // immediate check covers any path where it is already set.
      const sceneWithCanvas = scene as HTMLElement & { canvas?: HTMLCanvasElement };
      if (sceneWithCanvas.canvas) {
        setEngineCanvas(sceneWithCanvas.canvas);
      } else {
        scene.addEventListener(
          'renderstart',
          () => {
            if (!cancelled && sceneWithCanvas.canvas) setEngineCanvas(sceneWithCanvas.canvas);
          },
          { once: true },
        );
      }
      // Gate-3 GPS debug aid (opt-in). Additive world markers + HUD; no effect on
      // the default path.
      if (GPS_DEBUG) {
        try {
          gpsCleanup = attachGpsDebug(scene);
        } catch (e) {
          logger.error('ARView8', 'gps debug attach failed', { msg: (e as Error)?.message });
        }
      }
      if (!cancelled) setStatus('ready');
    }

    loadScriptsInOrder()
      .then(() => {
        if (cancelled) return;
        if (window.XR8) {
          startScene();
          return;
        }
        // xrloaded-gate: build the scene only after the engine is ready.
        window.addEventListener('xrloaded', onXrLoaded, { once: true });
        let tries = 0;
        const maxTries = ENGINE_TIMEOUT_MS / 100;
        pollId = setInterval(() => {
          if (window.XR8) {
            if (pollId) clearInterval(pollId);
            startScene();
          } else if (++tries >= maxTries) {
            if (pollId) clearInterval(pollId);
            window.removeEventListener('xrloaded', onXrLoaded);
            if (!cancelled) {
              // The scripts loaded but the engine never became ready — a boot/init
              // failure, NOT a camera fault (camera/permission errors surface via
              // the engine's own xrextras-runtime-error overlay once a scene exists).
              logger.error('ARView8', 'engine init timeout', { ms: ENGINE_TIMEOUT_MS });
              setErrorMsg(ERROR_INIT);
              setStatus('error');
            }
          }
        }, 100);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        logger.error('ARView8', 'engine script load failed', { msg: (e as Error)?.message });
        setErrorMsg(ERROR_ASSETS);
        setStatus('error');
      });

    return () => {
      cancelled = true;
      if (pollId) clearInterval(pollId);
      window.removeEventListener('xrloaded', onXrLoaded);
      // Remove the EXACT scene node we appended, then STOP the engine so the
      // camera MediaStream + render loop are released. This cleanup runs on BOTH a
      // hard-nav reload AND an in-app soft navigation away from /ar8, where the
      // engine would otherwise keep the camera on (Codex P1). The engine module +
      // injected scripts stay resident; a remount restarts via the new scene.
      // Disconnect the CSS-neutralizer observer only — the scrub stays applied
      // (the vendor <style> is document-global and outlives this route), and
      // scripts still mid-download scrub themselves in their load handlers.
      cssNeutralizerCleanup();
      engineThemeCleanup();
      gpsCleanup?.();
      gpsCleanup = undefined;
      placementCleanup?.();
      placementCleanup = undefined;
      placementSetNftsRef.current = null;
      if (nftPermClick) document.removeEventListener('click', nftPermClick, true);
      nftPermClick = undefined;
      sceneRef.current?.remove();
      sceneRef.current = null;
      // Detach the context-loss hook from the removed canvas (its effect
      // cleanup removes the listeners when the element goes null).
      setEngineCanvas(null);
      try {
        (window.XR8 as { stop?: () => void } | undefined)?.stop?.();
      } catch {
        // Engine may not have finished booting (e.g. unmount during load) —
        // nothing to stop.
      }
    };
  }, [dispatch]);

  return (
    // In-flow `relative h-full w-full` (NOT `absolute inset-0`) so the placeholder
    // honours the parent <main>'s getLayoutPadding() and stays clear of the z-40/z-50
    // chrome (Codex review on PR #254). The live a-scene canvas is fullscreen-fixed
    // (appended above); these overlays are relative to THIS box.
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#0a0a0a]">
      {status === 'placeholder' && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
          <div className="max-w-md space-y-2">
            <p className="text-sm font-medium text-white">/ar8 — 8th Wall Sky Effects PoC</p>
            <p className="text-xs text-white/70">
              The 8th Wall engine is disabled. Set <code>NEXT_PUBLIC_AR_ENGINE=8thwall</code> at
              build time to boot the self-hosted engine and composite Norosi into the real sky.
            </p>
            <p className="text-[10px] text-white/40">See packages/frontend/ar8/README.md</p>
          </div>
        </div>
      )}
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <p className="text-xs text-white/70">Starting 8th Wall engine…</p>
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
          <p className="max-w-md text-xs text-white/70">{errorMsg || ERROR_INIT}</p>
        </div>
      )}
      {ENGINE_8THWALL && nftBridgeReady && <Ar8NftBridge onNfts={handleNfts} />}
      {ENGINE_8THWALL && <Ar8DetailOverlay />}
    </div>
  );
}
