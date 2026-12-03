/**
 * Experiment condition reading + flag derivation. Issue #169.
 *
 * Pure helpers (`normalizeCondition`, `deriveFlags`) plus a client-only reader
 * (`readRawCondition`). The reader prefers the current URL `?cond=` (and persists it),
 * falling back to the localStorage value owned by `participant.ts`. Persistence and the
 * localStorage read are gated to the staging host inside `participant.ts`.
 *
 * `useSearchParams` is intentionally avoided (it would force a Suspense boundary /
 * dynamic rendering); we read `window.location` directly, matching the codebase
 * convention in `participant.ts` / `usePageViewTracking`.
 */
import { getExperimentCondition, setExperimentCondition } from '@/lib/analytics/participant';
import { isExperimentEnabled } from './experimentGate';

export type ExperimentCondition = 'A' | 'B' | 'C';

export interface ExperimentFlags {
  /** Reference visualization (connections, prev/next, history, tree, ref metrics) — C only. */
  showReferenceVisualization: boolean;
  /** Render NFT wave graphics statically (colorIndex 13 / no animation) — A and B. */
  forceStaticGraphic: boolean;
  /** Disable wallet auto-reconnect + hide connect/mint affordances — A only. */
  disableWalletAutoConnect: boolean;
  /** Sign on-chain mint with colorIndex 13 (static NFT) — B only. */
  mintStaticColorIndex: boolean;
}

/** Normalize a raw `?cond=`/storage value to 'A'|'B'|'C'; anything else → null (= default C). */
export function normalizeCondition(raw: string | null | undefined): ExperimentCondition | null {
  if (!raw) return null;
  const up = raw.trim().toUpperCase();
  return up === 'A' || up === 'B' || up === 'C' ? (up as ExperimentCondition) : null;
}

export function deriveFlags(condition: ExperimentCondition | null): ExperimentFlags {
  return {
    // null (not in experiment) and C both = full app behavior.
    showReferenceVisualization: condition === null || condition === 'C',
    forceStaticGraphic: condition === 'A' || condition === 'B',
    disableWalletAutoConnect: condition === 'A',
    mintStaticColorIndex: condition === 'B',
  };
}

/**
 * Read the raw condition. Current URL `?cond=` wins (and is persisted via the
 * staging-gated setter), else the persisted localStorage value. Client-only —
 * returns null on the server. Call only when `isExperimentEnabled()` (the hook does).
 *
 * @param persistUrl When false, the URL `?cond=` is NOT written to localStorage — used
 *   when reading during render (e.g. `isReconnectDisabledByExperiment` below) so the
 *   read is side-effect free. Defaults to true (the hook persists for cross-nav stickiness).
 */
export function readRawCondition({ persistUrl = true }: { persistUrl?: boolean } = {}):
  | string
  | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get('cond');
  if (fromUrl) {
    if (persistUrl) setExperimentCondition(fromUrl); // persists only on the staging host
    return fromUrl;
  }
  // A pid-bearing entry URL is authoritative for the condition (Codex P2 on
  // PR #221). When it carries `pid` but NO `cond`, ignore any stale stored
  // `cond` from a previous participant on a shared staging browser: return null
  // (→ default C) so the UI / wallet gates resolve the SAME effective condition
  // that analytics will after `initParticipant` clears the stored value. Without
  // this, a child effect/render could snapshot the old A/B/C before the parent
  // `AnalyticsBootstrap` effect runs, leaving UI and analytics disagreeing.
  // Intra-session navigations drop the query string (no `pid`), so the stored
  // cond stays sticky as designed.
  if (url.searchParams.get('pid')) return null;
  return getExperimentCondition();
}

/**
 * Whether wagmi's native `reconnectOnMount` should be DISABLED — i.e. the current load is
 * experiment condition A on a staging host. Synchronous + side-effect free, safe to call
 * during render (e.g. in `providers.tsx`). Issue #171.
 *
 * Returns false (→ keep wagmi's native reconnect) on the server, on production / non-staging
 * hosts, and on any error — so this can NEVER break wallet reconnect for normal users.
 */
export function isReconnectDisabledByExperiment(): boolean {
  try {
    if (typeof window === 'undefined') return false; // SSR
    if (!isExperimentEnabled()) return false; // production / non-staging hard-deny
    return normalizeCondition(readRawCondition({ persistUrl: false })) === 'A';
  } catch {
    return false; // safe default: never disable native reconnect for normal users
  }
}
