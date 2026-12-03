import {
  initParticipant,
  getParticipantId,
  getExperimentCondition,
  getExperimentOrder,
  isResearchMode,
  clearParticipant,
} from '../participant';

describe('participant', () => {
  beforeEach(() => {
    clearParticipant();
    localStorage.clear();
    jest.restoreAllMocks();
  });

  // --- Group 1: Normal flow ---

  it('stores pid and cond from URL params', () => {
    initParticipant('?pid=P001&cond=C');

    expect(getParticipantId()).toBe('P001');
    expect(getExperimentCondition()).toBe('C');
  });

  it('stores only pid when cond is absent', () => {
    initParticipant('?pid=P002');

    expect(getParticipantId()).toBe('P002');
    expect(getExperimentCondition()).toBeNull();
  });

  it('stores only cond when pid is absent', () => {
    initParticipant('?cond=B');

    expect(getParticipantId()).toBeNull();
    expect(getExperimentCondition()).toBe('B');
  });

  it('stores nothing when no params present', () => {
    initParticipant('');

    expect(getParticipantId()).toBeNull();
    expect(getExperimentCondition()).toBeNull();
  });

  it('stores and reads order_position as a number (1|2|3)', () => {
    initParticipant('?pid=P001&cond=B&order=2');

    expect(getExperimentOrder()).toBe(2);
    expect(typeof getExperimentOrder()).toBe('number');
  });

  it('getExperimentOrder returns null for an out-of-range order value', () => {
    initParticipant('?pid=P001&cond=B&order=9');

    expect(getExperimentOrder()).toBeNull();
  });

  it('getExperimentOrder returns null when order is absent', () => {
    initParticipant('?pid=P001&cond=B');

    expect(getExperimentOrder()).toBeNull();
  });

  it('clearParticipant removes order_position too', () => {
    initParticipant('?pid=P001&cond=B&order=3');
    expect(getExperimentOrder()).toBe(3);

    clearParticipant();
    expect(getExperimentOrder()).toBeNull();
  });

  // Codex P2 (PR #221): a pid-bearing entry URL is authoritative for the whole
  // identity triple, so a previous participant's cond/order can't leak into the
  // next session on a shared staging browser.
  it('a new pid entry clears a stale order_position when the URL omits order', () => {
    // Prior participant left values behind (no manual storage wipe).
    localStorage.setItem('norosi_experiment_order', '2');
    localStorage.setItem('norosi_experiment_condition', 'B');

    initParticipant('?pid=P002&cond=A'); // next participant, order omitted

    expect(getParticipantId()).toBe('P002');
    expect(getExperimentCondition()).toBe('A'); // overwritten
    expect(getExperimentOrder()).toBeNull(); // stale value cleared, not carried over
  });

  it('a new pid entry clears a stale cond when the URL omits cond', () => {
    localStorage.setItem('norosi_experiment_condition', 'C');

    initParticipant('?pid=P003'); // pid only

    expect(getParticipantId()).toBe('P003');
    expect(getExperimentCondition()).toBeNull(); // stale cond cleared
  });

  it('a bare ?cond= entry (no pid) never clears the existing pid', () => {
    localStorage.setItem('norosi_participant_id', 'P001');

    initParticipant('?cond=B');

    expect(getParticipantId()).toBe('P001'); // pid preserved (additive path)
    expect(getExperimentCondition()).toBe('B');
  });

  it('isResearchMode returns true when pid is set', () => {
    initParticipant('?pid=P001');

    expect(isResearchMode()).toBe(true);
  });

  it('isResearchMode returns false when pid is not set', () => {
    initParticipant('');

    expect(isResearchMode()).toBe(false);
  });

  it('runs only once (idempotent)', () => {
    initParticipant('?pid=P001&cond=A');

    // Second call with different params — should be ignored
    initParticipant('?pid=P999&cond=B');

    expect(getParticipantId()).toBe('P001');
    expect(getExperimentCondition()).toBe('A');
  });

  it('clearParticipant removes data and allows re-init', () => {
    initParticipant('?pid=P001&cond=A');
    expect(getParticipantId()).toBe('P001');

    clearParticipant();
    expect(getParticipantId()).toBeNull();
    expect(getExperimentCondition()).toBeNull();

    // Re-initialize with new params
    initParticipant('?pid=P002&cond=B');
    expect(getParticipantId()).toBe('P002');
    expect(getExperimentCondition()).toBe('B');
  });

  // --- Group 2: Private browsing resilience ---

  it('initParticipant does not throw when setItem throws', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });

    expect(() => initParticipant('?pid=P001&cond=C')).not.toThrow();
  });

  it('getParticipantId returns null when getItem throws', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    expect(getParticipantId()).toBeNull();
  });

  it('getExperimentCondition returns null when getItem throws', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    expect(getExperimentCondition()).toBeNull();
  });

  it('isResearchMode returns false when getItem throws', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    expect(isResearchMode()).toBe(false);
  });

  it('clearParticipant does not throw when removeItem throws', () => {
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });

    expect(() => clearParticipant()).not.toThrow();
  });
});
