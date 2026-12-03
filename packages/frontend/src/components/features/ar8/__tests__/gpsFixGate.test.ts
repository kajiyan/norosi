/**
 * gpsFixGate の単体テスト — /ar の 2 層 GPS ゲーティング
 * （LocAR `gpsMinAccuracy` フィルタ + `handleGpsUpdate` Gate A +
 * `ensureLocarOrigin` の緩和ラダー）の /ar8 移植のパリティ検証。
 * GPS_CONFIG: MIN_DISTANCE_M=5, MIN_ACCURACY_M=150, INIT_MAX_ACCURACY_M=300。
 */
import { createGpsFixGate } from '../gpsFixGate';

// 緯度 1e-5 度 ≈ 1.11 m（haversine）— 距離を作るためのヘルパ。
const LAT = 35.0;
const LON = 139.0;
const metersNorth = (m: number): number => LAT + (m / 111_320) * 1;

describe('gpsFixGate', () => {
  it('locks the origin and dispatches on a clean (≤150 m) first fix; ceiling stays 150', () => {
    const gate = createGpsFixGate();
    const d = gate.evaluate(LAT, LON, 30);
    expect(d).toEqual({ accepted: true, locksOrigin: true, dispatch: true });
    expect(gate.minAccuracyM()).toBe(150);
  });

  it('relaxes the ceiling PERMANENTLY for a 150–300 m first fix (cellular-only startup)', () => {
    const gate = createGpsFixGate();
    expect(gate.evaluate(LAT, LON, 220).locksOrigin).toBe(true);
    expect(gate.minAccuracyM()).toBe(220);
    // steady state now uses the relaxed ceiling: 200 m passes, 250 m is rejected
    expect(gate.evaluate(metersNorth(300), LON, 200).accepted).toBe(true);
    expect(gate.evaluate(metersNorth(600), LON, 250).accepted).toBe(false);
  });

  it('rejects a >300 m first fix entirely and locks on the next good one', () => {
    const gate = createGpsFixGate();
    expect(gate.evaluate(LAT, LON, 400)).toEqual({
      accepted: false,
      locksOrigin: false,
      dispatch: false,
    });
    expect(gate.evaluate(LAT, LON, 120).locksOrigin).toBe(true);
  });

  it('rejects steady-state fixes coarser than 150 m after a clean start (the /ar LocAR filter)', () => {
    const gate = createGpsFixGate();
    gate.evaluate(LAT, LON, 30);
    // /ar8 previously accepted every ≤300 m fix forever — this is the parity fix
    expect(gate.evaluate(metersNorth(500), LON, 200).accepted).toBe(false);
    expect(gate.minAccuracyM()).toBe(150); // steady state never relaxes
  });

  it('scales the dispatch threshold with accuracy (Gate A: max(5, min(accuracy, 150)))', () => {
    const gate = createGpsFixGate();
    gate.evaluate(LAT, LON, 40); // origin + baseline
    // moved ~10 m < 40 m threshold → accepted but NOT dispatched
    const jitter = gate.evaluate(metersNorth(10), LON, 40);
    expect(jitter).toEqual({ accepted: true, locksOrigin: false, dispatch: false });
    // baseline must NOT have crept: 45 m from the ORIGIN dispatches
    const moved = gate.evaluate(metersNorth(45), LON, 40);
    expect(moved.dispatch).toBe(true);
  });

  it('floors the threshold at MIN_DISTANCE_M for very accurate fixes', () => {
    const gate = createGpsFixGate();
    gate.evaluate(LAT, LON, 2);
    expect(gate.evaluate(metersNorth(3), LON, 2).dispatch).toBe(false); // < 5 m floor
    expect(gate.evaluate(metersNorth(6), LON, 2).dispatch).toBe(true);
  });

  it('caps the threshold at MIN_ACCURACY_M for degraded (relaxed-session) fixes', () => {
    const gate = createGpsFixGate();
    gate.evaluate(LAT, LON, 280); // relaxed ceiling 280
    // threshold = min(280, 150) = 150: 100 m no dispatch, 160 m dispatches
    expect(gate.evaluate(metersNorth(100), LON, 280).dispatch).toBe(false);
    expect(gate.evaluate(metersNorth(160), LON, 280).dispatch).toBe(true);
  });

  it.each([undefined, null, NaN, 0, -5, Infinity])(
    'treats invalid accuracy (%p) as best-case, like /ar',
    (accuracy) => {
      const gate = createGpsFixGate();
      expect(gate.evaluate(LAT, LON, accuracy).locksOrigin).toBe(true);
      // threshold falls back to the 5 m floor
      expect(gate.evaluate(metersNorth(6), LON, accuracy).dispatch).toBe(true);
    },
  );

  describe('seed (the /ar init coarse fix — pre-live Redux bootstrap only)', () => {
    it('dispatches when it arrives before any live fix, WITHOUT anchoring the origin', () => {
      const gate = createGpsFixGate();
      expect(gate.seed(LAT, LON, 250)).toEqual({
        accepted: false,
        locksOrigin: false,
        dispatch: true,
      });
      // the origin still comes from the next fresh watch fix
      expect(gate.evaluate(metersNorth(20), LON, 80).locksOrigin).toBe(true);
    });

    it('drops a cached fix coarser than INIT_MAX_ACCURACY_M (km-scale network/IP fixes)', () => {
      const gate = createGpsFixGate();
      expect(gate.seed(LAT, LON, 2500)).toEqual({
        accepted: false,
        locksOrigin: false,
        dispatch: false,
      });
      // a later good seed still bootstraps (nothing was consumed)
      expect(gate.seed(LAT, LON, 100).dispatch).toBe(true);
    });

    it('is dropped entirely once a live fix has been accepted (no fetch-centre rollback)', () => {
      const gate = createGpsFixGate();
      gate.evaluate(LAT, LON, 30); // live watch fix wins the race
      expect(gate.seed(metersNorth(500), LON, 50)).toEqual({
        accepted: false,
        locksOrigin: false,
        dispatch: false,
      });
      // baseline unchanged: 3 m from the LIVE fix still doesn't dispatch
      expect(gate.evaluate(metersNorth(3), LON, 30).dispatch).toBe(false);
    });

    it('bootstraps at most once (a second seed is dropped)', () => {
      const gate = createGpsFixGate();
      expect(gate.seed(LAT, LON, 100).dispatch).toBe(true);
      expect(gate.seed(metersNorth(100), LON, 100).dispatch).toBe(false);
    });
  });
});
