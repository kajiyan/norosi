import { GPS_CONFIG } from '@/config/gpsConfig';
import { store } from '@/lib/store';
import {
  setArPermissionDenied,
  setGpsError,
  setViewMode,
  updateGpsPosition,
} from '@/lib/slices/sensorSlice';
import { setSelectedToken } from '@/lib/slices/nftMapSlice';
import { gpsErrorMessage } from '@/utils/gpsUtils';
import { colorIndexToGradient } from '@/utils/colorUtils';
import { smokeReachToHeight } from '@/utils/norosiObservation';
import type { NearbyNFT } from '@/hooks/useNearbyNFTs';

import { registerNorosiBillboardComponent } from './norosiBillboard';
import { NOROSI_TAP_HITBOX_FLAG, registerNorosiSmokeComponent } from './norosiSmoke';
import { registerNorosiTextComponent } from './norosiText';
import { createGpsFixGate } from './gpsFixGate';

/**
 * Phase 5a — place ONE Norosi at a real GPS coordinate under 8th Wall, FAITHFULLY:
 * mirror `/ar`'s `NFTObject → LocationObject → Norosi` flow. `/ar` projects lon/lat
 * with LocAR's Web Mercator, but because LocAR's whole world is in Mercator metres
 * (the smoke is SIZED and PLACED in the same units) what the user sees is the object
 * size↔distance RATIO. Under 8th Wall the smoke is sized in TRUE metres
 * (`xrweb scale: absolute`), so we place in TRUE metres (local ENU) to reproduce that
 * ratio + the same bearings — see the projection note below.
 *
 * Engine-forced adaptations only (the visuals/maths are unchanged from `/ar`):
 *  - GPS comes from `navigator.geolocation` (8th Wall owns the camera, so LocAR's
 *    own GPS/orientation controls can't be reused);
 *  - a geo-wrapper is north-aligned to the engine camera (the Gate-3 method);
 *  - the Norosi is rendered with the ported `norosi-smoke` / `norosi-text` A-Frame
 *    components inside the sky layer, world-tracked (ARView8 adds xrweb/xrconfig).
 *
 * Data (5b): `attachNorosiPlacement` returns `{ setNFTs, cleanup }`. `Ar8NftBridge`
 * (React, under the root Redux+Apollo providers) calls `useNearbyNFTs` — the SAME
 * production path as `/ar` — and pushes the resulting `NearbyNFT[]` here via `setNFTs`,
 * which renders one Norosi per NFT (colour from `colorIndexToGradient`, height from
 * `smokeReachToHeight`, width 10 m, message `||'#'+tokenId` — all faithful to
 * `NFTObject`) at its true-metre-ENU position, each carrying `norosi-billboard`. The
 * watch below ALSO seeds Redux GPS (`updateGpsPosition`) — the faithful `LocationBased`
 * seam, without which `useNearbyNFTs` never fetches.
 */

// Faithful placement under the engine's `xrweb scale: absolute` world (1 unit = 1 m).
// `/ar` projects lon/lat with LocAR's Web Mercator, but LocAR's WHOLE world is in
// Mercator metres — the smoke is SIZED and PLACED in the same Mercator units, so what
// the user actually sees is the object size↔distance RATIO. Under 8th Wall the smoke
// is sized in TRUE metres (scale: absolute), so we place in TRUE metres too
// (equirectangular local ENU) to reproduce that exact ratio + bearings. Mercator
// metres here would render every Norosi ~1/cos(lat) too far (e.g. +22% at 35°N);
// bearings are identical either way — only the absolute scale differs.
const METERS_PER_DEG_LAT = 111320;
function lonLatToWorldCoords(
  lon: number,
  lat: number,
  originLon: number,
  originLat: number,
): [number, number] {
  const dNorth = (lat - originLat) * METERS_PER_DEG_LAT;
  const dEast = (lon - originLon) * METERS_PER_DEG_LAT * Math.cos((originLat * Math.PI) / 180);
  return [dEast, -dNorth]; // +X east, −Z north (Gate-3 wrapper convention)
}

// A-Frame's setAttribute(name, propsObject) sets a component's properties safely (no
// style-string escaping issues — messages may contain ':' / ';'). The DOM lib types
// setAttribute as (string, string), so narrow at the call site.
function setComponent(el: HTMLElement, name: string, props: Record<string, unknown>): void {
  (el as unknown as { setAttribute(n: string, v: Record<string, unknown>): void }).setAttribute(
    name,
    props,
  );
}

export interface NorosiPlacement {
  /** Render the diff of the given nearby NFTs (faithful NFTObject → Norosi). */
  setNFTs: (nfts: NearbyNFT[]) => void;
  /** Tear down the watch, listeners, RAF, and every placed Norosi. */
  cleanup: () => void;
}

type OrientationEventLike = DeviceOrientationEvent & { webkitCompassHeading?: number };
type SceneWithCamera = HTMLElement & {
  camera?: { matrixWorld?: { elements: ArrayLike<number> } };
};

const YAW_SIGN = 1;

function wrap180(a: number): number {
  return ((((a + 180) % 360) + 360) % 360) - 180;
}
function readCameraYawDeg(scene: SceneWithCamera): number | null {
  const m = scene.camera?.matrixWorld?.elements;
  if (!m) return null;
  const fx = -Number(m[8]);
  const fz = -Number(m[10]);
  return (Math.atan2(fx, -fz) * 180) / Math.PI;
}

export function attachNorosiPlacement(scene: HTMLElement, skyLayer: Element): NorosiPlacement {
  registerNorosiSmokeComponent();
  registerNorosiTextComponent();
  registerNorosiBillboardComponent();

  // North-aligned geo-wrapper INSIDE the sky layer (so the Norosi composites in the
  // sky like /ar) — its ENU children (−Z north, +X east) line up with LocAR's coords.
  const wrapper = document.createElement('a-entity');
  wrapper.id = 'ar8-norosi-geo-wrapper';
  skyLayer.appendChild(wrapper);

  // GPS: all acceptance / origin / dispatch gating lives in the pure gpsFixGate
  // (the faithful port of /ar's LocAR filter + handleGpsUpdate + ensureLocarOrigin
  // — see that module). The first ACCEPTED fix is the world origin (like LocAR).
  let originLon: number | null = null;
  let originLat: number | null = null;
  const gpsGate = createGpsFixGate();

  // One placed Norosi entity per NFT, keyed by entityId. `key` is a signature of the
  // visual-affecting fields, so an entity is REBUILT when the NFT's data changes after a
  // re-fetch (faithful to /ar, where the memoised NFTObject re-renders on prop change).
  const placedEntities = new Map<string, { el: HTMLElement; key: string }>();
  let latestNfts: NearbyNFT[] = [];

  const displayMessage = (nft: NearbyNFT): string =>
    nft.message && nft.message.trim() ? nft.message : `#${nft.tokenId}`;

  // Signature of everything that affects the rendered Norosi (height is rounded so the
  // continuous smokeReach time-drift doesn't thrash; lon/lat/elevation are immutable).
  function nftKey(nft: NearbyNFT): string {
    const height = Math.round(smokeReachToHeight(nft.smokeReach));
    return `${nft.colorIndex}|${height}|${nft.longitude}|${nft.latitude}|${nft.elevation}|${displayMessage(nft)}`;
  }

  // Build one Norosi (smoke + text + billboard) at its true-metre-ENU position. Y is the
  // NFT elevation (metres), matching /ar's LocationObject `[x, elevation, z]`. Faithful
  // to NFTObject: colour from colorIndexToGradient, height from smokeReachToHeight,
  // width 10 m (DEFAULT_SMOKE_WIDTH), message `||'#'+tokenId`.
  function buildNorosiEntity(nft: NearbyNFT, oLon: number, oLat: number): HTMLElement {
    const { topColor, bottomColor } = colorIndexToGradient(nft.colorIndex);
    const height = smokeReachToHeight(nft.smokeReach);
    const [x, z] = lonLatToWorldCoords(nft.longitude, nft.latitude, oLon, oLat);

    const norosi = document.createElement('a-entity');
    norosi.setAttribute('position', `${x.toFixed(2)} ${nft.elevation.toFixed(2)} ${z.toFixed(2)}`);
    norosi.setAttribute('norosi-billboard', '');
    norosi.dataset.entityId = nft.entityId; // resolved on tap by the manual raycast (onTap)
    const smoke = document.createElement('a-entity');
    setComponent(smoke, 'norosi-smoke', {
      topColor,
      bottomColor,
      width: 10,
      height,
      seed: nft.tokenId,
    });
    norosi.appendChild(smoke);
    const text = document.createElement('a-entity');
    // TextMarquee sizes off the smoke dims; keep smokeWidth/smokeHeight in sync.
    setComponent(text, 'norosi-text', {
      message: displayMessage(nft),
      smokeWidth: 10,
      smokeHeight: height,
    });
    text.setAttribute('position', '0 0 0.1');
    norosi.appendChild(text);
    wrapper.appendChild(norosi);
    return norosi;
  }

  function renderNFTs(): void {
    if (originLon == null || originLat == null) return; // origin not locked → buffered
    const oLon = originLon;
    const oLat = originLat;
    const incoming = new Set(latestNfts.map((n) => n.entityId));
    for (const [id, entry] of placedEntities) {
      if (!incoming.has(id)) {
        entry.el.remove();
        placedEntities.delete(id);
      }
    }
    for (const nft of latestNfts) {
      const key = nftKey(nft);
      const existing = placedEntities.get(nft.entityId);
      if (existing) {
        if (existing.key === key) continue; // unchanged → keep
        existing.el.remove(); // data changed → rebuild
      }
      placedEntities.set(nft.entityId, { el: buildNorosiEntity(nft, oLon, oLat), key });
    }
  }

  function setNFTs(nfts: NearbyNFT[]): void {
    latestNfts = nfts;
    renderNFTs();
  }

  // Apply one gated fix: lock the origin / seed Redux per the gate's decision
  // (`dispatch(updateGpsPosition)` is the faithful LocationBased seam — without
  // it useNearbyNFTs never fetches).
  const applyFix = (p: GeolocationPosition, viaSeed: boolean) => {
    if (disposed) return; // a late getCurrentPosition/watch callback after cleanup
    const { latitude, longitude, accuracy, altitude } = p.coords;
    const decision = viaSeed
      ? gpsGate.seed(latitude, longitude, accuracy)
      : gpsGate.evaluate(latitude, longitude, accuracy);
    if (decision.locksOrigin) {
      originLon = longitude;
      originLat = latitude;
    }
    if (decision.dispatch) {
      store.dispatch(
        updateGpsPosition({
          latitude,
          longitude,
          altitude: altitude ?? undefined,
          accuracy: typeof accuracy === 'number' ? accuracy : 0,
          timestamp: p.timestamp ?? Date.now(),
          source: 'auto',
        }),
      );
    } else if (decision.accepted) {
      // A healthy fix arrived but sat below the movement threshold (stationary
      // user): still clear any stale transient error (timeout/unavailable) —
      // `updateGpsPosition` (the only other clearer) won't run until the user
      // moves ≥ threshold, so the error would otherwise stick in the mint UI
      // while fixes are flowing fine (Codex). No-op when already null.
      store.dispatch(setGpsError(null));
    }
    if (decision.locksOrigin) renderNFTs(); // origin now available → flush buffered NFTs
  };

  // Drops late geolocation callbacks after cleanup (getCurrentPosition cannot
  // be cancelled) — /ar's `cancelled` guard equivalent.
  let disposed = false;

  const onGeoSuccess = (p: GeolocationPosition) => applyFix(p, false);
  // PERMISSION_DENIED (code 1) is unrecoverable — flag the denial and request
  // the Map view (the /ar page's route-level fallback effect performs the
  // actual `router.replace` → buildMapPath).
  const onGeoPermissionDenied = () => {
    console.log('[VIEW_SWITCH] GPS permission denied → fallback to MapView');
    store.dispatch(setArPermissionDenied(true));
    store.dispatch(setViewMode('map'));
  };
  // Faithful port of /ar's `handleGpsError` (`LocationBased.tsx`) for the
  // PRIMARY watch: surface the error to Redux; codes 2/3 stay transient — the
  // watch keeps running and later fixes recover.
  let relaxedWatchStarted = false;
  const onGeoError = (err: GeolocationPositionError) => {
    if (disposed) return;
    store.dispatch(setGpsError(gpsErrorMessage(err.code)));
    if (err.code === 1) {
      onGeoPermissionDenied();
      return;
    }
    // /ar's native-watch fallback analog (LocationBased starts a tolerant
    // navigator.geolocation watch when LocAR's GPS times out): /ar8's primary
    // watch already IS navigator.geolocation, so on the first TIMEOUT the
    // watch is restarted once with /ar's fallback tolerance for cached fixes
    // (maximumAge = MAX_WATCH_AGE_MS) to keep positions flowing on flaky GPS.
    if (err.code === 3 && !relaxedWatchStarted) {
      relaxedWatchStarted = true;
      navigator.geolocation.clearWatch(geoId);
      geoId = navigator.geolocation.watchPosition(onGeoSuccess, onGeoError, {
        enableHighAccuracy: true,
        maximumAge: GPS_CONFIG.MAX_WATCH_AGE_MS,
        timeout: 15000,
      });
    }
  };

  let geoId = navigator.geolocation.watchPosition(onGeoSuccess, onGeoError, {
    enableHighAccuracy: true,
    maximumAge: 1000,
    timeout: 15000,
  });

  // /ar's init "quick coarse fix" (LocationBased): a low-accuracy cached fix
  // seeds Redux immediately (map centring + the NFT fetch can start) — but,
  // unlike /ar, it never anchors the world origin and is dropped once live
  // watch data exists (see gpsFixGate). Errors get a SEED-SPECIFIC handler: a
  // denial redirects exactly like /ar's init error callback, while transient
  // errors of this OPTIONAL cached lookup are ignored — the live watch owns
  // error surfacing and the timeout fallback; sharing onGeoError here would
  // let the seed's own 7 s timeout needlessly replace a healthy primary watch
  // with the relaxed one (Codex).
  navigator.geolocation.getCurrentPosition(
    (p) => applyFix(p, true),
    (err) => {
      if (disposed) return;
      if (err.code === 1) {
        store.dispatch(setGpsError(gpsErrorMessage(err.code)));
        onGeoPermissionDenied();
      }
    },
    { enableHighAccuracy: false, maximumAge: 30000, timeout: 7000 },
  );

  // Compass heading (absolute north) — read independently of the engine (Gate 3).
  let heading: number | null = null;
  const applyHeading = (e: OrientationEventLike, alphaIsAbsolute: boolean) => {
    let h: number | null = null;
    if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
    else if (alphaIsAbsolute && typeof e.alpha === 'number') h = 360 - e.alpha;
    if (h != null && Number.isFinite(h)) heading = h;
  };
  const onOrientation = (e: Event) => applyHeading(e as OrientationEventLike, false);
  const onOrientationAbsolute = (e: Event) => applyHeading(e as OrientationEventLike, true);
  window.addEventListener('deviceorientation', onOrientation, true);
  window.addEventListener('deviceorientationabsolute', onOrientationAbsolute, true);

  // iOS motion-permission is requested SYNCHRONOUSLY by ARView8 before the engine's
  // landing-page tap (this module loads async, so its own listener would miss the
  // first tap — Codex). Once granted page-wide, the listeners above receive events.

  // Per-frame: north-align the wrapper to the engine camera (Gate-3 method). A-Frame's
  // +Y rotation turns local −Z toward −X, so apply the NEGATED bearing.
  const sceneCam = scene as SceneWithCamera;
  let raf = 0;
  let aligned: number | null = null;
  const tick = () => {
    const camYaw = readCameraYawDeg(sceneCam);
    if (camYaw != null && heading != null) {
      const target = wrap180(YAW_SIGN * (camYaw - heading));
      aligned = aligned == null ? target : wrap180(aligned + 0.1 * wrap180(target - aligned));
      wrapper.setAttribute('rotation', `0 ${(-aligned).toFixed(1)} 0`);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  // Tap → select: a manual raycast from the ENGINE camera through the tap point against the
  // placed Norosi — the faithful analog of /ar's `useTapSelection` (8th Wall owns the
  // camera + render loop, so A-Frame's cursor can't drive selection, and its raycaster's
  // 1000-unit `far` would miss the km-scale distances real NFTs sit at; THREE's default
  // far=Infinity applies here). Only hits on the invisible HITBOX plane (the drawn ribbon
  // width × 0.95h, norosi-smoke's second mesh) count, never the padded visual mesh or the
  // text. A hit dispatches the SAME
  // `setSelectedToken(entityId)` as /ar; a tap that misses every hitbox CLOSES the panel
  // (ARView wires useTapSelection's onMiss to the detail-panel close; with no placed
  // entities /ar returns before onMiss, so the empty case stays a no-op here too).
  const aframeTHREE = (window as unknown as { AFRAME?: { THREE: typeof import('three') } }).AFRAME
    ?.THREE;
  const raycaster = aframeTHREE ? new aframeTHREE.Raycaster() : null;
  const tapNdc = aframeTHREE ? new aframeTHREE.Vector2() : null;
  const onTap = (ev: MouseEvent) => {
    if (!raycaster || !tapNdc) return;
    const host = scene as unknown as {
      camera?: import('three').Camera;
      canvas?: HTMLCanvasElement;
    };
    const cam = host.camera;
    if (!cam) return;
    const rect = (host.canvas ?? scene).getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    tapNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    tapNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(tapNdc, cam);
    const objects: import('three').Object3D[] = [];
    for (const { el } of placedEntities.values()) {
      const obj = (el as unknown as { object3D?: import('three').Object3D }).object3D;
      if (obj) objects.push(obj);
    }
    // /ar parity: with nothing placed, useTapSelection returns before onMiss —
    // don't treat the tap as a panel-closing miss.
    if (objects.length === 0) return;
    for (const hit of raycaster.intersectObjects(objects, true)) {
      if (!hit.object.userData?.[NOROSI_TAP_HITBOX_FLAG]) continue;
      let node: import('three').Object3D | null = hit.object;
      while (node && !(node as unknown as { el?: Element }).el) node = node.parent;
      const el = (node as unknown as { el?: Element } | null)?.el ?? null;
      const target = el?.closest('[data-entity-id]') as HTMLElement | null;
      const entityId = target?.dataset.entityId;
      if (entityId) {
        store.dispatch(setSelectedToken(entityId));
        return;
      }
    }
    // Missed every hitbox → close the detail panel (ARView: onMiss →
    // handleDetailPanelClose → setSelectedToken(null); idempotent when closed).
    store.dispatch(setSelectedToken(null));
  };
  scene.addEventListener('click', onTap);

  const cleanup = () => {
    disposed = true;
    cancelAnimationFrame(raf);
    navigator.geolocation.clearWatch(geoId);
    window.removeEventListener('deviceorientation', onOrientation, true);
    window.removeEventListener('deviceorientationabsolute', onOrientationAbsolute, true);
    scene.removeEventListener('click', onTap);
    placedEntities.clear();
    wrapper.remove();
  };

  return { setNFTs, cleanup };
}
