import {
  clipSegment,
  flowDashArray,
  gradientExpression,
  mixHex,
  nearestLng,
  pulseGradient,
  sightFractions,
} from '../sightGeometry';

/** Rasterize a dasharray into 0.25-unit cells over one period (true = dash). */
const cells = (dashes: number[]) => {
  const out: boolean[] = [];
  dashes.forEach((len, i) => {
    for (let k = 0; k < Math.round(len * 4); k++) out.push(i % 2 === 0);
  });
  return out;
};

describe('sightFractions', () => {
  it('splits the line at your view edge and the smoke edge (Figma out-of-sight: 6.0 + gap 1.4 + 3.1)', () => {
    const { viewEnd, smokeStart } = sightFractions(10_500, 6_000, 3_100);
    expect(viewEnd).toBeCloseTo(6 / 10.5);
    expect(smokeStart).toBeCloseTo(1 - 3.1 / 10.5);
    expect(smokeStart - viewEnd).toBeCloseTo(1.4 / 10.5); // the unreached gap
  });

  it('clamps when one point lies inside the other circle', () => {
    expect(sightFractions(1_000, 6_000, 3_100)).toEqual({ viewEnd: 1, smokeStart: 0 });
  });
});

describe('clipSegment', () => {
  const rect = { left: 0, top: 0, right: 100, bottom: 100 };

  it('keeps a fully visible segment', () => {
    expect(clipSegment({ x: 10, y: 10 }, { x: 90, y: 50 }, rect)).toEqual({ t0: 0, t1: 1 });
  });

  it('cuts the off-screen end at the rect edge', () => {
    const c = clipSegment({ x: 50, y: 50 }, { x: 150, y: 50 }, rect)!;
    expect(c.t0).toBe(0);
    expect(c.t1).toBeCloseTo(0.5);
  });

  it('keeps a line that crosses the screen with both ends off it', () => {
    const c = clipSegment({ x: -50, y: 50 }, { x: 150, y: 50 }, rect)!;
    expect(c.t0).toBeCloseTo(0.25);
    expect(c.t1).toBeCloseTo(0.75);
  });

  it('returns null when nothing is on screen', () => {
    expect(clipSegment({ x: -50, y: -50 }, { x: -10, y: 150 }, rect)).toBeNull();
  });
});

describe('flowDashArray', () => {
  it('each frame is the base pattern shifted one step further toward the end', () => {
    const base = cells(flowDashArray(0, 1, 1, 8)); // [dash 1, gap 1] → 4 + 4 cells
    expect(base).toEqual([true, true, true, true, false, false, false, false]);
    for (let f = 1; f < 8; f++) {
      const shifted = base.map((_, i) => base[(i - f + base.length) % base.length]);
      expect(cells(flowDashArray(f, 1, 1, 8))).toEqual(shifted);
    }
    expect(flowDashArray(8, 1, 1, 8)).toEqual(flowDashArray(0, 1, 1, 8));
  });

  it('grow outlines every dash: one cell longer at each end, gaps shrunk to match, in every frame', () => {
    for (let f = 0; f < 8; f++) {
      const base = cells(flowDashArray(f, 1, 1, 8));
      const n = base.length;
      const dilated = base.map((_, i) => base[i] || base[(i + 1) % n] || base[(i - 1 + n) % n]);
      expect(cells(flowDashArray(f, 1, 1, 8, 0.25))).toEqual(dilated);
    }
  });
});

describe('gradients', () => {
  it('mixHex interpolates per channel', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#78716c', '#292524', 0)).toBe('#78716c');
  });

  it('gradientExpression keeps stops strictly ascending inside [0, 1]', () => {
    const expr = gradientExpression([
      [0.5, '#111111'],
      [-0.2, '#000000'],
      [0.5, '#222222'],
      [1.3, '#ffffff'],
    ]);
    expect(expr.slice(3)).toEqual([0, '#000000', 0.5, '#111111', 1, '#ffffff']);
  });

  it('pulseGradient puts the highlight at the pulse centre and keeps both ends', () => {
    const expr = pulseGradient(0.5, '#000000', '#ffffff', '#ff0000') as unknown[];
    const stops = expr.slice(3);
    expect(stops[0]).toBe(0);
    expect(stops[stops.length - 2]).toBe(1);
    const i = stops.indexOf('#ff0000');
    expect(stops[i - 1]).toBe(0.5);
  });
});

describe('nearestLng', () => {
  it('keeps nearby longitudes as they are', () => {
    expect(nearestLng(139.7, 139.76)).toBeCloseTo(139.76);
  });

  it('takes the short way across the antimeridian', () => {
    expect(nearestLng(179.9, -179.9)).toBeCloseTo(180.1);
    expect(nearestLng(-179.9, 179.9)).toBeCloseTo(-180.1);
  });
});
