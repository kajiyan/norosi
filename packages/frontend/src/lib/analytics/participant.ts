/**
 * Research participant management.
 *
 * Reads participant_id and experiment_condition from URL params
 * (?pid=P001&cond=C) and persists to localStorage.
 *
 * When active, all tracked events are automatically enriched
 * with participant_id and experiment_condition via tracker.ts.
 */

import { isExperimentEnabled } from '@/lib/experiment/experimentGate';

const STORAGE_KEY_PID = 'norosi_participant_id';
const STORAGE_KEY_COND = 'norosi_experiment_condition';
const STORAGE_KEY_ORDER = 'norosi_experiment_order';

let initialized = false;

// Safe localStorage wrappers — Safari/Firefox private browsing
// throws QuotaExceededError on setItem
function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeSetItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private browsing */
  }
}
function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* private browsing */
  }
}

/**
 * Initialize participant from URL search params.
 * Should be called once on app mount (client-side only).
 *
 * @param search - Override for `window.location.search` (used in tests).
 */
export function initParticipant(search?: string): void {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  // Issue #169: the experiment (pid/cond) is staging-only. On the production host we
  // persist nothing, so prod analytics is never tagged with experiment metadata.
  if (!isExperimentEnabled()) return;

  const params = new URLSearchParams(search ?? window.location.search);
  const pid = params.get('pid');
  const cond = params.get('cond');
  const order = params.get('order');

  // A research entry is keyed by `pid`. When it is present, treat the entry URL
  // as authoritative for the whole identity triple so a shared staging browser
  // can't carry a previous participant's condition / counterbalance slot into
  // the next session: write provided values and CLEAR omitted/empty ones.
  // (Codex P2 on PR #221: a stale `order`/`cond` left in localStorage would
  // otherwise be enriched onto the next participant's events, corrupting the
  // counterbalance join. Opening a fresh full URL is now a complete reset.)
  if (pid) {
    safeSetItem(STORAGE_KEY_PID, pid);
    if (cond) safeSetItem(STORAGE_KEY_COND, cond);
    else safeRemoveItem(STORAGE_KEY_COND);
    if (order) safeSetItem(STORAGE_KEY_ORDER, order);
    else safeRemoveItem(STORAGE_KEY_ORDER);
    return;
  }

  // No `pid` in the URL (e.g. a bare `?cond=` switch within an already-assigned
  // session): keep the additive behavior and never clear the existing pid.
  if (cond) safeSetItem(STORAGE_KEY_COND, cond);
  if (order) safeSetItem(STORAGE_KEY_ORDER, order);
}

/**
 * Persist the experiment condition (e.g. from the current URL `?cond=`). Staging-gated.
 * Issue #169.
 */
export function setExperimentCondition(raw: string): void {
  if (typeof window === 'undefined' || !isExperimentEnabled()) return;
  safeSetItem(STORAGE_KEY_COND, raw);
}

/**
 * Get the current participant ID, or null if not in research mode / not on a staging host.
 */
export function getParticipantId(): string | null {
  if (typeof window === 'undefined' || !isExperimentEnabled()) return null;
  return safeGetItem(STORAGE_KEY_PID);
}

/**
 * Get the current experiment condition (A, B, or C), or null. Read is gated to the
 * staging host so a stale localStorage value can never leak into production analytics.
 */
export function getExperimentCondition(): string | null {
  if (typeof window === 'undefined' || !isExperimentEnabled()) return null;
  return safeGetItem(STORAGE_KEY_COND);
}

/**
 * Get the counterbalance order position (`1` | `2` | `3`) for the current participant,
 * or null if unset / invalid / not on a staging host. Returned as a NUMBER so GA4 stores
 * it as an integer (`int_value`) — the analysis join keys on a numeric order_position.
 * Staging-gated like the other getters so a stale value can never leak into production.
 */
export function getExperimentOrder(): number | null {
  if (typeof window === 'undefined' || !isExperimentEnabled()) return null;
  const raw = safeGetItem(STORAGE_KEY_ORDER)?.trim();
  return raw === '1' || raw === '2' || raw === '3' ? Number(raw) : null;
}

/**
 * Check if the app is in research mode (participant ID is set).
 */
export function isResearchMode(): boolean {
  return getParticipantId() !== null;
}

/**
 * Clear participant data (e.g., after experiment ends).
 */
export function clearParticipant(): void {
  if (typeof window === 'undefined') return;
  safeRemoveItem(STORAGE_KEY_PID);
  safeRemoveItem(STORAGE_KEY_COND);
  safeRemoveItem(STORAGE_KEY_ORDER);
  initialized = false;
}
