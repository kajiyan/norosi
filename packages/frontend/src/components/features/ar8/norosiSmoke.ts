import {
  createNorosiUniforms,
  DEFAULT_SEED,
  nextLod,
  resolveTunables,
  ribbonHitboxWidth,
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
 * Scope: the smoke plane plus the invisible tap HITBOX (the raycast target of
 * norosiPlacement's tap handler). TextMarquee / NFT data / GPS
 * placement live in their own modules (Phases 4b–6).
 */

// The on-screen width (and with it the LOD, nextLod) is measured every
// LOD_TICK_INTERVAL frames — it changes slowly as the user walks.
const LOD_TICK_INTERVAL = 10;

// Tap selection raycasts ONLY against an invisible plane as
// wide as the drawn ribbons (ribbonHitboxWidth) and 95% of the height, never the
// padded visual mesh, whose blur margin would widen the tappable area further.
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

type Vec3Like = {
  set: (x: number, y: number, z: number) => Vec3Like;
  applyMatrix4: (m: unknown) => Vec3Like;
  project: (camera: unknown) => Vec3Like;
  x: number;
};

type NorosiSmokeThis = {
  el: {
    setObject3D: (name: string, obj: object) => void;
    removeObject3D: (name: string) => void;
    // Engine-provided on a live scene; absent on the test's fake entity
    sceneEl?: { camera?: unknown; canvas?: HTMLCanvasElement } | null;
    object3D?: { matrixWorld: unknown };
  };
  data: {
    width: number;
    height: number;
    topColor: string;
    bottomColor: string;
    opacity: number;
    seed: string;
  };
  _uniforms?: NorosiUniforms;
  _lodFrame?: number;
  _pL?: Vec3Like;
  _pR?: Vec3Like;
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
      // Seeds the ribbon shapes (the tokenId); '' → DEFAULT_SEED.
      seed: { type: 'string', default: '' },
    },

    init(this: NorosiSmokeThis) {
      const d = this.data;
      const tunables = resolveTunables(); // AR shows the default look
      const uniforms = createNorosiUniforms({
        width: d.width,
        height: d.height,
        topColor: d.topColor,
        bottomColor: d.bottomColor,
        opacity: d.opacity,
        seed: d.seed || DEFAULT_SEED,
        widthPx: 256,
        lod: 'high',
        tunables,
      });
      // Plane width from the padding the shader maps x with (one source)
      const geometry = new THREE.PlaneGeometry(d.width * uniforms.uSwayPadding.value, d.height);
      this._lodFrame = 0;
      this._pL = new THREE.Vector3() as unknown as Vec3Like;
      this._pR = new THREE.Vector3() as unknown as Vec3Like;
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

      // Invisible tap hitbox at the smoke centre (opacity 0 but visible so the
      // Raycaster sees it; colorWrite/depth off so it never draws).
      const hitboxGeometry = new THREE.PlaneGeometry(
        d.width * ribbonHitboxWidth(tunables),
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
      const u = this._uniforms;
      if (!u) return;
      u.uTime.value += (deltaMs || 16) / 1000;

      // On-screen width of the logical body at mid-height (as Norosi.tsx useFrame).
      // Skipped until the engine camera exists.
      this._lodFrame = ((this._lodFrame ?? 0) + 1) % LOD_TICK_INTERVAL;
      if (this._lodFrame !== 0) return;
      const cam = this.el.sceneEl?.camera;
      const obj = this.el.object3D;
      const canvasWidth = this.el.sceneEl?.canvas?.clientWidth ?? 0;
      if (!cam || !obj || !this._pL || !this._pR || canvasWidth === 0) return;
      const { width, height } = this.data;
      const ndcL = this._pL
        .set(-width / 2, height / 2, 0)
        .applyMatrix4(obj.matrixWorld)
        .project(cam);
      const ndcR = this._pR
        .set(width / 2, height / 2, 0)
        .applyMatrix4(obj.matrixWorld)
        .project(cam);
      const widthPx = Math.abs(ndcR.x - ndcL.x) * 0.5 * canvasWidth;
      u.uWidthPx.value = Math.max(1, widthPx); // the shader's step anti-aliasing
      u.uLod.value = nextLod(u.uLod.value, widthPx);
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
