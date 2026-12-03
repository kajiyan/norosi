import {
  advanceAuthSessionGeneration,
  beginAuthSessionTransition,
  finishAuthSessionTransition,
  getAuthSessionGeneration,
  invalidateAuthSessionIfCurrent,
} from '../authSessionFence';
import { AUTH_SESSION_INVALIDATED_EVENT, writeAuthMeta } from '../authHint';

const AUTH_META_KEY = 'norosi_auth_meta';
const VALID_ADDRESS = '0xabc0000000000000000000000000000000000000';

describe('authSessionFence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('commits a current rejection to this tab without deleting the shared hint', () => {
    writeAuthMeta(VALID_ADDRESS, Date.now() + 60_000);
    const expected = getAuthSessionGeneration();
    const listener = jest.fn();
    window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);

    expect(invalidateAuthSessionIfCurrent(expected)).toBe(true);

    // Another tab may have written this hint after the rejected request started. The async
    // rejection is not allowed to destroy shared storage.
    expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);
  });

  it('ignores a delayed rejection after a newer auth lifecycle intent', () => {
    const expected = getAuthSessionGeneration();
    const listener = jest.fn();
    window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);
    advanceAuthSessionGeneration();

    expect(invalidateAuthSessionIfCurrent(expected)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);
  });

  it('rejects invalidation by an operation that starts during an auth transition', () => {
    const transitionId = beginAuthSessionTransition();
    const startedDuringTransition = getAuthSessionGeneration();
    const listener = jest.fn();
    window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);

    expect(invalidateAuthSessionIfCurrent(startedDuringTransition)).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    finishAuthSessionTransition(transitionId);
    // Finishing also advances the generation, so a rejection delivered after commit remains
    // stale even though there is no longer an active transition.
    expect(invalidateAuthSessionIfCurrent(startedDuringTransition)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, listener);
  });

  it('keeps invalidation blocked until every overlapping transition has finished', () => {
    const first = beginAuthSessionTransition();
    const second = beginAuthSessionTransition();

    finishAuthSessionTransition(first);
    const startedWhileSecondRemains = getAuthSessionGeneration();
    expect(invalidateAuthSessionIfCurrent(startedWhileSecondRemains)).toBe(false);

    finishAuthSessionTransition(second);
    expect(invalidateAuthSessionIfCurrent(startedWhileSecondRemains)).toBe(false);
  });
});
