import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { fetchSessionCutoff, selectSessionCutoffStatus } from '@/lib/slices/nftMapSlice';
import { isCutoffEnabled } from '@/lib/session/cutoffConfig';
import type { AppDispatch } from '@/lib/store';

/**
 * Issue #323 Phase 2 — bootstraps the global venue session cutoff.
 *
 * Called ONCE app-wide from `ClientLayout` (which wraps every route inside the Redux
 * Providers), so the cutoff is resolved regardless of route — including `/collection` etc.
 * where neither the map nor AR hooks mount but the global mint modals can still open. On
 * prod / non-Amoy (`!isCutoffEnabled()`) it is inert.
 *
 * Retry: fetch immediately from `idle`; on `error`, retry with capped exponential backoff
 * (1,2,4,8,15,30s + jitter) and then keep retrying every 30s while mounted — it NEVER stops
 * permanently, so a config outage that later recovers un-hides the map without a reload. The
 * thunk's `condition` dedupes concurrent in-flight fetches. Timers are cleared on unmount; a
 * ref guards against React StrictMode's double-invoke.
 */
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000] as const;
const MAX_JITTER_MS = 500;

export function useSessionCutoffBootstrap(): void {
  const dispatch = useDispatch<AppDispatch>();
  const status = useSelector(selectSessionCutoffStatus);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptRef = useRef(0);
  // Latest status for the focus/online accelerator listeners (stable-effect closure).
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    if (!isCutoffEnabled()) return;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    if (status === 'ready') {
      attemptRef.current = 0;
      clearTimer();
      return;
    }

    if (status === 'idle') {
      attemptRef.current = 0;
      void dispatch(fetchSessionCutoff());
      return clearTimer;
    }

    if (status === 'error') {
      clearTimer();
      const step = Math.min(attemptRef.current, BACKOFF_MS.length - 1);
      const delay = BACKOFF_MS[step] + Math.floor(Math.random() * MAX_JITTER_MS);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        attemptRef.current += 1;
        void dispatch(fetchSessionCutoff());
      }, delay);
      return clearTimer;
    }

    // status === 'loading' → wait for it to resolve; the fulfilled/rejected transition
    // re-runs this effect. Nothing to schedule.
    return clearTimer;
  }, [status, dispatch]);

  // Accelerator: on tab refocus / network recovery, retry immediately IF currently errored
  // (never when 'ready' — that would flash the map empty during the pending refetch).
  useEffect(() => {
    if (!isCutoffEnabled() || typeof window === 'undefined') return;
    const retryIfErrored = () => {
      if (statusRef.current === 'error') void dispatch(fetchSessionCutoff());
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') retryIfErrored();
    };
    window.addEventListener('online', retryIfErrored);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', retryIfErrored);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [dispatch]);
}
