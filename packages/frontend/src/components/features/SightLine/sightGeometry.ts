/**
 * Pure helpers for the map's line of sight (Figma: map/visibility/in-sight · out-of-sight).
 *
 * The observation rule is `distance ≤ observerRange + smokeReach` (isObservable): the two
 * circles touch. Drawn as one line from you (U) to the token (T), clipped by both circles:
 *   out of sight:  U ━━ view ━━┤ ┄┄ gap ┄┄ ├━━ smoke ━━ T
 *   in sight:      U ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ T
 */
export type LngLat = [number, number];
export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Fractions along U→T where your view ends and where the smoke's reach begins. */
export function sightFractions(
  distance: number,
  observerRange: number,
  smokeReach: number,
): { viewEnd: number; smokeStart: number } {
  const d = Math.max(distance, 1e-9);
  return {
    viewEnd: Math.min(1, observerRange / d),
    smokeStart: Math.max(0, 1 - smokeReach / d),
  };
}

/**
 * `lng` moved to the world copy nearest `ref` (±180° wrap), so a line between points on either
 * side of the antimeridian takes the short way instead of crossing the whole world.
 */
export const nearestLng = (ref: number, lng: number): number =>
  ref + ((((lng - ref) % 360) + 540) % 360) - 180;

export const lerpLngLat = (a: LngLat, b: LngLat, f: number): LngLat => [
  a[0] + (b[0] - a[0]) * f,
  a[1] + (b[1] - a[1]) * f,
];

/** Linear mix of two #rrggbb colors. */
export function mixHex(a: string, b: string, f: number): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  const out = [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * f));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * MapLibre `line-gradient` expression over `line-progress`. Stops are clamped to [0, 1] and
 * thinned to strictly ascending positions (an interpolate expression rejects duplicates).
 */
export function gradientExpression(stops: Array<[number, string]>): unknown[] {
  const sorted = stops
    .map(([p, c]) => [Math.min(1, Math.max(0, p)), c] as [number, string])
    .sort((a, b) => a[0] - b[0]);
  const flat: unknown[] = [];
  let last = -1;
  for (const [p, c] of sorted) {
    if (p <= last) continue;
    flat.push(p, c);
    last = p;
  }
  return ['interpolate', ['linear'], ['line-progress'], ...flat];
}

/**
 * Gradient `from`→`to` along the line with a soft highlight band centred at `center`
 * (0..1 progress). Moving `center` from 1 to 0 makes the light travel from the token to you.
 */
export function pulseGradient(
  center: number,
  from: string,
  to: string,
  highlight: string,
  halfWidth = 0.12,
): unknown[] {
  const base = (p: number) => mixHex(from, to, p);
  const stops: Array<[number, string]> = [
    [0, base(0)],
    [1, base(1)],
  ];
  for (const [p, c] of [
    [center - halfWidth, base(center - halfWidth)],
    [center, highlight],
    [center + halfWidth, base(center + halfWidth)],
  ] as Array<[number, string]>) {
    if (p > 0 && p < 1) stops.push([p, c]);
  }
  return gradientExpression(stops);
}

/**
 * `line-dasharray` for a [dash, gap] pattern shifted `frame` of `frames` steps toward the
 * line's END. MapLibre can't offset a dash pattern, so the shift is encoded as a leading
 * partial dash/gap (the "animate a line" technique); every frame sums to one period.
 */
export function flowDashArray(
  frame: number,
  dash = 2,
  gap = 2,
  frames = 8,
  /** Outline mode: every dash grows by this at both ends and the gaps shrink to match. */
  grow = 0,
): number[] {
  const period = dash + gap;
  const shift = ((((frame % frames) + frames) % frames) * period) / frames;
  return dashArrayFrom(shift - grow, dash + 2 * grow, gap - 2 * grow);
}

/** The (dash, gap) pattern whose first dash starts `offset` into the period (wrapping). */
function dashArrayFrom(offset: number, dash: number, gap: number): number[] {
  const period = dash + gap;
  const o = ((offset % period) + period) % period;
  if (o === 0) return [dash, gap];
  // Start inside the gap: [0-dash, rest of gap, dash, gap before the shift point]
  if (o <= gap) return [0, o, dash, gap - o];
  // Start inside the dash: [tail of dash, gap, head of dash] — an odd-length array, which
  // MapLibre joins end to start (getDashRanges), so tail and head form one dash.
  return [o - gap, gap, period - o];
}

/**
 * Liang–Barsky: the part of segment a→b inside `rect`, as parameters t0 ≤ t1 in [0, 1]
 * (point = a + (b − a)·t), or null when the segment misses the rect entirely.
 */
export function clipSegment(a: Point, b: Point, rect: Rect): { t0: number; t1: number } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const edges: Array<[number, number]> = [
    [-dx, a.x - rect.left],
    [dx, rect.right - a.x],
    [-dy, a.y - rect.top],
    [dy, rect.bottom - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null; // parallel and outside
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return { t0, t1 };
}

export const pointAt = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export const insideRect = (p: Point, r: Rect) =>
  p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;

/**
 * What you say about the selected smoke (speech bubble over your marker), short and in the
 * spirit of MOTHER / MOTHER 2. In sight ⇒ a post now would relay it. English reference copy:
 * SightLine renders the translation `Map.sight.<key>`.
 */
export const SIGHT_MESSAGES = {
  inSight: "I see it! Let's relay!",
  outOfSight: "Hmm... can't see it.",
} as const;
