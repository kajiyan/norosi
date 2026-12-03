import {
  createNorosiUniforms,
  singleFragmentShader,
  singleVertexShader,
  type NorosiUniforms,
} from '@/components/features/norosiShaders';

/**
 * Phase 4 (Gate 4) — render the PRODUCTION Norosi smoke shader inside the 8th Wall
 * A-Frame sky scene, to verify it composites correctly there. Reuses the GLSL +
 * the `createNorosiUniforms` factory from the R3F Norosi (no shader rewrite).
 *
 * Cross-instance trap: 8frame ships its OWN three.js (the "Multiple instances of
 * Three.js" console warning), so the geometry / material / mesh are built with
 * `AFRAME.THREE` (8frame's three), NOT the app's `three`, so the engine renderer
 * recognises them. The reused uniform VALUES (app-three Color/Vector2) are safe — a
 * ShaderMaterial only reads their numeric fields. Whether this composites cleanly in
 * the sky layer is the Gate-4 question the on-device run answers.
 *
 * Scope: the smoke plane plus the invisible tap HITBOX (the /ar parity raycast
 * target — see norosiPlacement's tap handler). TextMarquee / NFT data / GPS
 * placement live in their own modules (Phases 4b–6).
 */

// Mirrors Norosi.tsx: geometry is wider than the logical body so sway can't clip.
const SWAY_PADDING = 1.6;

// Mirrors Norosi.tsx HITBOX_*_MULTIPLIER: tap selection raycasts ONLY against a
// smaller invisible plane (85% width / 95% height of the LOGICAL smoke body),
// never the sway-padded visual mesh — otherwise the tappable area would be 1.6×
// wider than /ar's.
const HITBOX_WIDTH_MULTIPLIER = 0.85;
const HITBOX_HEIGHT_MULTIPLIER = 0.95;

/** userData flag marking the tap-hitbox mesh — the placement's raycast filter key. */
export const NOROSI_TAP_HITBOX_FLAG = 'norosiTapHitbox';

// Minimal surface of the (8frame) A-Frame global we touch.
type ThreeNS = typeof import('three');
type AframeGlobal = {
  THREE: ThreeNS;
  components: Record<string, unknown>;
  registerComponent: (name: string, definition: Record<string, unknown>) => void;
};

type NorosiSmokeThis = {
  el: { setObject3D: (name: string, obj: object) => void; removeObject3D: (name: string) => void };
  data: {
    width: number;
    height: number;
    topColor: string;
    bottomColor: string;
    opacity: number;
  };
  _uniforms?: NorosiUniforms;
  _geometry?: { dispose: () => void };
  _material?: { dispose: () => void };
  _hitboxGeometry?: { dispose: () => void };
  _hitboxMaterial?: { dispose: () => void };
};

/**
 * Registers the `norosi-smoke` A-Frame component once. Call after the engine /
 * 8frame is loaded (window.AFRAME present). Idempotent.
 */
export function registerNorosiSmokeComponent(): void {
  const aframe = (window as unknown as { AFRAME?: AframeGlobal }).AFRAME;
  if (!aframe || aframe.components['norosi-smoke']) return;
  const THREE = aframe.THREE;

  aframe.registerComponent('norosi-smoke', {
    schema: {
      width: { type: 'number', default: 3 },
      height: { type: 'number', default: 25 },
      // Defaults mirror the R3F Norosi fallbacks (clear / cloudy weather tokens).
      topColor: { type: 'color', default: '#F3A0B6' },
      bottomColor: { type: 'color', default: '#D3FFE2' },
      opacity: { type: 'number', default: 1 },
    },

    init(this: NorosiSmokeThis) {
      const d = this.data;
      const geometry = new THREE.PlaneGeometry(d.width * SWAY_PADDING, d.height);
      const uniforms = createNorosiUniforms({
        width: d.width,
        height: d.height,
        topColor: d.topColor,
        bottomColor: d.bottomColor,
        opacity: d.opacity,
        // Same defaults the production smokeSettings clamp to.
        swayAmplitude: 0.25,
        swayFrequency: 1.0,
        flowSpeed: 1.2,
        noiseScale: 1.8,
        noiseAmplitude: 0.18,
        edgeSoftness: 0.45,
        densityBoost: 2.5,
        alphaCurve: 0.45,
        noiseLow: 0.05,
        noiseHigh: 0.75,
        brightness: 1.0,
        targetWidthPx: 256,
        lod: 'high',
        swayPadding: SWAY_PADDING,
      });
      const material = new THREE.ShaderMaterial({
        vertexShader: singleVertexShader,
        fragmentShader: singleFragmentShader,
        uniforms: uniforms as unknown as Record<string, { value: unknown }>,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      // Base at the entity origin (rises up), matching the R3F mesh offset.
      mesh.position.y = d.height / 2;
      this.el.setObject3D('mesh', mesh);
      this._uniforms = uniforms;
      this._geometry = geometry;
      this._material = material;

      // Invisible tap hitbox — the /ar parity target (Norosi.tsx renders the
      // same plane: 0.85w×0.95h at the smoke centre, opacity 0 but visible so
      // the Raycaster sees it; colorWrite/depth off so it never draws).
      const hitboxGeometry = new THREE.PlaneGeometry(
        d.width * HITBOX_WIDTH_MULTIPLIER,
        d.height * HITBOX_HEIGHT_MULTIPLIER,
      );
      const hitboxMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        colorWrite: false,
      });
      const hitbox = new THREE.Mesh(hitboxGeometry, hitboxMaterial);
      hitbox.position.y = d.height / 2;
      hitbox.userData[NOROSI_TAP_HITBOX_FLAG] = true;
      this.el.setObject3D('hitbox', hitbox);
      this._hitboxGeometry = hitboxGeometry;
      this._hitboxMaterial = hitboxMaterial;
    },

    tick(this: NorosiSmokeThis, _time: number, deltaMs: number) {
      if (this._uniforms) this._uniforms.uTime.value += (deltaMs || 16) / 1000;
    },

    remove(this: NorosiSmokeThis) {
      this.el.removeObject3D('mesh');
      this.el.removeObject3D('hitbox');
      this._geometry?.dispose();
      this._material?.dispose();
      this._hitboxGeometry?.dispose();
      this._hitboxMaterial?.dispose();
    },
  });
}
