/**
 * Phase 4b — port the Norosi TextMarquee so it overlays the smoke exactly like the
 * production R3F version (`components/features/TextMarquee.tsx`, placed by
 * `Norosi.tsx`): a vertical band, message scrolling up the smoke column, transparent
 * background so the smoke shows through, white text.
 *
 * This is a faithful trace of the production behaviour:
 *  - the marquee plane is `width = smoke.height` × `height = smoke.width * heightScale`,
 *    geometry `translate(-width/2, 0, 0)`, mesh `rotation.z = -π/2` → after the
 *    rotation the band runs vertically from y=0 up to y=smoke.height, matching the
 *    smoke; positioned at the smoke base (Norosi places it at the group origin, z+0.1).
 *  - a dedicated marquee SHADER scrolls UV.x with `fract` (seamless loop) + an
 *    `edgeFade`; the canvas has a TRANSPARENT background (Norosi passes
 *    `bgColor='rgba(0,0,0,0)'`) so only the white glyphs composite over the smoke.
 *  - font size is derived from the smoke width (`worldWidthForFont`), and
 *    `uRepeat`/`uOffset.y` come from the canvas↔plane pixel ratio.
 *
 * Like norosiSmoke.ts, the CanvasTexture / material / mesh are built with
 * `AFRAME.THREE` (8frame's three), not the app's `three`, to dodge the dual-three
 * trap. The marquee GLSL mirrors TextMarquee.tsx (kept here so we don't import the
 * R3F module and pull @react-three/fiber into the /ar8 chunk).
 *
 * Not yet matched (later phase): the iOS texture-size cap + raster down-scaling for
 * very long messages (TextMarquee's `texturePolicyCap`); only matters past ~4k px.
 */

// Mirrors TextMarquee.tsx's MARQUEE_VERTEX_SHADER / MARQUEE_FRAGMENT_SHADER.
const MARQUEE_VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const MARQUEE_FRAGMENT_SHADER = `
  precision highp float;
  uniform sampler2D uMap;
  uniform vec2 uRepeat;
  uniform vec2 uOffset;
  uniform float uOpacity;
  uniform float uEdgeFade;
  varying vec2 vUv;
  void main() {
    vec2 scrolledUv = vUv * uRepeat + uOffset;
    scrolledUv.x = fract(scrolledUv.x);
    vec4 texColor = texture2D(uMap, scrolledUv);
    float edgeAlpha = smoothstep(0.0, uEdgeFade, vUv.x);
    gl_FragColor = vec4(texColor.rgb, texColor.a * uOpacity * edgeAlpha);
  }
`;

// Production constants (TextMarquee.tsx).
const PIXELS_PER_WORLD_UNIT = 100;
const DEFAULT_WORLD_WIDTH_REF = 3; // Norosi default smoke width
// Texture-size cap (mirrors TextMarquee's texturePolicyCap, GPU maxTextureSize floor).
// A long real message (the contract allows up to 500 bytes) can produce a canvas wider
// than the GPU max texture, which Safari resizes synchronously (main-thread jank / OOM).
const TEXTURE_CAP_PX = 4096;
const FONT_FAMILY =
  "'Hiragino Kaku Gothic ProN', 'ヒラギノ角ゴ ProN W3', 'Meiryo', 'メイリオ', 'Noto Sans CJK JP', sans-serif";

type ThreeNS = typeof import('three');
type AframeGlobal = {
  THREE: ThreeNS;
  components: Record<string, unknown>;
  registerComponent: (name: string, definition: Record<string, unknown>) => void;
};

type Vec2Like = { x: number; y: number; set: (x: number, y: number) => void };
type Disposable = { dispose: () => void };
type MarqueeMaterial = {
  uniforms: { uRepeat: { value: Vec2Like }; uOffset: { value: Vec2Like } };
  dispose: () => void;
};

type NorosiTextThis = {
  el: { setObject3D: (name: string, obj: object) => void; removeObject3D: (name: string) => void };
  data: {
    message: string;
    color: string;
    smokeWidth: number;
    smokeHeight: number;
    heightScale: number;
    horizontalPadding: number;
    speed: number;
    edgeFade: number;
  };
  _material?: MarqueeMaterial;
  _texture?: Disposable;
  _geometry?: Disposable;
  _repeatX: number;
};

/** Registers the `norosi-text` A-Frame component once. Idempotent. */
export function registerNorosiTextComponent(): void {
  const aframe = (window as unknown as { AFRAME?: AframeGlobal }).AFRAME;
  if (!aframe || aframe.components['norosi-text']) return;
  const THREE = aframe.THREE;

  aframe.registerComponent('norosi-text', {
    schema: {
      message: { type: 'string', default: 'のろし ・ 狼煙 ・ NOROSI　' },
      color: { type: 'color', default: '#ffffff' },
      // Dimensions of the smoke this band wraps (matches norosi-smoke defaults).
      smokeWidth: { type: 'number', default: 3 },
      smokeHeight: { type: 'number', default: 25 },
      heightScale: { type: 'number', default: 0.76 },
      horizontalPadding: { type: 'number', default: 1.0 },
      speed: { type: 'number', default: 0.2 }, // loops of the display width / second
      edgeFade: { type: 'number', default: 0.12 },
    },

    init(this: NorosiTextThis) {
      const d = this.data;
      // Plane: width = smoke height (vertical extent after the −π/2 rotation),
      // height = smoke width × heightScale (band thickness). (Norosi.tsx)
      const planeWidth = d.smokeHeight;
      const planeHeight = d.smokeWidth * d.heightScale;
      const worldWidthForFont = d.smokeWidth;

      const baseFontPixelSize = Math.max(
        12,
        PIXELS_PER_WORLD_UNIT * (worldWidthForFont / DEFAULT_WORLD_WIDTH_REF),
      );

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const text = d.message;
      // Cap the raster (TextMarquee.texturePolicyCap): scale the font down when the pattern
      // would exceed TEXTURE_CAP_PX, then clamp the canvas width — so a long message can't
      // allocate an over-cap texture.
      ctx.font = `bold ${baseFontPixelSize}px ${FONT_FAMILY}`;
      const basePatternWidth =
        ctx.measureText(text).width + baseFontPixelSize * d.horizontalPadding;
      const capScale = basePatternWidth > TEXTURE_CAP_PX ? TEXTURE_CAP_PX / basePatternWidth : 1;
      const fontPixelSize = Math.max(1, baseFontPixelSize * capScale);

      ctx.font = `bold ${fontPixelSize}px ${FONT_FAMILY}`;
      const metrics = ctx.measureText(text);
      const patternWidth = metrics.width + fontPixelSize * d.horizontalPadding;
      const canvasHeight = Math.max(1, Math.floor(fontPixelSize * 2));
      canvas.width = Math.max(1, Math.min(TEXTURE_CAP_PX, Math.ceil(patternWidth)));
      canvas.height = canvasHeight;

      // Transparent background (bgColor rgba(0,0,0,0)) + white glyphs.
      ctx.font = `bold ${fontPixelSize}px ${FONT_FAMILY}`;
      ctx.fillStyle = d.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (metrics.width > 0) ctx.fillText(text, 0, canvasHeight / 2);

      const ascent = metrics.actualBoundingBoxAscent ?? fontPixelSize * 0.8;
      const descent = metrics.actualBoundingBoxDescent ?? fontPixelSize * 0.2;
      const verticalPadding = Math.max(2, Math.floor(fontPixelSize * 0.25));
      const sliceHeight = Math.min(canvasHeight, Math.ceil(ascent + descent + verticalPadding));

      const pixelsPerWorldUnit = sliceHeight / planeHeight;
      const displayPixelWidth = planeWidth * pixelsPerWorldUnit;
      const repeatX = canvas.width > 0 ? displayPixelWidth / canvas.width : 0;
      const repeatY = sliceHeight / canvasHeight;
      const yOffset = (canvasHeight - sliceHeight) / 2 / canvasHeight;

      const texture = new THREE.CanvasTexture(canvas);
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;

      const material = new THREE.ShaderMaterial({
        vertexShader: MARQUEE_VERTEX_SHADER,
        fragmentShader: MARQUEE_FRAGMENT_SHADER,
        uniforms: {
          uMap: { value: texture },
          uRepeat: { value: new THREE.Vector2(repeatX, repeatY) },
          uOffset: { value: new THREE.Vector2(0, yOffset) },
          uOpacity: { value: 1.0 },
          uEdgeFade: { value: d.edgeFade },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const geometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
      geometry.translate(-planeWidth / 2, 0, 0);

      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.z = -Math.PI / 2; // horizontal band → vertical, up the smoke
      this.el.setObject3D('mesh', mesh);

      this._material = material as unknown as MarqueeMaterial;
      this._texture = texture;
      this._geometry = geometry;
      this._repeatX = repeatX;
    },

    tick(this: NorosiTextThis, _time: number, deltaMs: number) {
      const m = this._material;
      if (!m) return;
      // speed = loops of the display width per second (TextMarquee semantics).
      m.uniforms.uOffset.value.x += this._repeatX * this.data.speed * ((deltaMs || 16) / 1000);
    },

    remove(this: NorosiTextThis) {
      this.el.removeObject3D('mesh');
      this._texture?.dispose();
      this._material?.dispose();
      this._geometry?.dispose();
    },
  });
}
