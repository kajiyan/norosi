import {
  buildArPath,
  buildMapPath,
  consumeIosPermissionHandoff,
  consumePendingViewModeChange,
  setIosPermissionHandoff,
  setPendingViewModeChange,
} from '../arBoundary';

// Since the ONNX removal (`onnx-skyseg-final` tag), /ar8 is the ONLY AR
// route — buildArPath is engine-INDEPENDENT. AR_ENGINE still gates the
// ARView8 engine boot + the ar_engine analytics param (see the describe
// below), but never the route.
const AR_PREFIX = '/ar';

describe('arBoundary path builders', () => {
  describe('happy paths (valid @lat,lon[,zoomz] coords)', () => {
    it('buildMapPath: empty / undefined coords → /', () => {
      expect(buildMapPath()).toBe('/');
      expect(buildMapPath([])).toBe('/');
    });

    it('buildArPath: empty / undefined coords → /ar', () => {
      expect(buildArPath()).toBe(AR_PREFIX);
      expect(buildArPath([])).toBe(AR_PREFIX);
    });

    it('buildMapPath: standard @lat,lon segment preserved', () => {
      expect(buildMapPath(['@35.6762,139.6503'])).toBe('/@35.6762,139.6503');
    });

    it('buildArPath: standard @lat,lon segment preserved', () => {
      expect(buildArPath(['@35.6762,139.6503'])).toBe(`${AR_PREFIX}/@35.6762,139.6503`);
    });

    it('buildMapPath: optional zoom suffix preserved', () => {
      expect(buildMapPath(['@35.6762,139.6503,16z'])).toBe('/@35.6762,139.6503,16z');
    });

    it('buildArPath: optional zoom suffix preserved', () => {
      expect(buildArPath(['@35.6762,139.6503,16z'])).toBe(`${AR_PREFIX}/@35.6762,139.6503,16z`);
    });

    it('handles negative coordinates', () => {
      expect(buildMapPath(['@-35.6,-139.6'])).toBe('/@-35.6,-139.6');
      expect(buildArPath(['@-35.6,-139.6,12z'])).toBe(`${AR_PREFIX}/@-35.6,-139.6,12z`);
    });

    it('handles integer coordinates (no decimal)', () => {
      expect(buildMapPath(['@35,139'])).toBe('/@35,139');
    });
  });

  describe('open-redirect prevention (Codex P1 on PR #98)', () => {
    // The catch-all route's params are URL-decoded by Next.js, so a crafted
    // segment such as `%2Fevil.com` could decode to `/evil.com`. Joining naively
    // (`'/' + '/evil.com'` → `//evil.com`) yields a scheme-relative URL that
    // `window.location.assign` resolves to the attacker's origin. The path
    // builders must reject any segment that doesn't match the strict
    // `@lat,lon[,zoomz]` shape.

    it('buildMapPath: rejects segment containing a leading slash (protocol-relative redirect)', () => {
      expect(buildMapPath(['/evil.com'])).toBe('/');
      expect(buildMapPath(['//evil.com'])).toBe('/');
    });

    it('buildArPath: rejects segment containing a leading slash', () => {
      expect(buildArPath(['/evil.com'])).toBe(AR_PREFIX);
      expect(buildArPath(['//evil.com'])).toBe(AR_PREFIX);
    });

    it('rejects backslash (potential URL parser confusion)', () => {
      expect(buildMapPath(['\\evil.com'])).toBe('/');
      expect(buildArPath(['\\\\evil.com'])).toBe(AR_PREFIX);
    });

    it('rejects path traversal segments', () => {
      expect(buildMapPath(['..'])).toBe('/');
      expect(buildMapPath(['../etc/passwd'])).toBe('/');
      expect(buildArPath(['..'])).toBe(AR_PREFIX);
    });

    it('rejects segments containing internal slashes', () => {
      expect(buildMapPath(['@35,139/evil'])).toBe('/');
      expect(buildArPath(['foo/bar'])).toBe(AR_PREFIX);
    });

    it('rejects empty / whitespace-only segments', () => {
      expect(buildMapPath([''])).toBe('/');
      expect(buildMapPath([' '])).toBe('/');
      expect(buildArPath([''])).toBe(AR_PREFIX);
    });

    it('rejects coords with control characters / newlines', () => {
      expect(buildMapPath(['@35.6,139.6\n'])).toBe('/');
      expect(buildMapPath(['@35.6,139.6\r\nSet-Cookie: x=1'])).toBe('/');
    });

    it('rejects script-injection-like shapes', () => {
      expect(buildMapPath(['<script>'])).toBe('/');
      expect(buildArPath(['javascript:alert(1)'])).toBe(AR_PREFIX);
    });

    it('drops only invalid segments when a mixed array is provided', () => {
      // Defensive: even if Next.js somehow returned multiple segments, the
      // valid ones still flow through and the dangerous ones are dropped.
      expect(buildMapPath(['/evil.com', '@35.6,139.6'])).toBe('/@35.6,139.6');
    });
  });

  // Issue #100 / real-browser regression: `useParams()` surfaces catch-all
  // segments with the leading `@` percent-encoded as `%40` (verified by
  // manual Chrome testing on PR #131). Jest mocks pass already-decoded
  // strings, so previously the unit tests gave a false sense of safety
  // while the live behavior dropped coords on every Map ⇄ AR navigation.
  describe('percent-encoded input (real-browser regression)', () => {
    it('buildMapPath: decodes %40lat,lon → /@lat,lon', () => {
      expect(buildMapPath(['%4035.6762,139.6503'])).toBe('/@35.6762,139.6503');
    });

    it('buildArPath: decodes %40lat,lon → /ar/@lat,lon', () => {
      expect(buildArPath(['%4035.6762,139.6503'])).toBe(`${AR_PREFIX}/@35.6762,139.6503`);
    });

    it('buildMapPath: decodes optional zoom suffix together', () => {
      expect(buildMapPath(['%4035.6,139.6,16z'])).toBe('/@35.6,139.6,16z');
    });

    it('decode preserves open-redirect protection: %2Fevil.com still rejected', () => {
      // `%2Fevil.com` decodes to `/evil.com`, which still fails the strict
      // @lat,lon regex below the decode step.
      expect(buildMapPath(['%2Fevil.com'])).toBe('/');
      expect(buildArPath(['%2Fevil.com'])).toBe(AR_PREFIX);
    });

    it('decode preserves open-redirect protection: %2F%2Fevil.com still rejected', () => {
      expect(buildMapPath(['%2F%2Fevil.com'])).toBe('/');
    });

    it('malformed % sequence falls through without throwing', () => {
      // `decodeURIComponent('%E0%A4%A')` throws; safeCoordsPath catches and
      // returns the raw segment to the regex check (which rejects it).
      expect(buildMapPath(['%E0%A4%A'])).toBe('/');
    });

    it('already-decoded coords still pass (idempotent)', () => {
      expect(buildMapPath(['@35.6762,139.6503'])).toBe('/@35.6762,139.6503');
    });
  });
});

describe('iOS permission handoff', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('setIosPermissionHandoff writes a flag that consume can read once', () => {
    expect(consumeIosPermissionHandoff()).toBe(false);
    setIosPermissionHandoff();
    expect(consumeIosPermissionHandoff()).toBe(true);
    // Second consume must return false — read-and-clear semantics.
    expect(consumeIosPermissionHandoff()).toBe(false);
  });

  it('consume without prior set returns false', () => {
    expect(consumeIosPermissionHandoff()).toBe(false);
  });
});

describe('view_mode_changed handoff', () => {
  const KEY = 'norosi.pendingViewModeChanged';

  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('persists a pending transition and replays it EXACTLY ONCE (read-and-clear)', () => {
    expect(consumePendingViewModeChange()).toBeNull();
    setPendingViewModeChange('map', 'ar');
    expect(consumePendingViewModeChange()).toEqual({ from: 'map', to: 'ar' });
    // Second consume must return null — guarantees the replay fires only once
    // (also makes the React StrictMode double-mount safe).
    expect(consumePendingViewModeChange()).toBeNull();
  });

  it('round-trips the ar→map direction', () => {
    setPendingViewModeChange('ar', 'map');
    expect(consumePendingViewModeChange()).toEqual({ from: 'ar', to: 'map' });
  });

  it('consume without prior set returns null', () => {
    expect(consumePendingViewModeChange()).toBeNull();
  });

  it('ignores a malformed (non-JSON) payload and clears it', () => {
    window.sessionStorage.setItem(KEY, 'not-json');
    expect(consumePendingViewModeChange()).toBeNull();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it('ignores an invalid mode payload and clears it', () => {
    window.sessionStorage.setItem(KEY, JSON.stringify({ from: 'map', to: 'space' }));
    expect(consumePendingViewModeChange()).toBeNull();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });
});

// Explicit per-branch coverage of the AR_ENGINE flag (independent of the
// ambient env): reload the module with the flag set/unset via isolateModules —
// AR_ENGINE reads the env at module load. Route selection is deliberately
// asserted engine-INDEPENDENT since the ONNX removal.
describe('AR_ENGINE flag (explicit, env-isolated)', () => {
  const loadWith = (engine?: string) => {
    const prev = process.env.NEXT_PUBLIC_AR_ENGINE;
    let mod!: typeof import('../arBoundary');
    jest.isolateModules(() => {
      if (engine === undefined) delete process.env.NEXT_PUBLIC_AR_ENGINE;
      else process.env.NEXT_PUBLIC_AR_ENGINE = engine;
      mod = require('../arBoundary');
    });
    if (prev === undefined) delete process.env.NEXT_PUBLIC_AR_ENGINE;
    else process.env.NEXT_PUBLIC_AR_ENGINE = prev;
    return mod;
  };

  it('NEXT_PUBLIC_AR_ENGINE=8thwall → AR_ENGINE=8thwall, route /ar', () => {
    const m = loadWith('8thwall');
    expect(m.AR_ENGINE).toBe('8thwall');
    expect(m.buildArPath()).toBe('/ar');
    expect(m.buildArPath(['@35.6762,139.6503,16z'])).toBe('/ar/@35.6762,139.6503,16z');
  });

  it('unset / any other value → AR_ENGINE=onnx (analytics/boot gate), route STILL /ar', () => {
    // The flag does not select a route — it survives only as ARView8's
    // engine-boot gate and the analytics param value.
    expect(loadWith(undefined).buildArPath()).toBe('/ar');
    expect(loadWith('onnx').buildArPath()).toBe('/ar');
    expect(loadWith('typo').AR_ENGINE).toBe('onnx');
  });
});
