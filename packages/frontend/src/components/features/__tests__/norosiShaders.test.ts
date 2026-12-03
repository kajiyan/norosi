import * as THREE from 'three';
import {
  applyTunables,
  createNorosiUniforms,
  hashString,
  MAX_WAVES,
  nextLod,
  RIBBON_TUNABLES,
  RIBBON_TUNABLE_KEYS,
  resolveTunables,
  ribbonHitboxWidth,
  ribbonPadding,
  setWaveParams,
  singleFragmentShader,
  singleVertexShader,
  srgbColor,
  toLodValue,
  WAVE_AMP_MAX,
  WAVE_AMP_MIN,
  WAVE_FREQ_MAX,
  WAVE_FREQ_MIN,
  WAVE_FREQ_SPAN,
  type NorosiUniformDefaults,
  type RibbonTunables,
} from '../norosiShaders';

const defaultParams: NorosiUniformDefaults = {
  width: 2,
  height: 6,
  topColor: '#F7D6BA',
  bottomColor: '#F3A0B6',
  opacity: 1.0,
  seed: '1',
  widthPx: 100,
  lod: 'medium',
};

/**
 * How far (Fumi px, before the sway) a band of `halfWidth` around any ribbon reaches,
 * as the shader draws it: it measures the distance perpendicular to the ribbon, so the
 * band's horizontal half-width is halfWidth·√(1 + slope²). Edge and slope only grow with
 * the amplitude and frequency, so the worst seed has both at their maxima; scan its phase.
 */
function worstReachPx(t: RibbonTunables, halfWidth: number): number {
  const amp = WAVE_AMP_MAX * t.ampScale;
  const freq = WAVE_FREQ_MAX * t.freqScale;
  const offset = (Math.max(t.waveCount, t.parentWaveCount) - 1) * 5;
  let reach = 0;
  for (let k = 0; k <= 2000; k++) {
    const th = (k / 2000) * (Math.PI / 2);
    const edge = amp * Math.sin(th) + halfWidth * Math.hypot(1, amp * freq * Math.cos(th));
    reach = Math.max(reach, offset + edge);
  }
  return reach;
}

const BASE_UNIFORMS = [
  'uTime',
  'uTopColor',
  'uBottomColor',
  'uOpacity',
  'uTopStep',
  'uBottomStep',
  'uWidthPx',
  'uLod',
  'uSwayPadding',
  'uAspect',
  'uWave',
];

describe('norosiShaders', () => {
  describe('createNorosiUniforms', () => {
    it('creates exactly the uniforms the fragment shader declares, as { value } objects', () => {
      const uniforms = createNorosiUniforms(defaultParams);
      const tunableUniforms = RIBBON_TUNABLE_KEYS.map((key) => RIBBON_TUNABLES[key].uniform);
      const expected = [...BASE_UNIFORMS, ...tunableUniforms];
      expect(Object.keys(uniforms).sort()).toEqual([...expected].sort());
      for (const name of expected) {
        expect(Object.keys(uniforms[name as keyof typeof uniforms])).toEqual(['value']);
        expect(singleFragmentShader).toMatch(new RegExp(`uniform \\w+ +${name}\\b`));
      }
    });

    it('applies the RIBBON_TUNABLES defaults when no overrides are given', () => {
      const u = createNorosiUniforms(defaultParams);
      for (const key of RIBBON_TUNABLE_KEYS) {
        expect(u[RIBBON_TUNABLES[key].uniform].value).toBe(RIBBON_TUNABLES[key].default);
      }
      expect(u.uSwayPadding.value).toBe(ribbonPadding(resolveTunables()));
    });

    it('applies overrides, clamped to their range', () => {
      const u = createNorosiUniforms({
        ...defaultParams,
        tunables: { bandPx: 120, blurSigma: 999, waveCount: 4.6 },
      });
      expect(u.uBandPx.value).toBe(120);
      expect(u.uBlurSigma.value).toBe(RIBBON_TUNABLES.blurSigma.max);
      expect(u.uWaveCount.value).toBe(5);
    });

    it('maps the base settings to their uniforms', () => {
      const u = createNorosiUniforms(defaultParams);
      expect(u.uTime.value).toBe(0);
      expect(u.uOpacity.value).toBe(1.0);
      expect(u.uAspect.value).toBe(3);
      expect(u.uLod.value).toBe(1.0);
    });

    it('keeps the palette hex as sRGB numbers (no linearisation)', () => {
      // The shader linearises for the filter maths and writes sRGB back; a
      // pre-linearised value would come out darker (#F7D6BA → #EDAB7D).
      const u = createNorosiUniforms(defaultParams);
      expect(u.uTopColor.value).toBeInstanceOf(THREE.Color);
      expect(u.uTopColor.value.r).toBeCloseTo(0xf7 / 255, 5);
      expect(u.uTopColor.value.g).toBeCloseTo(0xd6 / 255, 5);
      expect(u.uTopColor.value.b).toBeCloseTo(0xba / 255, 5);
      expect(u.uBottomColor.value.r).toBeCloseTo(0xf3 / 255, 5);
    });

    it('accepts the CSS colour syntaxes THREE.Color.setStyle supports', () => {
      for (const style of ['red', 'rgb(255,0,0)', 'hsl(240,100%,50%)', '#abc']) {
        const c = srgbColor(style);
        expect(Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b)).toBe(true);
      }
      expect(srgbColor('red').r).toBe(1);
      expect(srgbColor('rgb(255,0,0)').g).toBe(0);
    });

    it('starts uWidthPx at the given on-screen width', () => {
      expect(createNorosiUniforms(defaultParams).uWidthPx.value).toBe(100);
    });

    it('posterizes the end colours in linear light, as the shader would', () => {
      // #F7D6BA → linear (0.930, 0.672, 0.491): 3 levels → (1, 1, 0.5); 6 → (1, 0.8, 0.4)
      const u = createNorosiUniforms(defaultParams);
      expect(u.uTopStep.value.toArray()).toEqual([1, 1, 0.5]);
      applyTunables(u, resolveTunables({ levels: 6 }));
      expect(u.uTopStep.value.toArray()).toEqual([1, 0.8, 0.4]);
      // a colour change is picked up by the next applyTunables
      u.uBottomColor.value.copy(srgbColor('#000000'));
      applyTunables(u, resolveTunables());
      expect(u.uBottomStep.value.toArray()).toEqual([0, 0, 0]);
    });

    it('maps lod names to 0 / 1 / 2', () => {
      expect(createNorosiUniforms({ ...defaultParams, lod: 'low' }).uLod.value).toBe(0.0);
      expect(createNorosiUniforms({ ...defaultParams, lod: 'medium' }).uLod.value).toBe(1.0);
      expect(createNorosiUniforms({ ...defaultParams, lod: 'high' }).uLod.value).toBe(2.0);
    });
  });

  describe('tunables', () => {
    it('resolveTunables fills defaults, clamps, and rounds integer knobs', () => {
      const t = resolveTunables({ density: Number.NaN, dilate: -5, levels: 3.6, ampScale: 1.33 });
      expect(t.density).toBe(RIBBON_TUNABLES.density.default);
      expect(t.dilate).toBe(RIBBON_TUNABLES.dilate.min);
      expect(t.levels).toBe(4);
      expect(t.ampScale).toBe(1.33);
      expect(Object.keys(t).sort()).toEqual([...RIBBON_TUNABLE_KEYS].sort());
    });

    it('every default lies inside its range', () => {
      for (const key of RIBBON_TUNABLE_KEYS) {
        const spec = RIBBON_TUNABLES[key];
        expect(spec.default).toBeGreaterThanOrEqual(spec.min);
        expect(spec.default).toBeLessThanOrEqual(spec.max);
      }
    });

    it('ribbonPadding covers the widest ribbon, its blur and the sway', () => {
      const t = resolveTunables();
      const halfPx = (ribbonPadding(t) * t.bandPx) / 2;
      const bundle = (Math.max(t.waveCount, t.parentWaveCount) - 1) * 5 + 5 + WAVE_AMP_MAX;
      expect(halfPx).toBeGreaterThanOrEqual(bundle + 2 * t.blurSigma + t.dilate);
      // grows with the amplitude, never below the logical width
      expect(ribbonPadding({ ...t, ampScale: 2 })).toBeGreaterThan(ribbonPadding(t));
      expect(ribbonPadding({ ...t, ampScale: 0, blurSigma: 1, bandPx: 300 })).toBe(1);
    });

    it('ribbonPadding also covers a steep stroke at the slider maxima', () => {
      // Coverage ends 1.9 σ past the stroke, plus the dilate
      const t = resolveTunables({ ampScale: 2.5, freqScale: 4 });
      const halfPx = (ribbonPadding(t) * t.bandPx) / 2;
      const reach = worstReachPx(t, 5 + 1.9 * t.blurSigma + t.dilate);
      expect(halfPx).toBeGreaterThanOrEqual(reach + t.swayAmplitude * t.bandPx);
    });

    it('ribbonHitboxWidth spans the drawn, swaying strokes, inside the plane, never under 0.85', () => {
      const cases: Record<string, RibbonTunables> = {
        defaults: resolveTunables(),
        // steep strokes widen sideways: 166.7 px against a constant-width 165 px
        steep: resolveTunables({ ampScale: 2.5, freqScale: 4, waveCount: 8, parentWaveCount: 0 }),
        // no amplitude, wide sway: the sway alone pushes the outer stroke out (35 + 5 + 27 px)
        swaying: resolveTunables({
          ampScale: 0,
          waveCount: 8,
          parentWaveCount: 0,
          swayAmplitude: 0.3,
        }),
      };
      for (const [name, t] of Object.entries(cases)) {
        const halfPx = (ribbonHitboxWidth(t) * t.bandPx) / 2;
        const strokeEdge = worstReachPx(t, 5) + t.swayAmplitude * t.bandPx;
        expect({ name, covers: halfPx >= strokeEdge }).toEqual({ name, covers: true });
        expect(ribbonHitboxWidth(t)).toBeLessThan(ribbonPadding(t));
      }
      const t = cases.defaults;
      expect(
        ribbonHitboxWidth({
          ...t,
          ampScale: 0,
          waveCount: 1,
          parentWaveCount: 0,
          coreWidth: 0,
          swayAmplitude: 0,
        }),
      ).toBe(0.85);
    });

    it('applyTunables writes the values and the padding they imply', () => {
      const u = createNorosiUniforms(defaultParams);
      const t = resolveTunables({ coreWidth: 0.8, dashGap: 12 });
      applyTunables(u, t);
      expect(u.uCoreWidth.value).toBe(0.8);
      expect(u.uDashGap.value).toBe(12);
      expect(u.uSwayPadding.value).toBe(ribbonPadding(t));
    });
  });

  describe('ribbon parameters', () => {
    it('fills main + parent entries within the Fumi ranges', () => {
      const u = createNorosiUniforms(defaultParams);
      expect(u.uWave.value).toHaveLength(MAX_WAVES * 2);
      for (const wave of u.uWave.value) {
        expect(wave).toBeInstanceOf(THREE.Vector3);
        expect(wave.x).toBeGreaterThanOrEqual(WAVE_AMP_MIN);
        expect(wave.x).toBeLessThanOrEqual(WAVE_AMP_MAX);
        expect(wave.y).toBeGreaterThanOrEqual(WAVE_FREQ_MIN);
        expect(wave.y).toBeLessThanOrEqual(WAVE_FREQ_MIN + WAVE_FREQ_SPAN);
        expect(wave.z).toBeGreaterThanOrEqual(0);
        expect(wave.z).toBeLessThan(Math.PI * 2);
      }
    });

    it('is deterministic per seed and differs between seeds', () => {
      const amps = (seed: string) =>
        createNorosiUniforms({ ...defaultParams, seed }).uWave.value.map((w) => w.toArray());
      expect(amps('244499820122934587')).toEqual(amps('244499820122934587'));
      expect(amps('244499820122934587')).not.toEqual(amps('244499820122934588'));
    });

    it('setWaveParams rewrites the vectors in place (three re-uploads changed arrays)', () => {
      const u = createNorosiUniforms(defaultParams);
      const first = u.uWave.value[0];
      const before = first.toArray();
      setWaveParams(u, 'another-seed');
      expect(u.uWave.value[0]).toBe(first);
      expect(first.toArray()).not.toEqual(before);
    });

    it('hashString is stable, 32-bit and sensitive to every character', () => {
      expect(hashString('norosi')).toBe(hashString('norosi'));
      expect(hashString('norosi')).not.toBe(hashString('norosj'));
      expect(hashString('')).toBe(0x811c9dc5);
      expect(Number.isInteger(hashString('x')) && hashString('x') >= 0).toBe(true);
    });
  });

  describe('shader sources', () => {
    it('are GLSL strings with a main function and an explicit float precision', () => {
      expect(typeof singleVertexShader).toBe('string');
      expect(singleVertexShader).toMatch(/void main\(\)/);
      expect(singleFragmentShader).toMatch(/void main\(\)/);
      expect(singleFragmentShader).toMatch(/precision (lowp|mediump|highp) float/);
    });

    it('sizes the ribbon array from the JS bound and has no leftover noise uniforms', () => {
      expect(singleFragmentShader).toContain(`#define MAX_RIBBONS ${MAX_WAVES * 2}`);
      expect(singleFragmentShader).toContain('uniform vec3  uWave[MAX_RIBBONS]');
      expect(singleFragmentShader).not.toMatch(/uNoise|uEdgeSoftness|uAlphaCurve|uBrightness/);
      // three prepends its own version / precision prefix
      expect(singleFragmentShader).not.toContain('#version');
    });
  });

  describe('nextLod', () => {
    it('upgrades eagerly and downgrades only well below the thresholds', () => {
      // from high
      expect(nextLod(2, 170)).toBe(2);
      expect(nextLod(2, 150)).toBe(1);
      expect(nextLod(2, 50)).toBe(0);
      // from medium
      expect(nextLod(1, 199)).toBe(1);
      expect(nextLod(1, 200)).toBe(2);
      expect(nextLod(1, 70)).toBe(1);
      expect(nextLod(1, 60)).toBe(0);
      // from low
      expect(nextLod(0, 90)).toBe(0);
      expect(nextLod(0, 96)).toBe(1);
      expect(nextLod(0, 250)).toBe(2);
    });
  });

  describe('toLodValue', () => {
    it('converts lod names to shader values', () => {
      expect(toLodValue('low')).toBe(0.0);
      expect(toLodValue('medium')).toBe(1.0);
      expect(toLodValue('high')).toBe(2.0);
    });
  });
});
