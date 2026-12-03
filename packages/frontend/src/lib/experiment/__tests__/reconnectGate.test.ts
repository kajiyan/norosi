// Isolated from readCondition.test.ts because we module-mock experimentGate here
// (readCondition.test.ts relies on the REAL participant.ts / localStorage gate).
jest.mock('../experimentGate', () => ({
  isExperimentEnabled: jest.fn(),
}));

import { isExperimentEnabled } from '../experimentGate';
import { isReconnectDisabledByExperiment } from '../readCondition';

const mockEnabled = isExperimentEnabled as jest.Mock;
const STORAGE_KEY_COND = 'norosi_experiment_condition';

describe('isReconnectDisabledByExperiment (#171)', () => {
  const original = window.location.href;

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    mockEnabled.mockReset();
    mockEnabled.mockReturnValue(true); // default: staging gate OPEN
  });
  afterEach(() => {
    window.history.replaceState({}, '', original);
  });

  it('true for ?cond=A on a staging host', () => {
    window.history.replaceState({}, '', '/?cond=A');
    expect(isReconnectDisabledByExperiment()).toBe(true);
  });

  it('true for a persisted condition A (no URL param)', () => {
    localStorage.setItem(STORAGE_KEY_COND, 'A');
    expect(isReconnectDisabledByExperiment()).toBe(true);
  });

  it('case-insensitive: ?cond=a → true', () => {
    window.history.replaceState({}, '', '/?cond=a');
    expect(isReconnectDisabledByExperiment()).toBe(true);
  });

  it.each(['B', 'C'])('false for ?cond=%s', (c) => {
    window.history.replaceState({}, '', `/?cond=${c}`);
    expect(isReconnectDisabledByExperiment()).toBe(false);
  });

  it('false when no condition is present', () => {
    expect(isReconnectDisabledByExperiment()).toBe(false);
  });

  // CRITICAL regression guard: production / non-staging must ALWAYS keep native reconnect,
  // even if someone appends ?cond=A. This is the whole point of the fix.
  it('false on a production / non-staging host even with ?cond=A', () => {
    mockEnabled.mockReturnValue(false);
    window.history.replaceState({}, '', '/?cond=A');
    expect(isReconnectDisabledByExperiment()).toBe(false);
  });

  it('false (safe default) when the gate check throws', () => {
    mockEnabled.mockImplementation(() => {
      throw new Error('boom');
    });
    window.history.replaceState({}, '', '/?cond=A');
    expect(isReconnectDisabledByExperiment()).toBe(false);
  });

  it('does NOT persist the URL ?cond= to localStorage (side-effect free)', () => {
    window.history.replaceState({}, '', '/?cond=A');
    isReconnectDisabledByExperiment();
    expect(localStorage.getItem(STORAGE_KEY_COND)).toBeNull();
  });
});
