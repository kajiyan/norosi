import { normalizeCondition, deriveFlags, readRawCondition } from '../readCondition';

describe('normalizeCondition (#169)', () => {
  it.each([
    ['A', 'A'],
    ['B', 'B'],
    ['C', 'C'],
    ['a', 'A'],
    ['b', 'B'],
    ['c', 'C'],
    [' c ', 'C'],
  ])('normalizes %p → %p', (input, expected) => {
    expect(normalizeCondition(input)).toBe(expected);
  });

  it.each([null, undefined, '', 'x', 'ab', 'D', 'AB'])('maps %p → null', (input) => {
    expect(normalizeCondition(input as string | null | undefined)).toBeNull();
  });
});

describe('deriveFlags (#169)', () => {
  it('null and C both = full app', () => {
    for (const c of [null, 'C'] as const) {
      const f = deriveFlags(c);
      expect(f).toEqual({
        showReferenceVisualization: true,
        forceStaticGraphic: false,
        disableWalletAutoConnect: false,
        mintStaticColorIndex: false,
      });
    }
  });

  it('A = static graphics, no references, wallet auto-connect off', () => {
    expect(deriveFlags('A')).toEqual({
      showReferenceVisualization: false,
      forceStaticGraphic: true,
      disableWalletAutoConnect: true,
      mintStaticColorIndex: false,
    });
  });

  it('B = static graphics, no references, mint static, wallet on', () => {
    expect(deriveFlags('B')).toEqual({
      showReferenceVisualization: false,
      forceStaticGraphic: true,
      disableWalletAutoConnect: false,
      mintStaticColorIndex: true,
    });
  });
});

describe('readRawCondition (#169)', () => {
  // jsdom default host is localhost → the staging gate is open, so the real
  // get/setExperimentCondition persist to localStorage.
  const original = window.location.href;
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => {
    window.history.replaceState({}, '', original);
  });

  it('prefers ?cond= from the current URL and persists it', () => {
    window.history.replaceState({}, '', '/?cond=B');
    expect(readRawCondition()).toBe('B');
    expect(localStorage.getItem('norosi_experiment_condition')).toBe('B');
  });

  it('falls back to the persisted value when the URL has no ?cond=', () => {
    localStorage.setItem('norosi_experiment_condition', 'A');
    expect(readRawCondition()).toBe('A');
  });

  it('returns null when neither URL nor storage has a value', () => {
    expect(readRawCondition()).toBeNull();
  });

  it('#171: persistUrl:false reads ?cond= but does NOT write localStorage', () => {
    window.history.replaceState({}, '', '/?cond=B');
    expect(readRawCondition({ persistUrl: false })).toBe('B');
    expect(localStorage.getItem('norosi_experiment_condition')).toBeNull();
  });

  // Codex P2 (PR #221): a pid-bearing entry URL that omits `cond` must not read a
  // previous participant's stored cond — otherwise the UI snapshots the stale
  // A/B/C while analytics (after initParticipant clears storage) emits default C.
  it('ignores a stale stored cond when the URL has pid without cond', () => {
    localStorage.setItem('norosi_experiment_condition', 'B'); // prior participant
    window.history.replaceState({}, '', '/?pid=P002');
    expect(readRawCondition()).toBeNull(); // → default C, matches cleared analytics
  });

  it('treats pid + empty cond (?pid=&cond=) as no condition (ignores stored)', () => {
    localStorage.setItem('norosi_experiment_condition', 'A');
    window.history.replaceState({}, '', '/?pid=P002&cond=');
    expect(readRawCondition()).toBeNull();
  });

  it('still prefers ?cond= when the pid URL provides one', () => {
    localStorage.setItem('norosi_experiment_condition', 'B');
    window.history.replaceState({}, '', '/?pid=P002&cond=A');
    expect(readRawCondition()).toBe('A');
  });

  it('keeps the stored cond sticky on intra-session nav (no pid, no cond)', () => {
    localStorage.setItem('norosi_experiment_condition', 'A');
    window.history.replaceState({}, '', '/@35.6,139.6'); // post-entry navigation
    expect(readRawCondition()).toBe('A');
  });
});
