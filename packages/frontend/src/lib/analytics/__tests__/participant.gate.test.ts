// Issue #169: pid/cond must be inert on the production host (save AND read gated).
jest.mock('@/lib/experiment/experimentGate', () => ({
  isExperimentEnabled: jest.fn(),
}));

import { isExperimentEnabled } from '@/lib/experiment/experimentGate';
import {
  initParticipant,
  getParticipantId,
  getExperimentCondition,
  getExperimentOrder,
  setExperimentCondition,
  isResearchMode,
  clearParticipant,
} from '../participant';

const mockEnabled = isExperimentEnabled as jest.Mock;

describe('participant — staging-host gate (#169)', () => {
  beforeEach(() => {
    clearParticipant(); // also resets the module-level `initialized` flag
    localStorage.clear();
    mockEnabled.mockReset();
  });

  describe('production host (gate closed)', () => {
    beforeEach(() => mockEnabled.mockReturnValue(false));

    it('initParticipant persists nothing', () => {
      initParticipant('?pid=P001&cond=B&order=2');
      expect(localStorage.getItem('norosi_participant_id')).toBeNull();
      expect(localStorage.getItem('norosi_experiment_condition')).toBeNull();
      expect(localStorage.getItem('norosi_experiment_order')).toBeNull();
    });

    it('getters return null even if localStorage already holds stale values', () => {
      localStorage.setItem('norosi_participant_id', 'P009');
      localStorage.setItem('norosi_experiment_condition', 'B');
      localStorage.setItem('norosi_experiment_order', '2');
      expect(getParticipantId()).toBeNull();
      expect(getExperimentCondition()).toBeNull();
      expect(getExperimentOrder()).toBeNull();
      expect(isResearchMode()).toBe(false);
    });

    it('setExperimentCondition does not persist', () => {
      setExperimentCondition('B');
      expect(localStorage.getItem('norosi_experiment_condition')).toBeNull();
    });
  });

  describe('staging host (gate open)', () => {
    beforeEach(() => mockEnabled.mockReturnValue(true));

    it('persists and reads pid/cond/order, isResearchMode true', () => {
      initParticipant('?pid=P001&cond=B&order=2');
      expect(getParticipantId()).toBe('P001');
      expect(getExperimentCondition()).toBe('B');
      expect(getExperimentOrder()).toBe(2);
      expect(isResearchMode()).toBe(true);
    });

    it('setExperimentCondition persists', () => {
      setExperimentCondition('A');
      expect(getExperimentCondition()).toBe('A');
    });
  });
});
