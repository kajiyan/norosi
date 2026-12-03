/**
 * Gate-3 GPS-placement feasibility spike (Phase 3) for `/ar8`.
 *
 * NOT production. Opt-in via `NEXT_PUBLIC_AR8_GPS_DEBUG === '1'`; the default
 * `/ar8` (sky only, Phase 1) is unchanged. This places four cardinal markers
 * (N/E/S/W ≈ 10 m) in the AR WORLD (not the sky layer) plus an on-screen HUD, so
 * an on-device run (Gate 3) can answer the project's biggest unknown:
 *
 *   Can GPS-anchored objects be placed at the correct real-world BEARING + distance
 *   under the 8th Wall camera — which we do NOT control?
 *
 * Why this is hard (see ar8/README): the production `/ar` drives the camera itself
 * from device orientation via LocAR (`webkitCompassHeading` = absolute north). Under
 * 8th Wall the engine OWNS the camera (its world yaw is relative / `recenter`-based,
 * NOT north-aligned), so we cannot reuse LocAR's controls. Instead we read the
 * device compass heading ourselves and the engine camera's world yaw, and rotate a
 * "geo wrapper" so its ENU frame (−Z = north) aligns to the engine world. Whether
 * that offset is STABLE as the user turns (vs gyro drift) is exactly what Gate 3
 * measures — the HUD prints every raw value so the alignment can be calibrated.
 *
 * NOTE: world tracking (so the markers anchor instead of riding the camera) is
 * enabled by ARView8 adding `xrweb` + `xrconfig` to the scene in this debug path —
 * the engine requires `xrconfig` when `xrlayers` and `xrweb` are combined.
 *
 * Scope guard: NO Norosi/NFT port, NO tap selection, NO Redux, NO ViewToggle wiring.
 */

export type GpsDebugCleanup = () => void;

type Coords = { latitude: number; longitude: number; accuracy: number };

type OrientationEventLike = DeviceOrientationEvent & { webkitCompassHeading?: number };
type DeviceOrientationPermissionApi = { requestPermission?: () => Promise<PermissionState> };

// A-Frame's <a-scene> element exposes the active THREE camera as `.camera` once it
// has initialised. We only read its world matrix (no THREE objects needed).
type SceneWithCamera = HTMLElement & {
  camera?: { matrixWorld?: { elements: ArrayLike<number> } };
};

// ENU offsets (metres): −Z = north, +X = east. ~10 m out, raised to eye level.
const CARDINALS = [
  { label: 'N', color: '#ff5555', x: 0, z: -10 },
  { label: 'E', color: '#55ff55', x: 10, z: 0 },
  { label: 'S', color: '#5599ff', x: 0, z: 10 },
  { label: 'W', color: '#ffdd55', x: -10, z: 0 },
] as const;

// Alignment sign is calibrated on-device (Gate 3); flip via this constant if the
// markers turn out mirrored. Left as +1 for the first run; the HUD shows the inputs.
const YAW_SIGN = 1;

function deg(rad: number): number {
  return (rad * 180) / Math.PI;
}

// Normalize an angle (degrees) to [-180, 180).
function wrap180(a: number): number {
  return ((((a + 180) % 360) + 360) % 360) - 180;
}

function readCameraYawDeg(scene: SceneWithCamera): number | null {
  const m = scene.camera?.matrixWorld?.elements;
  if (!m) return null;
  // Column-major: 3rd column (m[8..10]) is the camera's +Z world axis; it looks
  // down −Z, so forward = −(m[8], m[9], m[10]). Yaw = bearing of forward in the XZ
  // plane (atan2(x, −z) → 0° looking along −Z, increasing toward +X).
  const fx = -Number(m[8]);
  const fz = -Number(m[10]);
  return deg(Math.atan2(fx, -fz));
}

export function attachGpsDebug(scene: HTMLElement): GpsDebugCleanup {
  // ── World markers (ENU frame inside a yaw-aligned wrapper) ──────────────────
  const wrapper = document.createElement('a-entity');
  wrapper.id = 'ar8-geo-wrapper';
  for (const c of CARDINALS) {
    const box = document.createElement('a-box');
    box.setAttribute('position', `${c.x} 1.5 ${c.z}`);
    box.setAttribute('width', '1');
    box.setAttribute('height', '1');
    box.setAttribute('depth', '1');
    box.setAttribute('material', `color: ${c.color}; shader: flat`);
    wrapper.appendChild(box);

    const text = document.createElement('a-text');
    text.setAttribute('value', `${c.label} 10m`);
    text.setAttribute('position', `${c.x} 3 ${c.z}`);
    text.setAttribute('align', 'center');
    text.setAttribute('scale', '8 8 8');
    text.setAttribute('color', c.color);
    wrapper.appendChild(text);
  }
  scene.appendChild(wrapper);

  // ── HUD overlay ─────────────────────────────────────────────────────────────
  const hud = document.createElement('div');
  hud.setAttribute('data-ar8-gps-hud', '');
  hud.style.cssText = [
    'position:fixed',
    'left:8px',
    'top:max(env(safe-area-inset-top,0px),8px)',
    'z-index:2147483646',
    'padding:6px 8px',
    'border-radius:6px',
    'background:rgba(0,0,0,0.6)',
    'color:#fff',
    'font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace',
    'white-space:pre',
    'pointer-events:none',
  ].join(';');
  hud.textContent = 'GPS debug: starting…';
  // Append to <body>, NOT the AR container: the `/ar8` <main> is `position: fixed`
  // and so forms its own stacking context, which would trap this fixed HUD UNDER
  // the global header (z-40) however high its z-index. At the document root the
  // z-index actually wins.
  document.body.appendChild(hud);

  // ── Geolocation (confirm it works under the engine + feed the HUD) ──────────
  let coords: Coords | null = null;
  let geoError: string | null = null;
  const geoId = navigator.geolocation.watchPosition(
    (p) => {
      coords = {
        latitude: p.coords.latitude,
        longitude: p.coords.longitude,
        accuracy: p.coords.accuracy,
      };
      geoError = null;
    },
    (e) => {
      geoError = e.message || `geolocation error ${e.code}`;
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
  );

  // ── Device compass heading (absolute north), read independently of the engine ─
  // `webkitCompassHeading` (iOS) is already an absolute compass bearing. On other
  // browsers, `alpha` is only absolute on the `deviceorientationabsolute` event —
  // the plain `deviceorientation` alpha is frequently a relative/arbitrary frame,
  // so we ignore it there to avoid a bogus "north".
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

  // iOS Safari delivers no orientation events until
  // `DeviceOrientationEvent.requestPermission()` is granted from a user gesture.
  // The engine's landing-page tap probably grants it, but don't depend on that —
  // request it ourselves on the first `click`. It MUST be `click` (an
  // activation-triggering event), NOT `pointerdown`: pointerdown does not grant the
  // transient activation requestPermission() requires, so a touch tap there is
  // rejected (Codex). No-op where unsupported.
  const doe = window.DeviceOrientationEvent as unknown as
    | DeviceOrientationPermissionApi
    | undefined;
  let onActivate: ((ev: Event) => void) | null = null;
  if (doe && typeof doe.requestPermission === 'function') {
    onActivate = () => {
      doe.requestPermission?.().catch(() => {});
      if (onActivate) document.removeEventListener('click', onActivate, true);
      onActivate = null;
    };
    document.addEventListener('click', onActivate, true);
  }

  // ── Per-frame: align the wrapper to north + refresh the HUD ─────────────────
  const sceneCam = scene as SceneWithCamera;
  let raf = 0;
  let aligned: number | null = null;
  const tick = () => {
    const camYaw = readCameraYawDeg(sceneCam);
    if (camYaw != null && heading != null) {
      // Rotate the ENU wrapper so its −Z (north) points where real north is in the
      // engine world: engine-world-yaw of north = camYaw − heading. Smooth the
      // SHORTEST-arc delta (wrap-normalized) so a yaw crossing ±180° doesn't make
      // the markers spin a full turn. Calibrated on-device (Gate 3).
      const target = wrap180(YAW_SIGN * (camYaw - heading));
      aligned = aligned == null ? target : wrap180(aligned + 0.1 * wrap180(target - aligned));
      // A-Frame's +Y rotation turns the local −Z ("north") marker toward −X, so the
      // bearing is applied NEGATED to actually point N at `aligned` (Codex). The
      // residual sign is confirmed on-device via the HUD / YAW_SIGN.
      wrapper.setAttribute('rotation', `0 ${(-aligned).toFixed(1)} 0`);
    }
    hud.textContent = [
      coords
        ? `GPS  ${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}  ±${coords.accuracy.toFixed(0)}m`
        : `GPS  ${geoError ?? 'acquiring…'}`,
      `head ${heading == null ? '— (tap to enable)' : `${heading.toFixed(0)}°`}   camYaw ${camYaw == null ? '—' : `${camYaw.toFixed(0)}°`}   align ${aligned == null ? '—' : `${aligned.toFixed(0)}°`}`,
      `markers N/E/S/W @10m — face a compass dir; the matching box should be ahead`,
    ].join('\n');
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(raf);
    navigator.geolocation.clearWatch(geoId);
    window.removeEventListener('deviceorientation', onOrientation, true);
    window.removeEventListener('deviceorientationabsolute', onOrientationAbsolute, true);
    if (onActivate) document.removeEventListener('click', onActivate, true);
    wrapper.remove();
    hud.remove();
  };
}
