/**
 * Low-level dataLayer push wrapper.
 *
 * Bypasses @next/third-parties sendGTMEvent to avoid the timing bug
 * where currDataLayerName is undefined before GTM initialization.
 * See: https://github.com/vercel/next.js/discussions/66865
 *
 * Events pushed before GTM loads are queued in window.dataLayer
 * and processed once GTM initializes.
 */

// Keys our own previous push wrote. GTM's data model persists keys across pushes
// on the same page, so an optional param a later event omits (e.g.
// wallet_disconnected without chain_id, or mint_submitted without ref_choice_type)
// would otherwise resolve {{dlv.<param>}} to the PRIOR event's value and send
// stale analytics. We clear the keys the previous push set that this one omits.
let lastPushedKeys: string[] = [];

/** Test-only: reset the cross-push key tracking between cases. */
export function __resetDataLayerKeyTracking(): void {
  lastPushedKeys = [];
}

/**
 * Push an event/data object to the GTM dataLayer.
 * Safe to call during SSR (no-ops on server).
 * Safe to call before GTM script loads (events are queued).
 */
export function pushToDataLayer(data: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;

  window.dataLayer = window.dataLayer || [];

  // Null out keys from our previous push that this event omits, so each event
  // only carries its own params (no stale optional values bleed across events).
  const cleared: Record<string, unknown> = {};
  for (const key of lastPushedKeys) {
    if (!(key in data)) cleared[key] = undefined;
  }
  lastPushedKeys = Object.keys(data);

  window.dataLayer.push({
    ...cleared,
    ...data,
    event_timestamp: new Date().toISOString(),
  });
}
