/**
 * Tests for the raster-tile capture util: pure tile math + capture behaviour with
 * mocked Image/canvas. Covers the plan's required cases (tile counts, DPR invariance,
 * wrap/clamp/zoom-0, coverage, transparency, validation, timeout, lenient contract).
 */
import {
  latLngToTile,
  computeTileGrid,
  captureRasterMap,
  isEffectivelyTransparent,
  MapCaptureError,
  UnsupportedCaptureOptionError,
  MAPLIBRE_TO_RASTER_ZOOM_OFFSET,
  TILE_LOGICAL,
} from '../rasterCapture';
import type { CaptureOptions } from '../context';

// ── Image mock ────────────────────────────────────────────────────────────────
// `src` setter schedules onload/onerror based on a per-test URL behaviour map.
type TileBehaviour = 'ok' | 'fail' | 'never';
let tileBehaviour: (url: string) => TileBehaviour = () => 'ok';
const requestedUrls: string[] = [];

class MockImage {
  crossOrigin = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private _src = '';
  set src(value: string) {
    this._src = value;
    if (value === '') return; // best-effort cancel
    requestedUrls.push(value);
    const behaviour = tileBehaviour(value);
    if (behaviour === 'never') return;
    queueMicrotask(() => {
      if (behaviour === 'ok') this.onload?.();
      else this.onerror?.();
    });
  }
  get src() {
    return this._src;
  }
}

// ── Canvas mock ───────────────────────────────────────────────────────────────
let fakeAlpha = 255; // getImageData alpha (255 = opaque)
let toDataUrlResult: string | (() => string) = 'data:image/png;base64,MAP';
const drawImage = jest.fn();

const mockCtx = {
  fillStyle: '',
  fillRect: jest.fn(),
  drawImage,
  // Return a correctly-sized buffer with every pixel's alpha = fakeAlpha.
  getImageData: jest.fn((_x: number, _y: number, w: number, h: number) => {
    const data = new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = fakeAlpha;
    return { data };
  }),
};

beforeAll(() => {
  (global as unknown as { Image: typeof MockImage }).Image = MockImage;
  HTMLCanvasElement.prototype.getContext = jest.fn(() => mockCtx) as never;
  HTMLCanvasElement.prototype.toDataURL = jest.fn(() =>
    typeof toDataUrlResult === 'function' ? toDataUrlResult() : toDataUrlResult,
  ) as never;
});

beforeEach(() => {
  tileBehaviour = () => 'ok';
  requestedUrls.length = 0;
  fakeAlpha = 255;
  toDataUrlResult = 'data:image/png;base64,MAP';
  drawImage.mockClear();
  mockCtx.fillRect.mockClear();
});

const baseOptions = (over: Partial<CaptureOptions> = {}): CaptureOptions => ({
  center: [139.7, 35.68],
  zoom: 16,
  width: 342,
  height: 192,
  ...over,
});

// ── Pure tile math ──────────────────────────────────────────────────────────────
describe('latLngToTile', () => {
  it('maps (0,0) at zoom 0 to the tile centre', () => {
    const { x, y } = latLngToTile(0, 0, 0);
    expect(x).toBeCloseTo(0.5, 6);
    expect(y).toBeCloseTo(0.5, 6);
  });

  it('increases X eastward and clamps beyond Mercator latitude', () => {
    expect(latLngToTile(0, 90, 1).x).toBeGreaterThan(latLngToTile(0, 0, 1).x);
    // Beyond ±85.051° the latitude is clamped, so y stays finite.
    expect(Number.isFinite(latLngToTile(89, 0, 3).y)).toBe(true);
  });
});

describe('computeTileGrid', () => {
  it('yields the expected tile counts (Collection 6, ItemDetail 9, Mint 9)', () => {
    expect(computeTileGrid(baseOptions({ width: 342, height: 192 }), 16, 1).tiles).toHaveLength(6);
    expect(computeTileGrid(baseOptions({ width: 480, height: 265 }), 16, 1).tiles).toHaveLength(9);
    expect(computeTileGrid(baseOptions({ width: 512, height: 512 }), 16, 2).tiles).toHaveLength(9);
  });

  it('scales the backing canvas by pixelRatio but keeps the same geographic extent', () => {
    const g1 = computeTileGrid(baseOptions(), 16, 1);
    const g2 = computeTileGrid(baseOptions(), 16, 2);
    expect(g1.canvasWidth).toBe(342);
    expect(g2.canvasWidth).toBe(Math.round(342 * 2));
    // Same tile set + logical draw coords (extent unchanged by DPR).
    expect(g2.tiles.map((t) => [t.x, t.y, t.dxLogical, t.dyLogical])).toEqual(
      g1.tiles.map((t) => [t.x, t.y, t.dxLogical, t.dyLogical]),
    );
  });

  it('wraps X across the antimeridian and clamps Y at the poles', () => {
    const near180 = computeTileGrid(
      baseOptions({ center: [179.99, 0], width: 512, height: 512 }),
      3,
      1,
    );
    const n = 2 ** 3;
    for (const t of near180.tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(n);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThan(n);
    }
  });

  it.each([
    ['Collection', 342, 192],
    ['ItemDetail', 480, 265],
    ['Mint', 512, 512],
  ])('covers the whole %s output wherever the centre falls in its tile', (_label, w, h) => {
    // Sweep the centre across a tile in both axes (z16 tile ≈ 0.0055° at the equator).
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        const center: [number, number] = [139.7 + i * 0.00027, 35.18 - j * 0.00022];
        const g = computeTileGrid(baseOptions({ center, width: w, height: h }), 16, 1);
        const dx = g.tiles.map((t) => t.dxLogical);
        const dy = g.tiles.map((t) => t.dyLogical);
        expect(Math.min(...dx)).toBeLessThanOrEqual(0);
        expect(Math.min(...dy)).toBeLessThanOrEqual(0);
        expect(Math.max(...dx) + TILE_LOGICAL).toBeGreaterThanOrEqual(w);
        expect(Math.max(...dy) + TILE_LOGICAL).toBeGreaterThanOrEqual(h);
      }
    }
  });

  it('handles zoom 0 (single world tile)', () => {
    const g = computeTileGrid(baseOptions({ center: [0, 0], width: 256, height: 256 }), 0, 1);
    for (const t of g.tiles) {
      expect(t.x).toBe(0);
      expect(t.y).toBe(0);
    }
  });
});

// ── captureRasterMap behaviour ──────────────────────────────────────────────────
// maxMissingVisibleTiles: 0 ⇒ every visible tile must load (used to exercise reject paths).
const strictCfg = { pixelRatio: 1, rasterZoom: 16, maxMissingVisibleTiles: 0 } as const;

describe('captureRasterMap', () => {
  it('returns a data URL when all tiles load (strict)', async () => {
    const url = await captureRasterMap(baseOptions(), strictCfg);
    expect(url).toBe('data:image/png;base64,MAP');
    expect(drawImage).toHaveBeenCalled();
  });

  it('applies no zoom offset itself (caller supplies rasterZoom) and requests that zoom', async () => {
    await captureRasterMap(baseOptions(), { ...strictCfg, rasterZoom: 17 });
    expect(requestedUrls.every((u) => u.includes('/17/'))).toBe(true);
    // Sanity: the offset constant is 1 (documented for the StaticMap boundary).
    expect(MAPLIBRE_TO_RASTER_ZOOM_OFFSET).toBe(1);
  });

  it('rejects at full coverage (1.0) when a single visible tile fails', async () => {
    const grid = computeTileGrid(baseOptions(), 16, 1);
    const visible = grid.tiles.find((t) => t.visible)!;
    const failUrl = `/${visible.x}/${visible.y}@2x.png`;
    tileBehaviour = (url) => (url.includes(failUrl) ? 'fail' : 'ok');
    await expect(captureRasterMap(baseOptions(), strictCfg)).rejects.toBeInstanceOf(
      MapCaptureError,
    );
  });

  it('tolerates a non-visible extra edge tile failing', async () => {
    // Fail exactly one non-visible tile; the visible ones still succeed.
    const grid = computeTileGrid(baseOptions(), 16, 1);
    const nonVisible = grid.tiles.find((t) => !t.visible);
    // Not all grids have a fully-outside tile; only assert when one exists.
    if (!nonVisible) return;
    const failUrl = `/${nonVisible.x}/${nonVisible.y}@2x.png`;
    tileBehaviour = (url) => (url.includes(failUrl) ? 'fail' : 'ok');
    await expect(captureRasterMap(baseOptions(), strictCfg)).resolves.toBeTruthy();
  });

  it('tolerates a transient single visible-tile failure (maxMissing 1)', async () => {
    // Fail exactly one visible tile; with maxMissingVisibleTiles 1 the map still resolves
    // (the gap would be filled by the background).
    const grid = computeTileGrid(baseOptions(), 16, 1);
    const visible = grid.tiles.find((t) => t.visible)!;
    const failUrl = `/${visible.x}/${visible.y}@2x.png`;
    tileBehaviour = (url) => (url.includes(failUrl) ? 'fail' : 'ok');
    await expect(
      captureRasterMap(baseOptions(), {
        pixelRatio: 1,
        rasterZoom: 16,
        maxMissingVisibleTiles: 1,
        background: '#f2f2f0',
      }),
    ).resolves.toBeTruthy();
  });

  it('rejects when too many visible tiles fail (above maxMissing)', async () => {
    tileBehaviour = () => 'fail'; // all fail
    await expect(
      captureRasterMap(baseOptions(), {
        pixelRatio: 1,
        rasterZoom: 16,
        maxMissingVisibleTiles: 1,
        background: '#f2f2f0',
      }),
    ).rejects.toThrow(/coverage/i);
  });

  it('rejects when the composited canvas is fully transparent (strict, no background)', async () => {
    fakeAlpha = 0;
    await expect(captureRasterMap(baseOptions(), strictCfg)).rejects.toThrow(/transparent/i);
  });

  it('accepts a solid (opaque) canvas — alpha 255 is not "empty"', async () => {
    fakeAlpha = 255;
    await expect(captureRasterMap(baseOptions(), strictCfg)).resolves.toBeTruthy();
  });

  it('rejects a non-zero bearing/pitch with UnsupportedCaptureOptionError', async () => {
    await expect(captureRasterMap(baseOptions({ bearing: 30 }), strictCfg)).rejects.toBeInstanceOf(
      UnsupportedCaptureOptionError,
    );
    await expect(captureRasterMap(baseOptions({ pitch: 10 }), strictCfg)).rejects.toBeInstanceOf(
      UnsupportedCaptureOptionError,
    );
  });

  it.each([
    ['non-finite center', baseOptions({ center: [NaN, 35] }), strictCfg],
    ['non-positive size', baseOptions({ width: 0 }), strictCfg],
    ['bad pixelRatio', baseOptions(), { ...strictCfg, pixelRatio: 3 }],
    ['out-of-range zoom', baseOptions(), { ...strictCfg, rasterZoom: 25 }],
    ['non-integer zoom', baseOptions(), { ...strictCfg, rasterZoom: 16.5 }],
  ])('rejects invalid input: %s', async (_label, options, cfg) => {
    await expect(captureRasterMap(options, cfg)).rejects.toBeInstanceOf(MapCaptureError);
  });

  it('rejects when toDataURL returns "data:,"', async () => {
    toDataUrlResult = 'data:,';
    await expect(captureRasterMap(baseOptions(), strictCfg)).rejects.toThrow(/empty data url/i);
  });

  it('rejects on a per-tile timeout', async () => {
    jest.useFakeTimers();
    tileBehaviour = () => 'never';
    const p = captureRasterMap(baseOptions(), { ...strictCfg, tileTimeoutMs: 1000 });
    const assertion = expect(p).rejects.toBeInstanceOf(MapCaptureError);
    await jest.advanceTimersByTimeAsync(1500);
    await assertion;
    jest.useRealTimers();
  });

  describe('lenient (mint) path', () => {
    const lenientCfg = {
      pixelRatio: 2,
      rasterZoom: 16,
      maxMissingVisibleTiles: Number.POSITIVE_INFINITY,
      background: '#e8e8e8',
    } as const;

    it('resolves with the grey fallback when all tiles fail', async () => {
      tileBehaviour = () => 'fail';
      await expect(
        captureRasterMap(baseOptions({ width: 256, height: 256 }), lenientCfg),
      ).resolves.toBeTruthy();
      expect(mockCtx.fillRect).toHaveBeenCalled(); // grey background drawn
    });

    it('still rejects on serialization failure (CORS taint)', async () => {
      toDataUrlResult = () => {
        throw new DOMException('tainted', 'SecurityError');
      };
      await expect(
        captureRasterMap(baseOptions({ width: 256, height: 256 }), lenientCfg),
      ).rejects.toThrow(/serialization/i);
    });
  });
});

describe('isEffectivelyTransparent', () => {
  it('is true only when every sampled alpha is 0', () => {
    fakeAlpha = 0;
    expect(isEffectivelyTransparent(mockCtx as never, 100, 100)).toBe(true);
    fakeAlpha = 255;
    expect(isEffectivelyTransparent(mockCtx as never, 100, 100)).toBe(false);
  });
});
