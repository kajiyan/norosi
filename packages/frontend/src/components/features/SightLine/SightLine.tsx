'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Layer, Source, useMap } from 'react-map-gl/maplibre';
import type { ExpressionSpecification } from 'maplibre-gl';
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';
import { useResizeObserver } from '@/hooks/useResizeObserver';
import { formatDistanceFromMeters } from '@/lib/formatDistance';
import { LAYOUT } from '@/constants/layout';
import { getTokenColor } from '@/utils/mapDataTransform';
import type { ProcessedToken } from '@/types/mapTypes';
import {
  type SIGHT_MESSAGES,
  clipSegment,
  flowDashArray,
  gradientExpression,
  insideRect,
  lerpLngLat,
  mixHex,
  nearestLng,
  pointAt,
  pulseGradient,
  sightFractions,
  type LngLat,
  type Point,
  type Rect,
} from './sightGeometry';
import { isSignalId } from '@/utils/signalId';

/** The line runs from your weather color to the smoke's color; the pulse is a white glint. */
const HIGHLIGHT = '#ffffff';
const LINE_WIDTH = 4;
/** A thin dark outline under the line keeps the pastel weather colors legible on the day map. */
const CASING_COLOR = '#44403c';
const CASING_PAD = 1;
const CASING_WIDTH = LINE_WIDTH + 2 * CASING_PAD;
const CASING_LAYOUT = { 'line-cap': 'round' } as const;
const CASING_PAINT = { 'line-width': CASING_WIDTH, 'line-color': CASING_COLOR } as const;
/** In sight: one light pulse travels token → you per period. */
const PULSE_MS = 1600;
/** Out of sight: the unreached gap's dashes march token → you, one period per cycle. */
const DASH_MS = 640;
const DASH_FRAMES = 8;

/** Frame-throttled (~30fps) 0..1 loop phase; constant 0 while inactive. */
function useLoopPhase(periodMs: number, active: boolean): number {
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = 0;
    const start = performance.now();
    const tick = (now: number) => {
      if (now - last >= 33) {
        last = now;
        setPhase(((now - start) % periodMs) / periodMs);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [periodMs, active]);
  return active ? phase : 0;
}

const lineFeature = (a: LngLat, b: LngLat) => ({
  type: 'Feature' as const,
  properties: {},
  geometry: { type: 'LineString' as const, coordinates: [a, b] },
});

interface SightLineProps {
  /** Your position (null → nothing drawn). */
  from: { latitude: number; longitude: number } | null;
  /** The selected token (null → nothing drawn). */
  to: ProcessedToken | null;
  /** Distance you ↔ token in meters (useSelectedNFTInRange). */
  distance: number | null;
  observerRange: number;
  smokeReach: number | null;
  /** isObservable — the same rule that labels the Bar's center button "Relay". */
  inSight: boolean;
  /** Your color: the current weather's, as on your visibility circle. */
  observerColor: string;
}

/**
 * Line of sight between you and the selected smoke (Figma: map/visibility/*). Rendered
 * inside <Map>: native MapLibre line layers plus a screen-space HUD (total distance,
 * off-screen edge markers, and your speech bubble).
 */
export function SightLine({
  from,
  to,
  distance,
  observerRange,
  smokeReach,
  inSight,
  observerColor,
}: SightLineProps) {
  const tSight = useTranslations('Map.sight');
  if (!from || !to || distance === null || smokeReach === null || distance < 1) return null;

  const u: LngLat = [from.longitude, from.latitude];
  const t: LngLat = [nearestLng(from.longitude, to.numericLongitude), to.numericLatitude];
  const { viewEnd, smokeStart } = sightFractions(distance, observerRange, smokeReach);
  const code: keyof typeof SIGHT_MESSAGES = inSight ? 'inSight' : 'outOfSight';
  const message = tSight(code);
  const tokenLabel = isSignalId(to.id)
    ? tSight('edge.signal')
    : `#${Math.max(0, Math.min(999, Math.floor(to.numericTreeIndex)))}`;

  return (
    <>
      <SightLineLayers
        u={u}
        t={t}
        inSight={inSight}
        viewEnd={viewEnd}
        smokeStart={smokeStart}
        youColor={observerColor}
        smokeColor={getTokenColor(to.numericColorIndex)}
      />
      <SightHud
        u={u}
        t={t}
        tokenLabel={tokenLabel}
        youLabel={tSight('edge.you')}
        distance={distance}
        message={message}
      />
    </>
  );
}

function SightLineLayers({
  u,
  t,
  inSight,
  viewEnd,
  smokeStart,
  youColor,
  smokeColor,
}: {
  u: LngLat;
  t: LngLat;
  inSight: boolean;
  viewEnd: number;
  smokeStart: number;
  /** Color at your end (#rrggbb). */
  youColor: string;
  /** Color at the smoke's end (#rrggbb). */
  smokeColor: string;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const phase = useLoopPhase(inSight ? PULSE_MS : DASH_MS, !reducedMotion);
  const [u0, u1, t0, t1] = [u[0], u[1], t[0], t[1]];

  // GeoJSON must keep its identity across animation frames — a new object would make
  // react-map-gl re-upload the source 30×/s.
  const full = useMemo(() => lineFeature([u0, u1], [t0, t1]), [u0, u1, t0, t1]);
  const near = useMemo(
    () => lineFeature([u0, u1], lerpLngLat([u0, u1], [t0, t1], viewEnd)),
    [u0, u1, t0, t1, viewEnd],
  );
  // Gap and far run token-side → you-side so the dashes advance toward you.
  const gap = useMemo(
    () =>
      lineFeature(
        lerpLngLat([u0, u1], [t0, t1], smokeStart),
        lerpLngLat([u0, u1], [t0, t1], viewEnd),
      ),
    [u0, u1, t0, t1, smokeStart, viewEnd],
  );
  const far = useMemo(
    () => lineFeature(lerpLngLat([u0, u1], [t0, t1], smokeStart), [t0, t1]),
    [u0, u1, t0, t1, smokeStart],
  );

  if (inSight) {
    const gradient = reducedMotion
      ? gradientExpression([
          [0, youColor],
          [1, smokeColor],
        ])
      : pulseGradient(1 - phase, youColor, smokeColor, HIGHLIGHT);
    return (
      <Source id="sight-line" type="geojson" lineMetrics data={full}>
        <Layer id="sight-line-casing" type="line" layout={CASING_LAYOUT} paint={CASING_PAINT} />
        <Layer
          id="sight-line"
          type="line"
          layout={{ 'line-cap': 'round' }}
          paint={{
            'line-width': LINE_WIDTH,
            'line-gradient': gradient as ExpressionSpecification,
          }}
        />
      </Source>
    );
  }

  const dashFrame = reducedMotion ? 0 : Math.floor(phase * DASH_FRAMES);
  const gapDash = flowDashArray(dashFrame, 1, 1, DASH_FRAMES);
  // The casing's dashes outline the colored ones (CASING_PAD longer at both ends), in units of
  // the casing's own width.
  const gapCasingDash = flowDashArray(dashFrame, 1, 1, DASH_FRAMES, CASING_PAD / LINE_WIDTH).map(
    (v) => (v * LINE_WIDTH) / CASING_WIDTH,
  );
  return (
    <>
      {/* Casings first, so every colored segment (round caps included) draws over them. */}
      <Source id="sight-near-casing" type="geojson" data={near}>
        <Layer id="sight-near-casing" type="line" layout={CASING_LAYOUT} paint={CASING_PAINT} />
      </Source>
      <Source id="sight-gap-casing" type="geojson" data={gap}>
        <Layer
          id="sight-gap-casing"
          type="line"
          paint={{ ...CASING_PAINT, 'line-dasharray': gapCasingDash }}
        />
      </Source>
      <Source id="sight-far-casing" type="geojson" data={far}>
        <Layer id="sight-far-casing" type="line" layout={CASING_LAYOUT} paint={CASING_PAINT} />
      </Source>
      <Source id="sight-near" type="geojson" lineMetrics data={near}>
        <Layer
          id="sight-near"
          type="line"
          layout={{ 'line-cap': 'round' }}
          paint={{
            'line-width': LINE_WIDTH,
            'line-gradient': gradientExpression([
              [0, youColor],
              [1, mixHex(youColor, smokeColor, viewEnd)],
            ]) as ExpressionSpecification,
          }}
        />
      </Source>
      <Source id="sight-gap" type="geojson" data={gap}>
        <Layer
          id="sight-gap"
          type="line"
          paint={{
            'line-width': LINE_WIDTH,
            'line-color': mixHex(youColor, smokeColor, (viewEnd + smokeStart) / 2),
            'line-dasharray': gapDash,
          }}
        />
      </Source>
      <Source id="sight-far" type="geojson" lineMetrics data={far}>
        <Layer
          id="sight-far"
          type="line"
          layout={{ 'line-cap': 'round' }}
          paint={{
            'line-width': LINE_WIDTH,
            'line-gradient': gradientExpression([
              [0, mixHex(youColor, smokeColor, smokeStart)],
              [1, smokeColor],
            ]) as ExpressionSpecification,
          }}
        />
      </Source>
    </>
  );
}

/** Keep HUD items clear of the map chrome (container px). */
const INSET = { top: 80, right: 16, left: 44, gap: 8 };
/** Conservative half-sizes, for clamping HUD pills fully inside the safe rect. */
const EDGE_HALF = { w: 34, h: 12 };
const DISTANCE_HALF = { w: 40, h: 11 }; // fits labels up to 12345.6km

/** The selection panel (NFTDetailPanel) — mounted in MapComponent's root only while open. */
const findPanel = (container: HTMLElement) =>
  container.closest('[data-map-root]')?.querySelector<HTMLElement>(':scope > [role="dialog"]') ??
  null;

/**
 * The area HUD items may use: below the top controls, right of the date strip, and above
 * the floating Bar — or above the selection panel when it is open. The Bar's top is read
 * from its live geometry, so the bottom safe-area inset is included.
 */
function safeRect(container: HTMLElement): Rect {
  const box = container.getBoundingClientRect();
  const pill = document.querySelector('nav[data-main-bar] > [role="group"]');
  // The center button overhangs the pill; fall back to the layout constant.
  let bottom = pill
    ? pill.getBoundingClientRect().top - LAYOUT.BAR_OVERHANG - box.top - INSET.gap
    : container.clientHeight - (LAYOUT.BAR_HEIGHT + INSET.gap);
  const panel = findPanel(container);
  if (panel) bottom = Math.min(bottom, panel.getBoundingClientRect().top - box.top - INSET.gap);
  return { left: INSET.left, top: INSET.top, right: container.clientWidth - INSET.right, bottom };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** No sideways fit: the bubble sits straight over your marker */
const UNBOUNDED: Rect = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };

/**
 * "Let's send up a smoke signal!" over your marker while nothing is selected (posting now
 * raises a new smoke, vs the selected smoke's relay / can't-see bubble). Rendered inside
 * your marker, at its centre: MapLibre moves it with the map, so there is no per-frame
 * React work in the map's resting state. While the map moves it sits straight over you;
 * once it stops, it fits sideways into the safe area, or hides if you're outside it.
 * Not a live region: standing advice, not news.
 */
export function LightUpBubble({ at }: { at: { latitude: number; longitude: number } }) {
  const tSight = useTranslations('Map.sight');
  const { current: mapRef } = useMap();
  // At rest: the safe area relative to your marker's centre, or 'hidden' while you're
  // outside it. Moving: null (no fit).
  const [fit, setFit] = useState<Rect | 'hidden' | null>(null);
  const { latitude, longitude } = at;

  useEffect(() => {
    const map = mapRef?.getMap();
    if (!map) return;
    const moving = () => setFit(null);
    const settle = () => {
      const safe = safeRect(map.getContainer());
      const p: Point = map.project([longitude, latitude]);
      setFit(
        insideRect(p, safe)
          ? {
              left: safe.left - p.x,
              right: safe.right - p.x,
              top: safe.top - p.y,
              bottom: safe.bottom - p.y,
            }
          : 'hidden',
      );
    };
    if (map.isMoving()) moving();
    else settle();
    map.on('movestart', moving);
    map.on('moveend', settle);
    map.on('resize', settle);
    return () => {
      map.off('movestart', moving);
      map.off('moveend', settle);
      map.off('resize', settle);
    };
  }, [mapRef, latitude, longitude]);

  if (fit === 'hidden') return null;
  return (
    <SpeechBubble
      anchor={{ x: 0, y: 0 }}
      rect={fit ?? UNBOUNDED}
      text={tSight('lightUp')}
      live={false}
    />
  );
}

function SightHud({
  u,
  t,
  tokenLabel,
  youLabel,
  distance,
  message,
}: {
  u: LngLat;
  t: LngLat;
  tokenLabel: string;
  youLabel: string;
  distance: number;
  message: string;
}) {
  const { current: mapRef } = useMap();
  const [, setTick] = useState(0);

  // Re-project on every camera frame, and re-measure when the selection panel opens,
  // closes or resizes (it mounts a commit after the selection, with the map at rest).
  useEffect(() => {
    const map = mapRef?.getMap();
    if (!map) return;
    const bump = () => setTick((n) => n + 1);
    map.on('move', bump);
    map.on('resize', bump);
    const container = map.getContainer();
    const root = container.closest('[data-map-root]');
    const panelSize = new ResizeObserver(bump);
    const watchPanel = () => {
      panelSize.disconnect();
      const panel = findPanel(container);
      if (panel)
        panelSize.observe(panel); // fires once on observe → bump
      else bump();
    };
    const panelMount = new MutationObserver(watchPanel);
    if (root) panelMount.observe(root, { childList: true });
    watchPanel();
    return () => {
      map.off('move', bump);
      map.off('resize', bump);
      panelSize.disconnect();
      panelMount.disconnect();
    };
  }, [mapRef]);

  if (!mapRef) return null;
  const map = mapRef.getMap();
  const container = map.getContainer();
  const rect = safeRect(container);
  const pu: Point = map.project(u);
  const pt: Point = map.project(t);
  // Shown only while you, the token, or the line between you is on screen.
  const clip = clipSegment(pu, pt, rect);
  if (!clip) return null;

  const keepIn = (p: Point, half: { w: number; h: number }): Point => ({
    x: clamp(p.x, rect.left + half.w, rect.right - half.w),
    y: clamp(p.y, rect.top + half.h, rect.bottom - half.h),
  });
  const edge = (p: Point) => keepIn(p, EDGE_HALF);
  const youEdge = insideRect(pu, rect) ? null : edge(pointAt(pu, pt, clip.t0));
  const tokenEdge = insideRect(pt, rect) ? null : edge(pointAt(pu, pt, clip.t1));
  const mid = keepIn(pointAt(pu, pt, (clip.t0 + clip.t1) / 2), DISTANCE_HALF);

  // The bubble floats over your marker, or over your edge marker when you're off screen.
  const anchor = youEdge ?? pu;

  return (
    <div className="pointer-events-none absolute inset-0 z-[1100]">
      <span
        aria-hidden="true"
        className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-stone-800 bg-white px-2 py-px text-[11px] font-medium text-stone-800 tabular-nums"
        style={{ left: mid.x, top: mid.y }}
      >
        {formatDistanceFromMeters(distance)}
      </span>
      {tokenEdge && <EdgeMarker at={tokenEdge} toward={pt} label={tokenLabel} />}
      {youEdge && <EdgeMarker at={youEdge} toward={pu} label={youLabel} />}
      <SpeechBubble anchor={anchor} rect={rect} text={message} />
    </div>
  );
}

/** Off-screen pointer (HUD style): a pill at the screen edge with an arrow toward it. */
function EdgeMarker({ at, toward, label }: { at: Point; toward: Point; label: string }) {
  const deg = (Math.atan2(toward.y - at.y, toward.x - at.x) * 180) / Math.PI;
  return (
    <span
      aria-hidden="true"
      className="absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-full border border-stone-800 bg-white py-px pl-1.5 pr-2 text-[11px] font-semibold text-stone-800 shadow"
      style={{ left: at.x, top: at.y }}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" style={{ transform: `rotate(${deg}deg)` }}>
        <path d="M2 6h7M6 2.5 9.5 6 6 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
      {label}
    </span>
  );
}

/**
 * Figma "Speech bubble": white, stone-800 1px outline, 12px Inter medium. It floats over
 * `anchor` (your marker) with its tail tip 14px above the anchor's centre, dropping below
 * only when there's no room above; the body slides sideways to stay inside `rect` (clear of
 * the date strip and the screen edges) while the tail keeps pointing at you. `live` makes it
 * a polite live region (a status that changes, as in/out of sight).
 */
function SpeechBubble({
  anchor,
  rect,
  text,
  live = true,
}: {
  anchor: Point;
  rect: Rect;
  text: string;
  live?: boolean;
}) {
  const below = anchor.y - 14 - 48 < rect.top;
  const tip: Point = { x: anchor.x, y: anchor.y + (below ? 14 : -14) };
  const ref = useRef<HTMLDivElement>(null);
  // useResizeObserver reports the content box; add px-3 padding + 1px borders.
  const { width: contentWidth } = useResizeObserver(ref);
  const width = contentWidth > 0 ? contentWidth + 26 : 0;
  const left = clamp(tip.x - 24, rect.left, Math.max(rect.left, rect.right - width));
  // The tail's tip is 6px into its 12px box, and the box sits inside the 1px border.
  const tailLeft = clamp(tip.x - left - 7, 10, Math.max(10, width - 24));

  return (
    <div
      ref={ref}
      role={live ? 'status' : undefined}
      aria-live={live ? 'polite' : undefined}
      className="absolute w-max max-w-[220px] rounded-[12px] border border-stone-800 bg-white px-3 py-[5px] text-xs leading-4 font-medium tracking-[0.005em] text-stone-800"
      style={{
        left,
        top: below ? tip.y + 7 : tip.y - 7,
        transform: below ? undefined : 'translateY(-100%)',
        visibility: width > 0 ? 'visible' : 'hidden', // first frame: measure before showing
      }}
    >
      {text}
      <svg
        width="12"
        height="8"
        viewBox="0 0 12 8"
        aria-hidden="true"
        className="absolute"
        style={{
          left: tailLeft,
          [below ? 'top' : 'bottom']: -7,
          transform: below ? undefined : 'scaleY(-1)',
        }}
      >
        <path d="M0 8.5 6 .5l4 8Z" fill="#fff" />
        <path d="M0 8 6 .5 10 8" fill="none" stroke="#292524" />
      </svg>
    </div>
  );
}
