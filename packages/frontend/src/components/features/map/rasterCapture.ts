/**
 * Raster-tile map capture (Canvas 2D, no WebGL).
 *
 * The former static-map path drew an off-screen MapLibre WebGL canvas and read it
 * back with `toDataURL()`. On iOS Safari an off-screen `visibility:hidden` WebGL
 * canvas with the default `preserveDrawingBuffer:false` returns a fully transparent
 * (but structurally valid) PNG, so the map rendered blank. This module reproduces
 * the map by fetching CARTO Positron raster tiles as `<img>` elements and
 * compositing them on a 2D canvas — the same technique the mint flow already uses
 * (`mint-animation/RasterMapCapture`), which is reliable on mobile Safari.
 *
 * Coordinate convention: classic 256-logical-pixel slippy tiles (`n = 2^z`). CARTO
 * `@2x` source images are 512 physical px per 256 logical tile; each is drawn into a
 * `256 * pixelRatio` px cell. Output canvas backing size = `width*pr × height*pr`.
 */

import type { CaptureOptions } from './context';

/** Logical (CSS) size of one slippy tile. CARTO `@2x` returns this at 2× physical px. */
export const TILE_LOGICAL = 256;
/** MapLibre-GL renders 512px tiles, so its zoom `z` equals classic-256 raster zoom `z + 1`
 *  for the same geographic extent. StaticMap applies this at the provider boundary. */
export const MAPLIBRE_TO_RASTER_ZOOM_OFFSET = 1;
/** CARTO raster basemaps expose zoom 0–20. */
export const MIN_RASTER_ZOOM = 0;
export const MAX_RASTER_ZOOM = 20;
/** Web Mercator latitude limit (projection undefined beyond this). */
export const MAX_LATITUDE = 85.051129;
/** Per-tile fetch budget. MUST stay below the provider's JOB_TIMEOUT_MS. */
export const TILE_TIMEOUT_MS = 6000;
/** Backing-canvas dimension guard (px) — reject absurd sizes early. */
const MAX_CANVAS_DIM = 8192;

/** Recoverable capture failure (transparent result, insufficient coverage, canvas/CORS/serialize). */
export class MapCaptureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MapCaptureError';
  }
}

/** A caller passed a capture option the raster path cannot honour (non-zero bearing/pitch). */
export class UnsupportedCaptureOptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedCaptureOptionError';
  }
}

/** Job-level (whole-capture) timeout, owned by the provider. Distinct from a bare AbortError. */
export class CaptureTimeoutError extends Error {
  constructor(message = 'Map capture timed out') {
    super(message);
    this.name = 'CaptureTimeoutError';
  }
}

/** True for an AbortError raised by our cancellation (so callers can treat it as a normal cancel). */
export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export interface RasterCaptureConfig {
  /** Output device-pixel ratio (0 < pr <= 2). Backing canvas = logical size × pr. */
  pixelRatio: number;
  /** Classic-256 slippy zoom used for tile addressing (already offset by the caller). */
  rasterZoom: number;
  /**
   * How many VISIBLE tiles may fail to load before the whole capture rejects. `0` = every
   * visible tile must load; `1` tolerates a transient single-tile CDN failure (the gap is
   * filled by `background`) while still rejecting a mostly-/fully-blank capture;
   * `Infinity` = never reject on coverage (lenient mint path). Grid-size independent —
   * matches "handle partial tile failure, but don't treat all-tiles-failed as success".
   */
  maxMissingVisibleTiles: number;
  /** Fill drawn before tiles. Fills any tolerated tile gaps with a neutral colour (and, for
   *  the lenient mint path, the whole canvas). When set, the transparency backstop is
   *  skipped (coverage is then the blank-capture guard). */
  background?: string;
  signal?: AbortSignal;
  /** Override the per-tile timeout (tests). */
  tileTimeoutMs?: number;
}

/**
 * Convert lat/lng to fractional slippy tile coordinates at the given zoom.
 * https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames
 */
export function latLngToTile(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const clampedLat = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));
  const n = Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/** Normalise longitude into [-180, 180). */
function wrapLongitude(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

export interface GridTile {
  /** Wrapped/clamped tile address actually fetched. */
  x: number;
  y: number;
  /** Destination top-left in LOGICAL px (multiply by pixelRatio to draw). */
  dxLogical: number;
  dyLogical: number;
  /** True if this tile's destination rect intersects the output rect (a visible pixel). */
  visible: boolean;
}

export interface TileGrid {
  canvasWidth: number;
  canvasHeight: number;
  widthLogical: number;
  heightLogical: number;
  pixelRatio: number;
  rasterZoom: number;
  tiles: GridTile[];
}

/**
 * Compute the tile grid (which tiles, where they draw, which are visible) for a
 * capture: `ceil(size/256)+1` tiles per axis (enough for any sub-tile offset), starting
 * at the tile under the output's top-left edge, centre offset so the requested lat/lng
 * lands at canvas centre, X wrapped and Y clamped per tile.
 */
export function computeTileGrid(
  options: CaptureOptions & { pixelRatio?: number },
  rasterZoom: number,
  pixelRatio: number,
): TileGrid {
  const [lng, lat] = options.center;
  const widthLogical = options.width;
  const heightLogical = options.height;
  const n = Math.pow(2, rasterZoom);

  const center = latLngToTile(lat, wrapLongitude(lng), rasterZoom);
  const tilesX = Math.ceil(widthLogical / TILE_LOGICAL) + 1;
  const tilesY = Math.ceil(heightLogical / TILE_LOGICAL) + 1;

  const centerTileX = Math.floor(center.x);
  const centerTileY = Math.floor(center.y);
  // Start at the tile under the output's edge, not `centre - floor(tiles/2)`: with an
  // even count (a 192px-tall card → 2 rows) that only covered the bottom edge when the
  // centre sat in the upper part of its tile, leaving a transparent strip otherwise.
  // Identical to the old start for odd counts (mint, ItemDetail).
  const startTileX = Math.floor(center.x - widthLogical / 2 / TILE_LOGICAL);
  const startTileY = Math.floor(center.y - heightLogical / 2 / TILE_LOGICAL);

  const centerPixelX = (center.x - centerTileX) * TILE_LOGICAL;
  const centerPixelY = (center.y - centerTileY) * TILE_LOGICAL;
  const offsetX = widthLogical / 2 - ((centerTileX - startTileX) * TILE_LOGICAL + centerPixelX);
  const offsetY = heightLogical / 2 - ((centerTileY - startTileY) * TILE_LOGICAL + centerPixelY);

  const tiles: GridTile[] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const rawX = startTileX + tx;
      const rawY = startTileY + ty;
      const x = ((rawX % n) + n) % n; // antimeridian wrap
      const y = Math.max(0, Math.min(n - 1, rawY)); // pole clamp
      const dxLogical = tx * TILE_LOGICAL + offsetX;
      const dyLogical = ty * TILE_LOGICAL + offsetY;
      // Visible if the destination rect intersects the output rect.
      const visible =
        dxLogical < widthLogical &&
        dxLogical + TILE_LOGICAL > 0 &&
        dyLogical < heightLogical &&
        dyLogical + TILE_LOGICAL > 0;
      tiles.push({ x, y, dxLogical, dyLogical, visible });
    }
  }

  return {
    canvasWidth: Math.round(widthLogical * pixelRatio),
    canvasHeight: Math.round(heightLogical * pixelRatio),
    widthLogical,
    heightLogical,
    pixelRatio,
    rasterZoom,
    tiles,
  };
}

/**
 * CARTO serves raster tiles only with an API key (since 2026-09-25; without one every
 * tile is an "API KEY REQUIRED" placeholder). The key is public by design: it is
 * restricted to our hosts in the CARTO Basemaps dashboard.
 */
const CARTO_BASEMAPS_KEY = process.env.NEXT_PUBLIC_CARTO_BASEMAPS_KEY;

function tileUrl(x: number, y: number, z: number): string {
  const key = CARTO_BASEMAPS_KEY ? `?key=${encodeURIComponent(CARTO_BASEMAPS_KEY)}` : '';
  return `https://basemaps.cartocdn.com/rastertiles/light_all/${z}/${x}/${y}@2x.png${key}`;
}

/**
 * Fetch one tile as an `<img>`, with a timeout and abort support. `HTMLImageElement`
 * has no `AbortSignal`, so cancellation is best-effort: detach handlers and clear
 * `src` to hint the browser to stop.
 */
function fetchTile(
  url: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      signal?.removeEventListener('abort', onAbort);
    };
    const cancelImage = () => {
      // Best-effort cancel: detach and blank the src.
      img.src = '';
    };
    const onAbort = () => {
      cleanup();
      cancelImage();
      reject(new DOMException('Tile fetch aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      cleanup();
      cancelImage();
      reject(new MapCaptureError(`Tile fetch timed out: ${url}`));
    }, timeoutMs);

    img.onload = () => {
      cleanup();
      resolve(img);
    };
    img.onerror = () => {
      cleanup();
      cancelImage();
      reject(new MapCaptureError(`Tile fetch failed: ${url}`));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort);
    img.src = url;
  });
}

/**
 * Sample the canvas alpha channel on a coarse grid; return true if effectively every
 * sampled pixel is transparent. Uses alpha (not colour), so a solid land/sea fill
 * (alpha 255) is NOT flagged — this only catches the "blank buffer" failure mode.
 * Throws if the canvas is CORS-tainted (`getImageData` -> SecurityError).
 */
export function isEffectivelyTransparent(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  if (width <= 0 || height <= 0) return true;
  // One readback, then sample alpha across the buffer (cheaper than many 1×1 reads).
  const { data } = ctx.getImageData(0, 0, width, height);
  const pixelCount = width * height;
  const stride = Math.max(1, Math.floor(pixelCount / 144)); // ~144 samples
  for (let p = 0; p < pixelCount; p += stride) {
    if (data[p * 4 + 3] !== 0) return false;
  }
  return true;
}

function abortError(): DOMException {
  return new DOMException('Capture aborted', 'AbortError');
}

/**
 * Capture a map centered at `options.center` as a PNG data URL by compositing raster
 * tiles on a 2D canvas. Rejects (never returns a blank success) on insufficient
 * coverage (strict), a transparent result, canvas/CORS/serialization failure, invalid
 * input, or unsupported options.
 */
export async function captureRasterMap(
  options: CaptureOptions & { pixelRatio?: number },
  cfg: RasterCaptureConfig,
): Promise<string> {
  const { pixelRatio, rasterZoom, maxMissingVisibleTiles, background, signal } = cfg;
  const [lng, lat] = options.center;

  // ── Validate (reject, don't guess) ───────────────────────────────────────────
  if (options.bearing || options.pitch) {
    throw new UnsupportedCaptureOptionError(
      'Raster capture is top-down north-up; non-zero bearing/pitch is unsupported',
    );
  }
  for (const [name, v] of [
    ['longitude', lng],
    ['latitude', lat],
    ['width', options.width],
    ['height', options.height],
    ['pixelRatio', pixelRatio],
    ['rasterZoom', rasterZoom],
  ] as const) {
    if (!Number.isFinite(v)) {
      throw new MapCaptureError(`Non-finite ${name}: ${v}`);
    }
  }
  if (!(pixelRatio > 0 && pixelRatio <= 2)) {
    throw new MapCaptureError(`pixelRatio must be in (0, 2], got ${pixelRatio}`);
  }
  if (options.width <= 0 || options.height <= 0) {
    throw new MapCaptureError(
      `width/height must be positive, got ${options.width}x${options.height}`,
    );
  }
  if (
    !Number.isInteger(rasterZoom) ||
    rasterZoom < MIN_RASTER_ZOOM ||
    rasterZoom > MAX_RASTER_ZOOM
  ) {
    throw new MapCaptureError(`rasterZoom must be an integer in [0, 20], got ${rasterZoom}`);
  }
  if (signal?.aborted) throw abortError();

  const grid = computeTileGrid(options, rasterZoom, pixelRatio);
  if (
    grid.canvasWidth <= 0 ||
    grid.canvasHeight <= 0 ||
    grid.canvasWidth > MAX_CANVAS_DIM ||
    grid.canvasHeight > MAX_CANVAS_DIM
  ) {
    throw new MapCaptureError(`Invalid canvas size ${grid.canvasWidth}x${grid.canvasHeight}`);
  }

  // ── Fetch tiles in parallel (each bounded + abortable) ───────────────────────
  const timeoutMs = cfg.tileTimeoutMs ?? TILE_TIMEOUT_MS;
  const results = await Promise.allSettled(
    grid.tiles.map((t) => fetchTile(tileUrl(t.x, t.y, rasterZoom), signal, timeoutMs)),
  );
  if (signal?.aborted) throw abortError();

  // ── Coverage: at most `maxMissingVisibleTiles` visible tiles may fail ────────
  // Tolerates a transient one-tile CDN failure (the gap is filled by `background`) while
  // still rejecting a mostly-/fully-blank capture. `Infinity` never rejects (mint).
  if (Number.isFinite(maxMissingVisibleTiles)) {
    const visibleTotal = grid.tiles.filter((t) => t.visible).length;
    const visibleLoaded = grid.tiles.filter(
      (t, i) => t.visible && results[i].status === 'fulfilled',
    ).length;
    const missing = visibleTotal - visibleLoaded;
    if (visibleTotal > 0 && missing > maxMissingVisibleTiles) {
      throw new MapCaptureError(
        `Insufficient tile coverage: ${missing} of ${visibleTotal} visible tiles missing (max ${maxMissingVisibleTiles})`,
      );
    }
  }

  // ── Composite ────────────────────────────────────────────────────────────────
  const canvas = document.createElement('canvas');
  canvas.width = grid.canvasWidth;
  canvas.height = grid.canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new MapCaptureError('Canvas 2D context unavailable');

  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, grid.canvasWidth, grid.canvasHeight);
  }

  const cell = TILE_LOGICAL * pixelRatio;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      const t = grid.tiles[i];
      ctx.drawImage(r.value, t.dxLogical * pixelRatio, t.dyLogical * pixelRatio, cell, cell);
    }
  });

  // ── Transparency backstop (only meaningful without an opaque background) ──────
  if (!background) {
    let transparent: boolean;
    try {
      transparent = isEffectivelyTransparent(ctx, grid.canvasWidth, grid.canvasHeight);
    } catch {
      throw new MapCaptureError('Canvas read failed (CORS-tainted?)');
    }
    if (transparent) {
      throw new MapCaptureError('Capture produced a fully transparent image');
    }
  }

  // ── Serialize ────────────────────────────────────────────────────────────────
  let dataUrl: string;
  try {
    dataUrl = canvas.toDataURL('image/png');
  } catch {
    throw new MapCaptureError('Canvas serialization failed (CORS-tainted?)');
  }
  if (!dataUrl || dataUrl === 'data:,') {
    throw new MapCaptureError('Canvas produced an empty data URL');
  }
  return dataUrl;
}
