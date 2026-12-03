'use client';

import { useEffect } from 'react';
import { useAppDispatch } from '@/lib/hooks';
import { removeExpiredSignals } from '@/lib/slices/signalSlice';

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Periodically removes expired signals from Redux state.
 * Should be mounted once in a persistent layout component (e.g. ClientLayout).
 */
export function useSignalCleanup() {
  const dispatch = useAppDispatch();

  useEffect(() => {
    const id = setInterval(() => {
      dispatch(removeExpiredSignals());
    }, CLEANUP_INTERVAL_MS);

    return () => clearInterval(id);
  }, [dispatch]);
}
