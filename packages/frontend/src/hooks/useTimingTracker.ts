'use client';

import { useEffect, useRef } from 'react';
import { tracker } from '@/lib/analytics';
import type { NorosiEventMap } from '@/lib/analytics';

type TimedEvent = 'detail_view' | 'map_view' | 'ar_view' | 'network_view';

/**
 * Measures time spent on a view and sends a duration event on unmount.
 *
 * Uses useRef for timer state to avoid re-renders and stale closures
 * in React 19 cleanup functions.
 *
 * @param eventName - The analytics event to fire (must have duration_sec param)
 * @param params - Additional parameters to include in the event (updated via ref)
 *
 * @example
 * // In ItemDetailPage:
 * useTimingTracker('detail_view', { token_id: tokenId, tree_id: treeId });
 */
export function useTimingTracker<K extends TimedEvent>(
  eventName: K,
  params?: Omit<NorosiEventMap[K], 'duration_sec'>,
  options?: {
    /**
     * When false, the timer never starts and no event fires. Reactive: a false→true
     * transition starts the timer (e.g. once an experiment condition resolves). Defaults
     * to true. (Experiment #169: history `network_view` is suppressed in conditions A/B.)
     */
    enabled?: boolean;
  },
) {
  const enabled = options?.enabled ?? true;
  const startTimeRef = useRef<number | null>(null);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    if (!enabled) return;
    startTimeRef.current = performance.now();

    return () => {
      if (startTimeRef.current !== null) {
        const durationMs = performance.now() - startTimeRef.current;
        const duration_sec = Math.round(durationMs / 100) / 10;

        // Only report if user spent at least 0.5 seconds
        if (duration_sec >= 0.5) {
          tracker.track(eventName, {
            duration_sec,
            ...paramsRef.current,
          } as NorosiEventMap[K]);
        }
        startTimeRef.current = null; // reset so an enabled-toggle re-run can't double-fire
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]); // start/stop on enabled transitions (mount/unmount when enabled stays true)
}
