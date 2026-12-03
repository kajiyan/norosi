import * as THREE from 'three';
import { seededRandom } from './ItemDetail/kumoGenerator';

/**
 * Norosi smoke shader — the NFT's ribbon look, rendered procedurally.
 *
 * The on-chain art (Fumi.sol, mirrored by WaveSVG) strokes vertical sine
 * ribbons (width 10 px, round caps, 10 px apart, dashed 41/16 and rising
 * 57 px/s; "parent" ribbons at 85 % in the bottom half) and runs them through
 * blur(σ9) → 3-level posterize → dilate(3) → multiply. The web pages run the
 * same chain as a WebGL post-process (Norosi2D/webgl/smokePipeline.ts).
 *
 * This shader evaluates that chain analytically per fragment, in a virtual
 * "Fumi px" space where the plane's logical width is `uBandPx` px — no
 * texture, no second WebGL context, one draw call per smoke. It follows the
 * smokePipeline semantics over a TRANSPARENT background (the sky), with the
 * alpha posterized too (`uAlphaSteps`, the "C" variant the owner picked on
 * 2026-11-06): the result is a stepped, translucent ribbon silhouette rather
 * than a solid column.
 *
 * Differences from the NFT, by design:
 * - the tip keeps a little opacity (`uTopAlpha` 0.25; the NFT fades it to 0 for childless tokens)
 *   because the TextMarquee runs up the column;
 * - ribbon counts are fixed tunables, not refCount-driven;
 * - a straight core strip (`uCoreWidth`, thin by default) behind the text, through the same filter;
 * - a small whole-column sway (`uSwayAmp`).
 *
 * Every look parameter lives in RIBBON_TUNABLES (default, range, uniform): the
 * R3F Norosi, the AR component and the /dev/norosi-3d sliders all read it.
 *
 * Colours are kept as sRGB numbers (see `srgbColor`); the shader converts to
 * linear for the filter maths (SVG filters run in linearRGB) and back.
 */

/** Ribbons per group (main / parent): the GLSL loop bound is twice this. */
export const MAX_WAVES = 8;
/** Upper bound of the posterize level count (loop bound in GLSL). */
export const MAX_LEVELS = 6;
/** Ribbon amplitude range in Fumi px (Fumi.sol: 20–50 px). */
export const WAVE_AMP_MIN = 20;
export const WAVE_AMP_MAX = 50;
/** Ribbon frequency range in rad per Fumi px (Fumi.sol: 0.005–0.015). */
export const WAVE_FREQ_MIN = 0.005;
export const WAVE_FREQ_SPAN = 0.01;
export const WAVE_FREQ_MAX = WAVE_FREQ_MIN + WAVE_FREQ_SPAN;
/** Seed used when no tokenId is known (off-chain posts, schema defaults). */
export const DEFAULT_SEED = 'norosi';

const STROKE_HALF_WIDTH = 5; // stroke-width 10
const WAVE_SPACING = 10; // Fumi base-X spacing
/** The tap hitbox never gets narrower than the pre-ribbon one (85 % of the logical width). */
const MIN_HITBOX_WIDTH = 0.85;

type TunableSpec = { uniform: string; default: number; min: number; max: number; step: number };

/**
 * The look's tunables: default, slider range and the uniform each one drives.
 * Fumi.sol's values are the defaults unless noted; the owner's picks (2026-11-06,
 * /dev/norosi-3d) set waveCount, parentWaveCount, ampScale, topAlpha, coreWidth,
 * dashStagger and flowSpeed.
 */
export const RIBBON_TUNABLES = {
  /** Fumi px per logical width: the pattern's scale against the smoke width. */
  bandPx: { uniform: 'uBandPx', default: 90, min: 30, max: 300, step: 1 },
  waveCount: { uniform: 'uWaveCount', default: 5, min: 1, max: MAX_WAVES, step: 1 },
  /** The NFT's "parent" ribbons: bottom half, 85 % opacity. */
  parentWaveCount: { uniform: 'uParentWaveCount', default: 6, min: 0, max: MAX_WAVES, step: 1 },
  ampScale: { uniform: 'uAmpScale', default: 1.2, min: 0, max: 2.5, step: 0.05 },
  freqScale: { uniform: 'uFreqScale', default: 1, min: 0.25, max: 4, step: 0.05 },
  blurSigma: { uniform: 'uBlurSigma', default: 9, min: 1, max: 20, step: 0.5 },
  dilate: { uniform: 'uDilate', default: 3, min: 0, max: 8, step: 0.5 },
  levels: { uniform: 'uLevels', default: 3, min: 2, max: MAX_LEVELS, step: 1 },
  /** 1 = posterize the alpha as well (stepped silhouette), 0 = the plain NFT filter. */
  alphaSteps: { uniform: 'uAlphaSteps', default: 1, min: 0, max: 1, step: 1 },
  /** Gain on the blurred coverage before the steps. */
  density: { uniform: 'uDensity', default: 1, min: 0.2, max: 3, step: 0.05 },
  /** Gradient opacity at the tip (the NFT uses 0 for a token without children). */
  topAlpha: { uniform: 'uTopAlpha', default: 0.25, min: 0, max: 1, step: 0.05 },
  /** Where the token → parent colour gradient starts, from the top (NFT 0.7). */
  gradientStart: { uniform: 'uGradientStart', default: 0.7, min: 0.3, max: 0.95, step: 0.05 },
  /**
   * 0 = posterize the gradient colour per pixel (the NFT: the stepped colour flips
   * on one line), 1 = blend the two ends' stepped colours across the gradient.
   */
  colorBlend: { uniform: 'uColorBlend', default: 1, min: 0, max: 1, step: 0.05 },
  /** Straight core strip as a fraction of the logical width (0 = none). */
  coreWidth: { uniform: 'uCoreWidth', default: 0.25, min: 0, max: 1, step: 0.05 },
  /** Visible dash gap in Fumi px: dasharray gap 16 minus the round caps (10). */
  dashGap: { uniform: 'uDashGap', default: 6, min: 0, max: 40, step: 1 },
  /** Per-ribbon dash phase offset, in periods (the NFT aligns them: 0). */
  dashStagger: { uniform: 'uDashStagger', default: 0.2, min: 0, max: 1, step: 0.05 },
  /** Dash rise speed (1 = the NFT's 57 px/s) and sway phase speed. */
  flowSpeed: { uniform: 'uFlowSpeed', default: 2, min: 0, max: 3, step: 0.05 },
  /** Whole-column sway, fraction of the logical width. */
  swayAmplitude: { uniform: 'uSwayAmp', default: 0.04, min: 0, max: 0.3, step: 0.01 },
  swayFrequency: { uniform: 'uSwayFreq', default: 1, min: 0, max: 5, step: 0.1 },
} as const satisfies Record<string, TunableSpec>;

export type RibbonTunableKey = keyof typeof RIBBON_TUNABLES;
export type RibbonTunables = Record<RibbonTunableKey, number>;
type TunableUniformName = (typeof RIBBON_TUNABLES)[RibbonTunableKey]['uniform'];

export const RIBBON_TUNABLE_KEYS = Object.keys(RIBBON_TUNABLES) as RibbonTunableKey[];

/** Defaults for anything missing or non-finite; clamps to the range; rounds integer knobs. */
export function resolveTunables(input: Partial<RibbonTunables> = {}): RibbonTunables {
  const out = {} as RibbonTunables;
  for (const key of RIBBON_TUNABLE_KEYS) {
    const spec: TunableSpec = RIBBON_TUNABLES[key];
    const raw = input[key];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : spec.default;
    const clamped = Math.min(spec.max, Math.max(spec.min, value));
    out[key] = spec.step === 1 ? Math.round(clamped) : clamped;
  }
  return out;
}

/**
 * Fumi px from the column centre (before the sway) to where any ribbon can reach:
 * the outermost resting centreline, plus the full amplitude, plus a band of
 * `halfWidth` around the centreline widened by √(1 + slope²). The shader measures
 * the distance to a ribbon perpendicular to it, so on a steep stretch its
 * horizontal cross-section grows by that factor. Taking each term at its own
 * maximum gives a simple upper bound that holds for every seed.
 */
function ribbonReachPx(t: RibbonTunables, halfWidth: number): number {
  const amp = WAVE_AMP_MAX * t.ampScale;
  const slope = amp * WAVE_FREQ_MAX * t.freqScale;
  const offset = 0.5 * (Math.max(t.waveCount, t.parentWaveCount) - 1) * WAVE_SPACING;
  return offset + amp + halfWidth * Math.hypot(1, slope);
}

/**
 * Plane width / logical width so everything the shader can draw fits: the ribbons
 * with their stroke, blur (coverage is exactly 0 beyond 1.9 σ, so 2 σ) and dilate
 * (ribbonReachPx), or the core strip; plus the sway. The fragment shader discards
 * outside the same bound, evaluated per height.
 */
export function ribbonPadding(t: RibbonTunables): number {
  const margin = 2 * t.blurSigma + t.dilate;
  const ribbons = ribbonReachPx(t, STROKE_HALF_WIDTH + margin);
  const core = 0.5 * t.coreWidth * t.bandPx + margin;
  const extent = Math.max(ribbons, core) + t.swayAmplitude * t.bandPx;
  return Math.max(1, (2 * extent) / t.bandPx);
}

/**
 * Tap hitbox width / logical width: the drawn strokes (ribbonReachPx with the
 * stroke half-width, no blur or dilate) or the core, plus the column sway that
 * shifts either side, so a tap on a visible ribbon selects the smoke.
 */
export function ribbonHitboxWidth(t: RibbonTunables): number {
  const body =
    Math.max(ribbonReachPx(t, STROKE_HALF_WIDTH), 0.5 * t.coreWidth * t.bandPx) +
    t.swayAmplitude * t.bandPx;
  return Math.max(MIN_HITBOX_WIDTH, (2 * body) / t.bandPx);
}

/**
 * LOD 0 / 1 / 2 from the on-screen width (CSS px) of the logical body, with
 * hysteresis: upgrade eagerly, downgrade only well below the threshold, so the
 * look does not flicker at a boundary. Shared by the R3F Norosi and AR.
 */
export function nextLod(current: number, widthPx: number): number {
  if (current >= 2) return widthPx < 64 ? 0 : widthPx < 160 ? 1 : 2;
  if (current >= 1) return widthPx >= 200 ? 2 : widthPx < 64 ? 0 : 1;
  return widthPx >= 200 ? 2 : widthPx >= 96 ? 1 : 0;
}

export const singleVertexShader = `
  varying vec2 vUv;
  void main(){
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TUNABLE_UNIFORM_DECLS = RIBBON_TUNABLE_KEYS.map(
  (key) => `  uniform float ${RIBBON_TUNABLES[key].uniform};`,
).join('\n');

export const singleFragmentShader = `
  precision highp float;
  varying vec2 vUv;

  #define MAX_WAVES ${MAX_WAVES}
  #define MAX_RIBBONS ${MAX_WAVES * 2}
  #define MAX_LEVELS ${MAX_LEVELS}
  #define STROKE_HW ${STROKE_HALF_WIDTH}.0
  #define WAVE_SPACING ${WAVE_SPACING}.0
  #define WAVE_AMP_MAX ${WAVE_AMP_MAX}.0
  #define WAVE_FREQ_MAX ${WAVE_FREQ_MAX}
  #define DASH_PERIOD 57.0    // stroke-dasharray 41 16
  #define DASH_SPEED 57.0     // stroke-dashoffset 456 over 8 s
  #define PARENT_TOP 0.5      // parent ribbons: Fumi y 200..420 of the 400 canvas
  #define PARENT_SPAN 0.55
  #define PARENT_ALPHA 0.85

  uniform float uTime;
  uniform vec3  uTopColor;    // token colour, sRGB numbers
  uniform vec3  uBottomColor; // parent colour (gradient bottom), sRGB numbers
  uniform float uOpacity;
  uniform vec3  uTopStep;     // the end colours posterized in linear light (applyTunables)
  uniform vec3  uBottomStep;
  uniform float uWidthPx;     // on-screen CSS px of the logical width (step anti-aliasing)
  uniform float uLod;         // 0 soft ribbons, 1 + dashes and steps, 2 + dilate
  uniform float uSwayPadding; // plane width / logical width
  uniform float uAspect;      // height / width
${TUNABLE_UNIFORM_DECLS}
  uniform vec3  uWave[MAX_RIBBONS]; // (amplitude px, frequency rad/px, phase): main, then parent

  // Normal CDF approximation (no transcendentals; |err| < 0.04, exactly 0 / 1 past 1.9).
  float phi(float z) { return smoothstep(-1.9, 1.9, z); }
  // A box of half-width hw blurred by N(0, sigma^2), at distance d from its centre.
  float cov(float d, float hw) { return phi((d + hw) / uBlurSigma) - phi((d - hw) / uBlurSigma); }
  // A vertical span [y0, y1] blurred the same way (the stroke ends).
  float span(float y, float y0, float y1) {
    return phi((y1 - y) / uBlurSigma) - phi((y0 - y) / uBlurSigma);
  }
  vec3 toLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  }
  vec3 toSrgb(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }
  // feComponentTransfer discrete with evenly spaced levels, anti-aliased by w.
  float stepsAA(float c, float w) {
    float q = 0.0;
    for (int k = 1; k < MAX_LEVELS; k++) {
      float fk = float(k);
      if (fk >= uLevels) break;
      q += smoothstep(fk / uLevels - w, fk / uLevels + w, c);
    }
    return q / (uLevels - 1.0);
  }
  vec3 stepsHard(vec3 c) {
    return min(floor(c * uLevels), vec3(uLevels - 1.0)) / (uLevels - 1.0);
  }

  void main() {
    float hPx = uBandPx * uAspect;
    float y = vUv.y * hPx;
    float x = (vUv.x - 0.5) * uSwayPadding * uBandPx
            - uSwayAmp * uBandPx * sin(6.28318 * uSwayFreq * vUv.y + uTime * uFlowSpeed);
    float R = uLod > 1.5 ? uDilate : 0.0;     // medium / low skip the dilate

    // Fumi amplitude pinch per group, and the farthest any stroke can reach at this
    // height (ribbonPadding's bound): coverage is exactly 0 beyond it, skip the loop.
    float envMain = sin(3.14159 * vUv.y);
    float envParent = sin(3.14159 * clamp((PARENT_TOP - vUv.y) / PARENT_SPAN, 0.0, 1.0));
    float envAll = max(envMain, uParentWaveCount > 0.5 ? envParent : 0.0);
    float aMax = WAVE_AMP_MAX * uAmpScale * envAll;
    float sMax = aMax * WAVE_FREQ_MAX * uFreqScale;
    float margin = 2.0 * uBlurSigma + R;
    float reach = max(
      0.5 * uCoreWidth * uBandPx + margin,
      0.5 * (max(uWaveCount, uParentWaveCount) - 1.0) * WAVE_SPACING + aMax
        + (STROKE_HW + margin) * sqrt(1.0 + sMax * sMax));
    if (abs(x) > reach) discard;

    float inset = 2.0 * uBlurSigma;           // stroke ends sit inside the plane
    float mainB = span(y, inset, hPx - inset);
    float mainD = span(y, inset - R, hPx - inset + R);
    float parentB = span(y, inset, PARENT_TOP * hPx);
    float parentD = span(y, inset - R, PARENT_TOP * hPx + R);
    bool dashes = uLod > 0.5 && uDashGap > 0.0;
    float gapHW = 0.5 * uDashGap;
    float dashY = y - uTime * uFlowSpeed * DASH_SPEED;   // dashes rise

    // Blurred coverage of the strokes (ab), and the same dilated by R (ad).
    float ab = 0.0;
    float ad = 0.0;
    for (int i = 0; i < MAX_RIBBONS; i++) {
      bool parent = i >= MAX_WAVES;
      float j = parent ? float(i - MAX_WAVES) : float(i);
      float count = parent ? uParentWaveCount : uWaveCount;
      if (j >= count) continue;
      float env = parent ? envParent : envMain;
      vec3 w = uWave[i];
      float A = w.x * uAmpScale * env;
      float f = w.y * uFreqScale;
      float ang = f * y + w.z;
      float xi = (j - 0.5 * (count - 1.0)) * WAVE_SPACING + A * sin(ang);
      float slope = A * f * cos(ang);
      float d = abs(x - xi) * inversesqrt(1.0 + slope * slope); // perpendicular distance
      float mB = 1.0;
      float mD = 1.0;
      if (dashes) {
        float g = mod(dashY + j * uDashStagger * DASH_PERIOD, DASH_PERIOD) - 0.5 * DASH_PERIOD;
        mB = 1.0 - cov(g, gapHW);
        mD = 1.0 - cov(g, max(gapHW - R, 0.0));
      }
      float weight = parent ? PARENT_ALPHA : 1.0;
      ab += weight * cov(d, STROKE_HW) * mB * (parent ? parentB : mainB);
      ad += weight * cov(max(d - R, 0.0), STROKE_HW) * mD * (parent ? parentD : mainD);
    }
    float coreHW = 0.5 * uCoreWidth * uBandPx;
    ab += cov(abs(x), coreHW) * mainB;
    ad += cov(max(abs(x) - R, 0.0), coreHW) * mainD;

    // Stroke paint: the SVG linearGradient (offset 0 = top; token colour down to
    // uGradientStart, parent colour at the bottom), eased so no edge shows where it starts.
    float gT = 1.0 - vUv.y;
    float gMix = smoothstep(0.0, 1.0,
                            clamp((gT - uGradientStart) / (1.0 - uGradientStart), 0.0, 1.0));
    vec3 s = mix(uTopColor, uBottomColor, gMix);
    float gA = mix(uTopAlpha, 1.0, clamp(gT / uGradientStart, 0.0, 1.0));
    float Ab = clamp(ab * uDensity, 0.0, 1.0) * gA;
    float Ad = clamp(ad * uDensity, 0.0, 1.0) * gA;

    vec3 col;
    float alpha;
    if (uLod < 0.5) {
      col = s;      // far away: soft ribbons only
      alpha = Ab;
    } else {
      vec3 sl = toLinear(s);
      // ~half a screen px; capped so a tiny smoke never lifts the 0 level off zero
      float aa = min(0.2 / uBlurSigma * uBandPx / uWidthPx, 0.5 / uLevels);
      float qd = uAlphaSteps > 0.5 ? stepsAA(Ad, aa) : Ad;        // posterized + dilated alpha
      vec3 Cs = sl * Ab;                                           // blurred (premultiplied)
      // Posterized colour: per pixel (NFT) or the two ends' steps blended along the gradient
      vec3 stepped = mix(stepsHard(sl), mix(uTopStep, uBottomStep, gMix), uColorBlend);
      vec3 Cb = stepped * qd;                                      // posterized + dilated
      vec3 co = Cs * Cb + Cs * (1.0 - qd) + Cb * (1.0 - Ab);       // feBlend multiply
      alpha = Ab + qd - Ab * qd;
      col = alpha > 0.0 ? toSrgb(clamp(co / alpha, 0.0, 1.0)) : vec3(0.0);
    }
    alpha *= uOpacity;
    if (alpha < 0.002) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

export type NorosiUniforms = {
  uTime: THREE.IUniform<number>;
  uTopColor: THREE.IUniform<THREE.Color>;
  uBottomColor: THREE.IUniform<THREE.Color>;
  uOpacity: THREE.IUniform<number>;
  uTopStep: THREE.IUniform<THREE.Vector3>;
  uBottomStep: THREE.IUniform<THREE.Vector3>;
  uWidthPx: THREE.IUniform<number>;
  uLod: THREE.IUniform<number>;
  uSwayPadding: THREE.IUniform<number>;
  uAspect: THREE.IUniform<number>;
  uWave: THREE.IUniform<THREE.Vector3[]>;
} & Record<TunableUniformName, THREE.IUniform<number>>;

export interface NorosiUniformDefaults {
  width: number;
  height: number;
  topColor: string;
  bottomColor: string;
  opacity: number;
  /** Seeds the ribbon shapes (a tokenId, or DEFAULT_SEED). */
  seed: string;
  /** On-screen CSS px of the logical width (a first guess; the frame loop updates it). */
  widthPx: number;
  lod: 'low' | 'medium' | 'high';
  /** Look overrides; anything missing takes its RIBBON_TUNABLES default. */
  tunables?: Partial<RibbonTunables>;
}

/**
 * A colour whose components are the CSS sRGB numbers, unconverted. The shader
 * linearises them itself and writes sRGB back, so the palette value comes out
 * on screen; `new THREE.Color(hex)` would store the linearised value instead.
 */
export function srgbColor(style: string): THREE.Color {
  return new THREE.Color().setStyle(style, THREE.LinearSRGBColorSpace);
}

/** FNV-1a 32-bit hash of a string (a tokenId is a long decimal string). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Fills the per-ribbon (amplitude, frequency, phase) array from a seed, in place. */
export function setWaveParams(uniforms: NorosiUniforms, seed: string): void {
  const rng = seededRandom(hashString(seed));
  for (const wave of uniforms.uWave.value) {
    wave.set(
      WAVE_AMP_MIN + rng() * (WAVE_AMP_MAX - WAVE_AMP_MIN),
      WAVE_FREQ_MIN + rng() * WAVE_FREQ_SPAN,
      rng() * Math.PI * 2,
    );
  }
}

/** The shader's stepsHard(toLinear(c)), on the CPU: a colour posterized in linear light. */
function stepLinear(c: THREE.Color, levels: number, out: THREE.Vector3): void {
  const step = (v: number) => {
    const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    return Math.min(Math.floor(linear * levels), levels - 1) / (levels - 1);
  };
  out.set(step(c.r), step(c.g), step(c.b));
}

/**
 * Writes resolved tunables and what they imply — the plane padding and the
 * posterized end colours — into the uniforms. Call again after changing a colour.
 */
export function applyTunables(uniforms: NorosiUniforms, tunables: RibbonTunables): void {
  for (const key of RIBBON_TUNABLE_KEYS) {
    uniforms[RIBBON_TUNABLES[key].uniform].value = tunables[key];
  }
  uniforms.uSwayPadding.value = ribbonPadding(tunables);
  stepLinear(uniforms.uTopColor.value, tunables.levels, uniforms.uTopStep.value);
  stepLinear(uniforms.uBottomColor.value, tunables.levels, uniforms.uBottomStep.value);
}

export function createNorosiUniforms(defaults: NorosiUniformDefaults): NorosiUniforms {
  const { width, height, topColor, bottomColor, opacity, seed, widthPx, lod } = defaults;

  const tunableUniforms = {} as Record<TunableUniformName, THREE.IUniform<number>>;
  for (const key of RIBBON_TUNABLE_KEYS) {
    tunableUniforms[RIBBON_TUNABLES[key].uniform] = { value: 0 };
  }
  const uniforms: NorosiUniforms = {
    uTime: { value: 0 },
    uTopColor: { value: srgbColor(topColor) },
    uBottomColor: { value: srgbColor(bottomColor) },
    uOpacity: { value: opacity },
    uTopStep: { value: new THREE.Vector3() },
    uBottomStep: { value: new THREE.Vector3() },
    uWidthPx: { value: widthPx },
    uLod: { value: toLodValue(lod) },
    uSwayPadding: { value: 1 },
    uAspect: { value: height / width },
    uWave: { value: Array.from({ length: MAX_WAVES * 2 }, () => new THREE.Vector3()) },
    ...tunableUniforms,
  };
  applyTunables(uniforms, resolveTunables(defaults.tunables));
  setWaveParams(uniforms, seed);
  return uniforms;
}

export function toLodValue(lod: 'low' | 'medium' | 'high'): number {
  if (lod === 'low') return 0.0;
  if (lod === 'medium') return 1.0;
  return 2.0;
}
