'use client';

/**
 * useExperimentCondition — the single consumer-facing hook for the A/B/C experiment.
 * Issue #169.
 *
 * Returns the resolved condition + derived flags. Key properties:
 * - SSR/first render = `{ isResolved: false, condition: null }` → full app (C) → no
 *   hydration mismatch. The real condition is resolved once in a client effect, so on
 *   staging the view "flips" after mount (one frame); on production the gate keeps it null.
 * - `isResolved` lets callers that are HARMFUL before resolution (wallet reconnect,
 *   reference fetches, `network_view` timing) wait until the condition is known.
 * - `referencesFetchEnabled = isResolved && showReferenceVisualization` — use this to gate
 *   reference *fetches/dispatches* (not the display gate, which may default to C).
 */
import { useEffect, useState } from 'react';
import { isExperimentEnabled } from './experimentGate';
import {
  deriveFlags,
  normalizeCondition,
  readRawCondition,
  type ExperimentCondition,
  type ExperimentFlags,
} from './readCondition';

export interface UseExperimentConditionResult extends ExperimentFlags {
  /** True once the client effect has resolved the condition (false during SSR/first render). */
  isResolved: boolean;
  condition: ExperimentCondition | null;
  /** Gate for reference fetches/dispatches: resolved AND reference visualization on. */
  referencesFetchEnabled: boolean;
}

export function useExperimentCondition(): UseExperimentConditionResult {
  const [state, setState] = useState<{
    isResolved: boolean;
    condition: ExperimentCondition | null;
  }>({ isResolved: false, condition: null });

  useEffect(() => {
    const condition = isExperimentEnabled() ? normalizeCondition(readRawCondition()) : null;
    setState({ isResolved: true, condition });
  }, []);

  const flags = deriveFlags(state.condition);
  return {
    isResolved: state.isResolved,
    condition: state.condition,
    referencesFetchEnabled: state.isResolved && flags.showReferenceVisualization,
    ...flags,
  };
}
