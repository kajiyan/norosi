'use client';

import { useCallback } from 'react';
import { tracker } from '@/lib/analytics';
import type { NorosiEventMap } from '@/lib/analytics';

/**
 * React hook wrapping the analytics tracker.
 *
 * Provides a memoized `track` function that maintains a stable reference.
 */
export function useAnalytics() {
  const track = useCallback(
    <K extends keyof NorosiEventMap>(eventName: K, params: NorosiEventMap[K]) => {
      tracker.track(eventName, params);
    },
    [],
  );

  const trackThrottled = useCallback(
    <K extends keyof NorosiEventMap>(eventName: K, params: NorosiEventMap[K]) => {
      tracker.trackThrottled(eventName, params);
    },
    [],
  );

  return { track, trackThrottled } as const;
}
