import { GPS_CONFIG } from '@/config/gpsConfig';
import { haversineDistance } from '@/utils/gpsUtils';

/**
 * Pure GPS-fix gating for `/ar8` — the faithful port of `/ar`'s two-layer
 * gating (LocAR's `gpsMinAccuracy` filter + `LocationBased.handleGpsUpdate` /
 * `ensureLocarOrigin`), extracted as a small state machine so the parity math
 * is unit-testable without the engine.
 *
 * ACCEPTANCE (LocAR's `gpsMinAccuracy` analog):
 * - Before the world origin is locked, a coarser-than-ceiling fix may RELAX
 *   the accuracy ceiling up to `INIT_MAX_ACCURACY_M` (300 m — `/ar`'s
 *   `ensureLocarOrigin` ladder for cellular-only startup). The relaxation is
 *   PERMANENT for the session, exactly like `/ar`'s `gpsMinAccuracyRef`,
 *   which is never re-tightened after a relaxed origin.
 * - After the origin is locked, fixes coarser than the (possibly relaxed)
 *   ceiling are REJECTED — the steady-state 150 m behaviour `/ar` gets from
 *   LocAR. (Previously `/ar8` accepted every ≤300 m fix forever.)
 *
 * DISPATCH (`handleGpsUpdate` Gate A): the Redux dispatch is gated on
 * haversine movement from the LAST DISPATCHED fix by an accuracy-scaled
 * threshold `max(MIN_DISTANCE_M, min(accuracy, MIN_ACCURACY_M))` — a noisy
 * 40 m-accuracy fix must move 40 m (not 5 m) to dispatch, while a degraded
 * >150 m signal can never stall updates beyond 150 m. The baseline only
 * advances on dispatched fixes, so sub-threshold jitter never shifts the
 * comparison point (same as `/ar`). (Previously `/ar8` used a fixed 5 m.)
 *
 * SEED (`/ar`'s init "quick coarse fix"): `seed()` is a PRE-LIVE Redux
 * bootstrap only — it dispatches a cached coarse fix so the map/NFT fetch can
 * start immediately, but (a) it NEVER anchors the world origin and (b) it is
 * ignored entirely once any live fix has been accepted/dispatched (Codex).
 * This deliberately diverges from copying `/ar` verbatim to stay faithful in
 * EFFECT: `/ar`'s LocAR re-drives the camera position from every subsequent
 * fix, so a stale seed anchor self-corrects there — `/ar8`'s fixed origin +
 * SLAM-relative tracking has no such correction, so an up-to-30 s-old cached
 * coordinate anchoring the origin would permanently misplace every Norosi,
 * and a late seed callback would roll the fetch centre back in time.
 */

export interface GpsFixDecision {
  /** The fix passed the acceptance filter (usable for the world origin). */
  accepted: boolean;
  /** This fix locks the world origin (first accepted fix). */
  locksOrigin: boolean;
  /** Seed/refresh Redux GPS with this fix. */
  dispatch: boolean;
}

export interface GpsFixGate {
  /** Gate a fix from the continuous `watchPosition` stream. */
  evaluate: (latitude: number, longitude: number, accuracy: unknown) => GpsFixDecision;
  /** Gate `/ar`'s init-style coarse seed fix (pre-live Redux bootstrap only). */
  seed: (latitude: number, longitude: number, accuracy: unknown) => GpsFixDecision;
  /** Current acceptance ceiling in metres (exposed for tests/debug). */
  minAccuracyM: () => number;
}

const REJECTED: GpsFixDecision = { accepted: false, locksOrigin: false, dispatch: false };

export function createGpsFixGate(): GpsFixGate {
  // `number` annotation: GPS_CONFIG is `as const`, so the field's literal type
  // (150) would otherwise forbid the relaxation reassignment below.
  let minAccuracyM: number = GPS_CONFIG.MIN_ACCURACY_M;
  let originLocked = false;
  let lastDispatch: { latitude: number; longitude: number } | null = null;

  // /ar treats a missing/invalid accuracy as best-case (`rawAccuracyM` falls
  // back to gpsMinDistance in handleGpsUpdate) — never as a reject.
  const normalizeAccuracy = (accuracy: unknown): number =>
    typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0
      ? accuracy
      : GPS_CONFIG.MIN_DISTANCE_M;

  // The `ensureLocarOrigin` relaxation ladder: only ever raises the ceiling,
  // capped at INIT_MAX_ACCURACY_M.
  const relaxFor = (accuracyM: number): void => {
    if (accuracyM > minAccuracyM) {
      minAccuracyM = Math.min(
        GPS_CONFIG.INIT_MAX_ACCURACY_M,
        Math.max(minAccuracyM, Math.ceil(accuracyM)),
      );
    }
  };

  const lockOrigin = (latitude: number, longitude: number): GpsFixDecision => {
    originLocked = true;
    lastDispatch = { latitude, longitude };
    return { accepted: true, locksOrigin: true, dispatch: true };
  };

  const evaluate = (latitude: number, longitude: number, accuracy: unknown): GpsFixDecision => {
    const accuracyM = normalizeAccuracy(accuracy);
    if (!originLocked) {
      if (accuracyM > GPS_CONFIG.INIT_MAX_ACCURACY_M) return REJECTED;
      relaxFor(accuracyM);
      return lockOrigin(latitude, longitude);
    }
    if (accuracyM > minAccuracyM) return REJECTED;
    const cappedM = Math.min(accuracyM, GPS_CONFIG.MIN_ACCURACY_M);
    const thresholdM = Math.max(GPS_CONFIG.MIN_DISTANCE_M, cappedM);
    const movedM =
      lastDispatch == null
        ? Number.POSITIVE_INFINITY
        : haversineDistance(lastDispatch, { latitude, longitude });
    if (movedM >= thresholdM) {
      lastDispatch = { latitude, longitude };
      return { accepted: true, locksOrigin: false, dispatch: true };
    }
    return { accepted: true, locksOrigin: false, dispatch: false };
  };

  const seed = (latitude: number, longitude: number, accuracy: unknown): GpsFixDecision => {
    // A cached coarse fix is strictly OLDER information than any live fix:
    // once the origin is locked or anything has been dispatched, drop it —
    // dispatching it would roll the Redux position (and the nearby-NFT fetch
    // centre) back in time (Codex). It also never anchors the origin (see the
    // module docstring); the origin always comes from a fresh watch fix.
    if (originLocked || lastDispatch != null) return REJECTED;
    // Same accuracy cap as everything else (INIT_MAX_ACCURACY_M): a cached
    // network/IP fix can carry km-scale accuracy, and seeding Redux with it
    // would centre the map + the first nearby-NFT fetch on a junk position
    // (Codex). A ≤300 m fix bounds the error well inside the fetch radius.
    if (normalizeAccuracy(accuracy) > GPS_CONFIG.INIT_MAX_ACCURACY_M) return REJECTED;
    lastDispatch = { latitude, longitude };
    return { accepted: false, locksOrigin: false, dispatch: true };
  };

  return { evaluate, seed, minAccuracyM: () => minAccuracyM };
}
