import { latLngToCell } from 'h3-js';
import {
  getH3CellsForBounds,
  getSignalQueryResolution,
  MAX_CELLS_PER_RESOLUTION,
} from '../h3Utils';

// A real posted-signal location (Gifu/Aichi, JP) used to reproduce the
// "posted but invisible at mid-zoom" bug. Stored r6 cell is 862e60547ffffff,
// r8 cell is 882e605435fffff.
const SIGNAL_LAT = 35.189922;
const SIGNAL_LON = 136.904816;

/** Build a [west, south, east, north] viewport centred on a point. */
function viewportAround(
  lat: number,
  lon: number,
  halfLat: number,
  halfLon: number,
): [number, number, number, number] {
  return [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
}

describe('getSignalQueryResolution (data-driven: r8 only when it covers the viewport)', () => {
  it('uses fine r8 when the r8 set fits under the cap (not truncated)', () => {
    expect(getSignalQueryResolution(1)).toBe('r8');
    expect(getSignalQueryResolution(49)).toBe('r8');
    expect(getSignalQueryResolution(MAX_CELLS_PER_RESOLUTION - 1)).toBe('r8');
  });

  it('falls back to coarse r6 when r8 is absent (wide zoom) or truncated at the cap', () => {
    expect(getSignalQueryResolution(0)).toBe('r6'); // r8 not generated at wide zoom
    expect(getSignalQueryResolution(MAX_CELLS_PER_RESOLUTION)).toBe('r6'); // truncated → doesn't cover
    expect(getSignalQueryResolution(80)).toBe('r6');
  });
});

describe('signal resolution adapts to whether r8 actually covers the viewport', () => {
  it('mid zoom (wide viewport): r8 is truncated, so r6 is chosen', () => {
    const { r8 } = getH3CellsForBounds({
      bounds: viewportAround(SIGNAL_LAT, SIGNAL_LON, 0.2, 0.3),
      zoom: 11,
    });
    expect(r8.length).toBe(MAX_CELLS_PER_RESOLUTION); // truncated
    expect(getSignalQueryResolution(r8.length)).toBe('r6');
  });

  it('high zoom (small viewport): r8 fits, so r8 is chosen', () => {
    const { r8 } = getH3CellsForBounds({
      bounds: viewportAround(SIGNAL_LAT, SIGNAL_LON, 0.004, 0.006),
      zoom: 16,
    });
    expect(r8.length).toBeGreaterThan(0);
    expect(r8.length).toBeLessThan(MAX_CELLS_PER_RESOLUTION); // fits
    expect(getSignalQueryResolution(r8.length)).toBe('r8');
    // and the chosen r8 set still includes the centred signal's cell
    expect(r8).toContain(latLngToCell(SIGNAL_LAT, SIGNAL_LON, 8));
  });
});

describe('viewport-centre cell is always queried (fix: signals invisible when centred on them)', () => {
  // The candidate cell set can exceed the 50-cell cap (esp. fine r8 at mid zoom)
  // and gets truncated. The centre cell MUST survive truncation, otherwise a signal
  // the user has centred on is never requested from /api/signals.
  const viewport = (zoom: number) => ({
    bounds: viewportAround(SIGNAL_LAT, SIGNAL_LON, 0.2, 0.3),
    zoom,
  });

  it.each([9, 10, 11, 12, 14, 16])('includes the centre r6 cell at zoom %i', (zoom) => {
    const { r6 } = getH3CellsForBounds(viewport(zoom));
    expect(r6).toContain(latLngToCell(SIGNAL_LAT, SIGNAL_LON, 6));
    expect(r6.length).toBeLessThanOrEqual(50);
    expect(r6.length).toBeGreaterThan(0);
  });

  it('includes the centre r8 cell at mid zoom (z11) even though the r8 set is truncated', () => {
    const { r8 } = getH3CellsForBounds(viewport(11));
    // r8 is active at z11 and the set hits the 50-cap; centre-nearest retention keeps
    // the centre cell that the old SW-first slice would have dropped.
    expect(r8.length).toBe(50);
    expect(r8).toContain(latLngToCell(SIGNAL_LAT, SIGNAL_LON, 8));
  });

  it('the resolution chosen for signals covers the centre at z11', () => {
    const result = getH3CellsForBounds(viewport(11));
    const res = getSignalQueryResolution(result.r8.length); // 'r6' at z11 (r8 truncated)
    const cells = result[res];
    const centreCell = latLngToCell(SIGNAL_LAT, SIGNAL_LON, res === 'r8' ? 8 : 6);
    expect(cells).toContain(centreCell);
  });
});

describe('degenerate viewport does not hang (regression: zero step => infinite loop)', () => {
  // A zero-height/zero-width/NaN viewport makes stepLat/stepLng 0, which would loop
  // forever without the guard. These tests must simply RETURN (jest's timeout fails
  // a hang), and yield the seeded centre cell.
  it('returns quickly for a zero-height viewport (south === north)', () => {
    const { r6, r8 } = getH3CellsForBounds({
      bounds: [136.8, 35.0, 137.0, 35.0], // south === north
      zoom: 11,
    });
    expect(r6).toEqual([latLngToCell(35.0, 136.9, 6)]);
    expect(r8).toEqual([latLngToCell(35.0, 136.9, 8)]);
  });

  it('returns quickly for a zero-width viewport (west === east)', () => {
    const { r6 } = getH3CellsForBounds({
      bounds: [136.9, 34.9, 136.9, 35.1], // west === east
      zoom: 11,
    });
    expect(r6).toEqual([latLngToCell(35.0, 136.9, 6)]);
  });

  it('returns quickly for a NaN viewport', () => {
    const { r6 } = getH3CellsForBounds({
      bounds: [NaN, NaN, NaN, NaN],
      zoom: 11,
    });
    expect(Array.isArray(r6)).toBe(true); // no throw, no hang
  });
});
