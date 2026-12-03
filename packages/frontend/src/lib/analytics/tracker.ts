/**
 * Type-safe analytics tracking facade.
 *
 * Central entry point for all event tracking.
 * Provides compile-time type safety via NorosiEventMap.
 */

import type { NorosiEventMap } from './types';
import { pushToDataLayer } from './gtm';
import {
  initParticipant,
  getParticipantId,
  getExperimentCondition,
  getExperimentOrder,
  isResearchMode,
} from './participant';
import { normalizeCondition } from '@/lib/experiment/readCondition';
import {
  PRODUCTION_ANALYTICS_ORIGIN,
  isProductionAnalyticsHost,
  sanitizeProductionRoute,
  sanitizeReferrer,
  normalizeErrorType,
  normalizeWalletType,
  normalizeNetwork,
  normalizeMapErrorComponent,
} from './productionSanitizer';

const isDev = process.env.NODE_ENV === 'development';

// Throttle state for high-frequency events
const throttleTimers = new Map<string, number>();
const THROTTLE_MS = 1000;

/**
 * Production page-context state (Codex review on PR #320).
 *
 * Two SPA realities make "read window.location / document.referrer at event
 * time" wrong once the manual page_view is canonical:
 *  - `document.referrer` is document-level and never changes on
 *    history.pushState — after an external landing it would stick to that
 *    external origin for the whole tab, and after a direct landing it stays
 *    empty, so soft-navigation page_views would report stale attribution.
 *  - Timed events (detail_view / map_view / … from useTimingTracker) fire in
 *    effect CLEANUP during navigation, when window.location can already be
 *    the destination — the duration event would lose its real page class.
 *
 * So the route is captured ONCE per page_view and reused for every other
 * event until the next page_view. React runs the old page's cleanup before
 * the new page's effects, so cleanup-fired events still see the OLD route.
 * The referrer chain mirrors gtag.js: first page_view = sanitized
 * document.referrer; subsequent page_views = the previous route's template.
 */
let productionCurrentRoute: ReturnType<typeof sanitizeProductionRoute> | null = null;
let productionCurrentReferrer: string | null = null;

/** Test-only: reset the production page-context state between cases. */
export function __resetProductionPageState(): void {
  productionCurrentRoute = null;
  productionCurrentReferrer = null;
}

/**
 * Production per-event parameter allowlist (Issue #156 PR-B).
 *
 * On `norosi.xyz` / `www.norosi.xyz` ONLY, each event forwards exactly the
 * parameters listed here (data minimization — see productionSanitizer.ts);
 * `'suppress'` means the event is not pushed at all. Every other host keeps
 * the existing payload untouched.
 *
 * The mapped type forces a decision for EVERY event: adding a new event to
 * NorosiEventMap fails to compile until its production entry exists, and a
 * listed key must exist on that event's payload type.
 */
type ProductionEventAllowlist = {
  readonly [K in keyof NorosiEventMap]: readonly (keyof NorosiEventMap[K] & string)[] | 'suppress';
};

const PRODUCTION_EVENT_ALLOWLIST: ProductionEventAllowlist = {
  page_view: ['page_path'],
  wallet_connected: ['wallet_type', 'chain_id', 'network'],
  wallet_disconnected: ['chain_id'],
  mint_dialog_opened: ['mint_type', 'has_parent_ref'],
  mint_submitted: ['mint_type', 'color_index', 'has_reference', 'ref_choice_type'],
  mint_confirmed: ['mint_type', 'mint_latency_sec', 'color_index', 'generation'],
  mint_error: ['error_type', 'mint_type'],
  signal_posted: ['has_parent', 'parent_type'],
  mint_blocked_ar_popup: 'suppress', // no producer since #286
  detail_view: ['duration_sec'],
  map_view: ['duration_sec', 'viewport_zoom'],
  ar_view: ['duration_sec'],
  network_view: ['duration_sec', 'total_tokens'],
  submit_latency: ['duration_sec', 'mint_type'],
  ref_choice: ['ref_type'],
  view_mode_changed: ['from_mode', 'to_mode', 'ar_engine'],
  nft_selected_on_map: [], // count-only: the interaction matters, the token identity does not
  map_error: ['component'],
  auth_failed: ['step'],
  norosi_config: 'suppress',
  user_state_update: 'suppress',
};

/**
 * Track a NOROSI analytics event with type-safe parameters.
 *
 * @example
 * tracker.track('mint_confirmed', {
 *   mint_type: 'new',
 *   token_id: '123',
 *   tx_hash: '0xabc',
 *   mint_latency_sec: 5.2,
 *   color_index: 3,
 *   tree_id: 'tree_1',
 *   generation: 2,
 * });
 */
function track<K extends keyof NorosiEventMap>(eventName: K, params: NorosiEventMap[K]): void {
  // SSR contract: analytics is a browser-only side effect — return before any
  // payload construction or sanitizer work (pushToDataLayer guards too, but
  // the production branch below reads window.location).
  if (typeof window === 'undefined') return;

  // Build the enriched payload FIRST — the existing enrichment must run
  // unchanged for every non-production host (Issue #156 PR-B).
  const enrichedParams: Record<string, unknown> = {
    event: eventName,
    ...params,
  };

  // Auto-enrich with research participant data
  if (isResearchMode()) {
    const pid = getParticipantId();
    if (pid) enrichedParams.participant_id = pid;
    // Normalize to 'A' | 'B' | 'C'; invalid/missing → 'C' to mirror the UI's effective
    // condition (deriveFlags treats null as C). Keeps GA4 / BigQuery condition grouping
    // clean — e.g. `?cond=a` and a missing `cond` both map to what the participant
    // actually experienced, instead of leaking `a` / nothing into the dataset.
    enrichedParams.experiment_condition = normalizeCondition(getExperimentCondition()) ?? 'C';
    // Counterbalance slot (number → GA4 int_value, matching the analysis join key).
    const order = getExperimentOrder();
    if (order !== null) enrichedParams.order_position = order;
  }

  if (isDev) {
    // eslint-disable-next-line no-console
    console.log('[Analytics]', eventName, enrichedParams);
  }

  // Every non-production host keeps the current behavior, untouched.
  if (!isProductionAnalyticsHost(window.location.hostname)) {
    pushToDataLayer(enrichedParams);
    return;
  }

  // ---- Production transform (norosi.xyz / www.norosi.xyz only) ----
  const rule = PRODUCTION_EVENT_ALLOWLIST[eventName];
  if (rule === 'suppress') return; // nothing pushed — not even a count-only event

  // Page context (see productionCurrentRoute doc): page_view captures the
  // route + referrer for the page; every other event reuses the captured
  // values so cleanup-fired timed events keep their real page class and the
  // referrer chain reflects the sanitized previous route, not the stale
  // document.referrer. Events before the first page_view fall back to a
  // fresh read (bootstrap edge case).
  let safeRoute: ReturnType<typeof sanitizeProductionRoute>;
  if (eventName === 'page_view') {
    safeRoute = sanitizeProductionRoute(window.location.pathname);
    productionCurrentReferrer = productionCurrentRoute
      ? `${PRODUCTION_ANALYTICS_ORIGIN}${productionCurrentRoute.pagePath}`
      : sanitizeReferrer(document.referrer);
    productionCurrentRoute = safeRoute;
  } else {
    safeRoute = productionCurrentRoute ?? sanitizeProductionRoute(window.location.pathname);
  }
  const pageReferrer = productionCurrentReferrer ?? sanitizeReferrer(document.referrer);

  // Keep only the allowlisted parameters for this event.
  const eventParams: Record<string, unknown> = {};
  for (const key of rule) {
    if (key in (params as Record<string, unknown>)) {
      eventParams[key] = (params as Record<string, unknown>)[key];
    }
  }

  // Value normalization: allowlisted keys must not smuggle free text either.
  if ('wallet_type' in eventParams) {
    eventParams.wallet_type = normalizeWalletType(eventParams.wallet_type);
  }
  if ('network' in eventParams) eventParams.network = normalizeNetwork(eventParams.network);
  if ('error_type' in eventParams) {
    eventParams.error_type = normalizeErrorType(eventParams.error_type);
  }
  if (eventName === 'map_error' && 'component' in eventParams) {
    eventParams.component = normalizeMapErrorComponent(eventParams.component);
  }

  // page_view: the caller's raw pathname must never survive.
  if (eventName === 'page_view') eventParams.page_path = safeRoute.pagePath;

  // GA4 attaches page context to EVERY event, so every event carries the
  // sanitized context; the canonical origin never leaks the real host either.
  pushToDataLayer({
    event: eventName,
    ...eventParams,
    page_location: `${PRODUCTION_ANALYTICS_ORIGIN}${safeRoute.pagePath}`,
    page_title: safeRoute.pageTitle,
    page_referrer: pageReferrer,
  });
}

/**
 * Track with throttling for high-frequency events (e.g., map viewport changes).
 * Only fires once per THROTTLE_MS interval per event name.
 */
function trackThrottled<K extends keyof NorosiEventMap>(
  eventName: K,
  params: NorosiEventMap[K],
): void {
  const now = Date.now();
  const lastFired = throttleTimers.get(eventName) ?? 0;

  if (now - lastFired < THROTTLE_MS) return;

  throttleTimers.set(eventName, now);
  track(eventName, params);
}

/**
 * Initialize the analytics tracker.
 * Call once on app mount (client-side).
 */
function initialize(): void {
  initParticipant();
}

export const tracker = {
  track,
  trackThrottled,
  initialize,
} as const;
