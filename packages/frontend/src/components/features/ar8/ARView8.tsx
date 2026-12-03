'use client';

import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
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
 * is the one device-verified on the self-hosted PoC page (tag `ar8-poc-final`) — the
 * lowest-risk path.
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
 * Navigation contract (Issue #386; Codex on PR #389): the Map ⇄ AR switch is a
 * client-side navigation, so this component is unmounted and remounted within ONE
 * document. The engine cannot survive a scene re-creation: once XR8 has run in a
 * document, a NEW `xrweb` component never initialises again — its init calls
 * `XrController.configure({ scale })`, which throws "[XR] Scale can only be
 * changed before calling XR8.run()" (the engine's has-run flag is module state
 * that is never reset) and the throw skips re-adding world tracking (reproduced
 * in headless Chromium). So the `<a-scene>` is created ONCE per document, in a
 * body-level host outside the React tree, and then PARKED on every exit and
 * RE-ACTIVATED on the next visit.
 *
 * Parking uses the engine's own pause/resume, NOT `XR8.stop()` + a re-run:
 *  - `XR8.stop()` fires the binding's `onSessionDetach`, which nulls the stored
 *    `runConfig`, so the binding's `runxr` would `XR8.run(null)`; and after a
 *    stop `XR8.pause()`/`XR8.resume()` only warn, so the `xrconfig` component's
 *    `g.paused` (which turns `renderer.render` into a no-op) can never be
 *    cleared again — a frozen second visit on a real iPhone.
 *  - `scene.pause()` routes to `xrconfig.pause` → `XR8.pause()`: the camera
 *    MediaStream tracks are STOPPED (indicator off), engine processing stops,
 *    and A-Frame's render becomes a no-op (no GPU work while parked). The
 *    engine's visibilitychange handler only acts while running AND not paused,
 *    so a tab switch while parked cannot bring the camera back.
 *  - `scene.play()` routes to `xrconfig.play` → `XR8.resume()`: the camera is
 *    re-acquired (no new prompt in the same page session) and the pipeline's
 *    `onResume` clears `g.paused`. The session, `runConfig` and SLAM state stay.
 *  The engine's lifecycle is observed with a tiny camera pipeline module that
 *  lives for the document (`onSessionAttach` / `onSessionDetach` / `onPaused` /
 *  `onResume`) — there is no public "is running" API, and camera statuses fire
 *  before the session is ready. Leaving DURING startup cannot pause anything
 *  (the engine ignores pause until the session attached), so the park is
 *  deferred and performed right after `onSessionAttach` — the camera must not
 *  stay on under the Map. A startup that failed before any session attached
 *  (camera denied) is retried via the binding's `runxr`; a session the engine
 *  itself tore down after attaching (xrextras runtime error → XR8.stop(), which
 *  nulls runConfig) cannot be re-run and surfaces as the init error instead.
 *  xrextras' body-level overlays (loading / error / prompt) are hidden by CSS
 *  while parked (`html.ar8-parked`, globals.css) so they cannot cover the Map.
 * One scene also means one WebGL context and one set of 8frame's never-removed
 * window/document listeners for the document lifetime, instead of one leaked
 * set per visit. Per-visit wiring (camera-status fallback, iOS motion prompt,
 * Norosi placement, context-loss hook) is attached on mount and removed on
 * unmount, and every async callback checks `cancelled` before dispatching so a
 * prompt answered after leaving AR cannot flip Redux under the Map page.
 */

const ENGINE_8THWALL = process.env.NEXT_PUBLIC_AR_ENGINE === '8thwall';
// Opt-in Gate-3 GPS-placement debug aid — see ./gpsDebug. Default off; on adds
// N/E/S/W world markers + a GPS/heading HUD on top of the production scene.
const GPS_DEBUG = process.env.NEXT_PUBLIC_AR8_GPS_DEBUG === '1';
// Opt-in Norosi render debug aid (Gate 4 heritage) — adds one static production
// smoke shader to the sky layer at a fixed offset. Default off.
const NOROSI_DEBUG = process.env.NEXT_PUBLIC_AR8_NOROSI_DEBUG === '1';

/**
 * The engine scene for this document (see the Navigation contract above). `host`
 * is a fixed, full-viewport div prepended to <body> so it paints BELOW the route's
 * positioned `<main>` (same stacking level, earlier in tree order) and below the
 * z-40 / z-50 chrome; hidden while the user is off the AR route.
 */
let persistentScene: { host: HTMLDivElement; scene: HTMLElement } | null = null;
/**
 * Document-lifetime engine lifecycle (see the Navigation contract), fed by the
 * `norosi-ar-lifecycle` pipeline module registered once before the first run.
 */
const engine = {
  /** A run was requested (scene connected / runxr) and has not attached or failed yet. */
  startPending: false,
  /** A camera session is attached (onSessionAttach … onSessionDetach). */
  attached: false,
  /** The engine itself detached an attached session (runtime error → XR8.stop()). */
  detachedByEngine: false,
  /** We parked the scene with `scene.pause()` and owe it a `scene.play()`. */
  scenePaused: false,
  /** The user is off the AR route; a session attaching now must be parked at once. */
  parkRequested: false,
};
const LIFECYCLE_MODULE = 'norosi-ar-lifecycle';
let lifecycleModuleAdded = false;

type XR8Api = {
  addCameraPipelineModule?: (module: Record<string, unknown>) => void;
};
const xr8 = () => window.XR8 as XR8Api | undefined;

/** Park the live scene: `xrconfig.pause` → `XR8.pause()` (camera tracks stopped,
 *  render gated). Only ever called with an attached, un-paused session. */
function parkScene(scene: ASceneEl) {
  scene.pause?.();
  engine.scenePaused = true;
}

/** Test seam: forget the document-level scene and engine state (jsdom keeps one
 *  document across tests, production never calls this). */
export function __resetAr8ForTests() {
  persistentScene?.host.remove();
  persistentScene = null;
  lifecycleModuleAdded = false;
  Object.assign(engine, {
    startPending: false,
    attached: false,
    detachedByEngine: false,
    scenePaused: false,
    parkRequested: false,
  });
}

function addLifecycleModule() {
  if (lifecycleModuleAdded) return;
  const api = xr8();
  if (!api?.addCameraPipelineModule) return;
  api.addCameraPipelineModule({
    name: LIFECYCLE_MODULE,
    onSessionAttach: () => {
      engine.startPending = false;
      engine.attached = true;
      engine.detachedByEngine = false;
      if (engine.parkRequested && persistentScene) {
        // Left during startup: park as soon as the engine will accept it, but
        // after the engine's own attach callbacks have finished.
        const scene = persistentScene.scene as ASceneEl;
        setTimeout(() => {
          if (engine.parkRequested && engine.attached && !engine.scenePaused) parkScene(scene);
        }, 0);
      }
    },
    onSessionDetach: () => {
      engine.attached = false;
      engine.startPending = false;
      // We never call XR8.stop(); a detach is the engine's own teardown.
      engine.detachedByEngine = true;
    },
    // A failed camera start (denied / no camera) ends the pending run — observed
    // here, for the document, so a failure that lands AFTER the user left AR
    // still clears the flag; nothing attached, so the binding's runConfig stays
    // usable for the retry on the next visit.
    onCameraStatusChange: ({ status }: { status?: string }) => {
      if (status === 'failed') engine.startPending = false;
    },
  });
  lifecycleModuleAdded = true;
}

type ASceneEl = HTMLElement & {
  canvas?: HTMLCanvasElement;
  pause?: () => void;
  play?: () => void;
  resize?: () => void;
  renderer?: { resetState?: () => void };
};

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

// Which boot failure to show; the copy is Ar.engine.error.<kind>.
type EngineError = 'assets' | 'init';

declare global {
  interface Window {
    XR8?: unknown;
  }
}

type Status = 'placeholder' | 'loading' | 'ready' | 'error';

export default function ARView8() {
  const t = useTranslations('Ar');
  const containerRef = useRef<HTMLDivElement>(null);
  // The exact <a-scene> node we appended — removed by reference in cleanup (a
  // re-query through containerRef could miss it after a ref swap) and used as the
  // per-mount "already started" guard.
  const sceneRef = useRef<HTMLElement | null>(null);
  const [status, setStatus] = useState<Status>(ENGINE_8THWALL ? 'loading' : 'placeholder');
  const [engineError, setEngineError] = useState<EngineError>('init');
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
  //    ~300 ms display window; the route-level fallback effect in the /ar
  //    page performs the actual `router.replace` exit (same as the permission
  //    fallbacks).
  const [engineCanvas, setEngineCanvas] = useState<HTMLCanvasElement | null>(null);
  const onContextLossThresholdExceeded = useCallback(() => {
    addToast({
      type: 'warning',
      message: t('toast.contextLost'),
      duration: 6000,
    });
    window.setTimeout(() => {
      dispatch(setViewMode('map'));
    }, 300);
  }, [addToast, dispatch, t]);
  const noopContextLoss = useCallback(() => {}, []);
  useWebGLContextLossFallback(engineCanvas, {
    onSingleLoss: noopContextLoss,
    onThresholdExceeded: onContextLossThresholdExceeded,
  });

  // The `landing-page` attribute (see startScene), copy included: the component
  // renders `promptPrefix <url> promptSuffix` with the URL on its own line, and
  // mediaAlt is the alt of its og:image preview. A-Frame splits the attribute on
  // ';' and each pair at its first ':', so a translation must not contain ';'
  // (an empty value falls back to the English default). English passes the
  // bundle defaults verbatim.
  const landingPage = [
    'backgroundColor: #0a0a0a',
    'textColor: white',
    'font: var(--font-ja-lead,) var(--font-inter), sans-serif',
    `promptPrefix: ${t('landing.promptPrefix')}`,
    `promptSuffix: ${t('landing.promptSuffix')}`,
    `vrPromptPrefix: ${t('landing.vrPromptPrefix')}`,
    `mediaAlt: ${t('landing.mediaAlt')}`,
  ].join('; ');

  useEffect(() => {
    if (!ENGINE_8THWALL) return;

    // This visit is active: clear whatever an earlier exit left behind, BEFORE the
    // engine can attach. Leaving the very first visit while the scripts were still
    // loading (or after a failed load) parks nothing but still records the intent;
    // without this reset the next, successful boot would pause itself on attach
    // and keep its overlays hidden (Codex P1 on #389).
    engine.parkRequested = false;
    document.documentElement.classList.remove('ar8-parked');

    let cancelled = false;
    let pollId: ReturnType<typeof setInterval> | undefined;
    let gpsCleanup: GpsDebugCleanup | undefined;
    let placementCleanup: (() => void) | undefined;
    let nftPermClick: ((e: Event) => void) | undefined;
    let onCameraStatus: ((e: Event) => void) | undefined;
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

    // Everything that belongs to THIS visit, attached to the (new or parked)
    // scene before the engine (re)starts and removed in the cleanup below.
    function wireVisit(scene: ASceneEl) {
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
      // The route-level effect in the /ar page then performs the actual
      // `router.replace` → buildMapPath. Both the handler and the async
      // Permissions result check `cancelled`: with the client-side navigation a
      // late result would otherwise land in the live store after the user has
      // left AR and the Map page has already cleared the flag (Codex P2 on #389).
      onCameraStatus = (e: Event) => {
        if (cancelled) return;
        const detail = (e as CustomEvent<{ status?: string; reason?: string }>).detail;
        if (detail?.status !== 'failed') return;
        const denied = () => {
          if (cancelled) return;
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
      };
      scene.addEventListener('camerastatuschange', onCameraStatus);

      // Request iOS motion permission SYNCHRONOUSLY on the first tap. The placement
      // chunk loads async, so its own listener would miss the engine's landing-page
      // tap (Codex); register here, before the import. Page-wide grant ⇒ the
      // placement's orientation listeners then receive events. The result is
      // ignored once this visit is over (`cancelled`): if the first tap in AR is
      // the Map toggle, the prompt outlives the route — a denial answered on the
      // Map must not hide the AR toggle there (Codex P2 on #389).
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
            if (cancelled) return;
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

      // Production NFT path: GPS-anchored Norosi placement (world-tracked, in the
      // sky). Dynamic import keeps the placement chunk (and `three`) out of the
      // initial /ar bundle; it only ever loads once the engine boots.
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

      // Capture the engine's WebGL canvas for the context-loss hook. A-Frame
      // populates `sceneEl.canvas` when rendering starts (`renderstart`); a parked
      // scene already has it.
      if (scene.canvas) {
        setEngineCanvas(scene.canvas);
      } else {
        scene.addEventListener(
          'renderstart',
          () => {
            if (!cancelled && scene.canvas) setEngineCanvas(scene.canvas);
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
    }

    // First visit in this document: build the scene and let its `xrconfig`
    // component start the engine on connect.
    function createScene(): ASceneEl {
      const scene = document.createElement('a-scene') as ASceneEl;
      // Loading screen colours + spinner via xrextras' own documented schema
      // (the sanctioned API — no CSS fight where one exists): NOROSI dark token
      // for both phases and the dashed-ring brand spinner (the <a-assets> img
      // below; xrextras copies its src onto the built-in spinning image).
      scene.setAttribute(
        'xrextras-loading',
        `loadBackgroundColor: #0a0a0a; cameraBackgroundColor: #0a0a0a; loadImage: #norosiLoadSpinner`,
      );
      scene.setAttribute('xrextras-runtime-error', '');
      // Desktop/unsupported-device landing screen, branded and worded via the
      // component's own documented schema (backgroundColor/textColor/font are
      // applied as INLINE styles by the component — attributes are the only
      // clean seam). var(--font-inter) and var(--font-ja-lead) resolve in inline
      // styles (next/font and globals.css define them on <html>); the theme CSS
      // hides the landing attribution logo.
      scene.setAttribute('landing-page', landingPage);
      // NOTE: no `xr-mode-ui` (this bundle's name for vr-mode-ui) or
      // `device-orientation-permission-ui` here. 8frame's <a-scene> attaches
      // neither by default (only inspector / keyboard-shortcuts / screenshot),
      // so their English VR buttons and motion dialog never render. Setting
      // either attribute would attach the component, and the motion one could
      // add a second iOS permission dialog next to xr.js's own prompt.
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
      // cube + their ambient light lived here until all gates passed; the PoC page
      // that kept that verified scene is tagged `ar8-poc-final`.)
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

      // The lifecycle observer must exist before `xrconfig` runs the engine on connect.
      addLifecycleModule();
      engine.startPending = true;

      const host = document.createElement('div');
      host.dataset.ar8Host = '';
      host.style.cssText = 'position:fixed;inset:0;z-index:0;background:#0a0a0a';
      document.body.prepend(host);
      persistentScene = { host, scene };
      return scene;
    }

    function startScene() {
      // sceneRef guards same-mount re-entry — the immediate XR8 check, the
      // `xrloaded` event, and the poll all funnel here; `cancelled` guards an
      // async resolve after unmount.
      if (cancelled || sceneRef.current) return;
      if (pollId) clearInterval(pollId);
      window.removeEventListener('xrloaded', onXrLoaded);

      if (persistentScene) {
        // Re-activate the parked scene: visible, fullscreen styles back, size
        // re-read (a rotation while parked left the canvas stale), then the engine
        // back on the SAME components (see the Navigation contract).
        const { host, scene } = persistentScene;
        const sceneEl = scene as ASceneEl;
        sceneRef.current = scene;
        wireVisit(sceneEl);
        host.hidden = false;
        document.documentElement.classList.add('a-fullscreen');
        sceneEl.resize?.();
        if (engine.detachedByEngine) {
          // The engine tore its session down (runtime error → XR8.stop()); the
          // binding's runConfig is gone, so there is nothing to resume or re-run.
          logger.error('ARView8', 'engine session was torn down; needs a reload');
          setEngineError('init');
          setStatus('error');
          return;
        }
        try {
          if (engine.scenePaused) {
            // Parked via scene.pause(): play → xrconfig.play → XR8.resume() →
            // the pipeline's onResume clears the component's render gate.
            engine.scenePaused = false;
            sceneEl.play?.();
          } else if (!engine.attached && !engine.startPending) {
            // Never attached (e.g. the camera was denied last time): retry the
            // run — the binding's stored runConfig is intact without a session.
            engine.startPending = true;
            scene.dispatchEvent(new CustomEvent('runxr'));
          }
          // else: a start is still in flight and parkRequested is now false, so
          // it simply continues into this visit.
        } catch (e) {
          logger.error('ARView8', 'engine resume failed', { msg: (e as Error)?.message });
        }
        setStatus('ready');
        return;
      }

      const scene = createScene();
      // Record the node BEFORE appending so the per-visit wiring sees it and the
      // cleanup can always find this exact element. The scene connects inside the
      // body-level host (createScene); its canvas is fullscreen-fixed (the live
      // camera AR view, like /ar) and the global header/bottom-bar chrome floats
      // on top via their z-index.
      sceneRef.current = scene;
      wireVisit(scene);
      persistentScene!.host.appendChild(scene);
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
              setEngineError('init');
              setStatus('error');
            }
          }
        }, 100);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        logger.error('ARView8', 'engine script load failed', { msg: (e as Error)?.message });
        setEngineError('assets');
        setStatus('error');
      });

    return () => {
      cancelled = true;
      if (pollId) clearInterval(pollId);
      window.removeEventListener('xrloaded', onXrLoaded);
      // Disconnect the CSS-neutralizer observer only — the scrub stays applied
      // (the vendor <style> is document-global and outlives this route), and
      // scripts still mid-download scrub themselves in their load handlers.
      cssNeutralizerCleanup();
      engineThemeCleanup();
      // This visit's wiring goes; the scene and the engine stay for the next one.
      gpsCleanup?.();
      gpsCleanup = undefined;
      placementCleanup?.();
      placementCleanup = undefined;
      placementSetNftsRef.current = null;
      if (nftPermClick) document.removeEventListener('click', nftPermClick, true);
      nftPermClick = undefined;
      const scene = sceneRef.current as ASceneEl | null;
      if (scene && onCameraStatus) scene.removeEventListener('camerastatuschange', onCameraStatus);
      onCameraStatus = undefined;
      sceneRef.current = null;
      setEngineCanvas(null);
      // PARK the scene (see the Navigation contract): pause the engine so the
      // camera MediaStream tracks are stopped on EVERY exit — the toggle, the Bar
      // links and browser Back alike (Codex P1) — hide the host, and drop the
      // fullscreen class 8frame adds on connect and never removes (left behind,
      // it pins <html> to `position: fixed; overflow: hidden` and the scrollable
      // routes stop scrolling). Re-added on the next visit. NEVER `XR8.stop()`
      // here: it would null the binding's runConfig and strand its render gate.
      engine.parkRequested = true;
      // The placement cleanup above disposed this visit's Norosi materials, and
      // three.js deletes their GL programs while one may still be the context's
      // CURRENT_PROGRAM. The engine's layers module saves and restores that
      // binding around its own work (`useProgram(previous)`), so a deleted
      // program bound here surfaces as "INVALID_VALUE: useProgram: attempt to use
      // a deleted object" on the next status change / frame (seen on iPhone).
      // Reset three.js' state cache — it unbinds the program (`useProgram(null)`)
      // and rebinds everything on the next draw.
      try {
        scene?.renderer?.resetState?.();
      } catch {
        // No renderer yet (unmount during boot) — nothing bound to reset.
      }
      try {
        // Only an attached, un-paused session can be parked now; a start still in
        // flight is parked by the lifecycle module right after it attaches, and a
        // failed / torn-down one has nothing to pause.
        if (scene && engine.attached && !engine.scenePaused) parkScene(scene);
      } catch {
        // Engine may not have finished booting (e.g. unmount during load) —
        // nothing to pause.
      }
      if (persistentScene) persistentScene.host.hidden = true;
      // Hide xrextras' body-level overlays (loading / error / prompt) while parked.
      document.documentElement.classList.add('ar8-parked');
      document.documentElement.classList.remove('a-fullscreen');
    };
  }, [dispatch, landingPage]);

  return (
    // In-flow `relative h-full w-full` (NOT `absolute inset-0`) so the placeholder
    // honours the parent <main>'s getLayoutPadding() and stays clear of the z-40/z-50
    // chrome (Codex review on PR #254). The live a-scene canvas is fullscreen-fixed in
    // its body-level host BEHIND this route's <main> (see the Navigation contract), so
    // this box is transparent while the scene shows and dark only around the
    // placeholder / loading / error copy.
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden${status === 'ready' ? '' : ' bg-[#0a0a0a]'}`}
    >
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
          <p className="text-xs text-white/70">{t('engine.loading')}</p>
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
          <p className="max-w-md text-xs text-white/70">{t(`engine.error.${engineError}`)}</p>
        </div>
      )}
      {ENGINE_8THWALL && nftBridgeReady && <Ar8NftBridge onNfts={handleNfts} />}
      {ENGINE_8THWALL && <Ar8DetailOverlay />}
    </div>
  );
}
