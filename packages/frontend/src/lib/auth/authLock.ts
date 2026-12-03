'use client';

/**
 * Origin-wide serialization for auth session mutations (PR1B-AUTH slice C1).
 *
 * `runExclusiveAuth` serializes verify/logout mutations for the entire origin when Web Locks
 * is available. The fallback deliberately promises only same-tab ordering.
 *
 * Operation ordering is the authority: an explicit logout requested after a verify must run
 * after it and delete that session. A tab-local "generation" cannot identify mutations from
 * another tab and used to make an explicit queued logout silently skip its server mutation.
 */

import { invalidateAuthStatus } from './authStatusClient';
import { clearAuthMeta } from './authHint';

const AUTH_LOCK_NAME = 'norosi-auth';
const AUTH_LOGOUT_TIMEOUT_MS = 8_000;
const AUTH_LOCK_WAIT_TIMEOUT_MS = 30_000;

// In-memory fallback for environments without the Web Locks API (SSR / Safari < 15.4). It
// serializes within the tab only; Web Locks (when present) serializes across tabs of the
// origin too, which also covers the logout/verify race between tabs.
let fallbackChain: Promise<unknown> = Promise.resolve();

/** True only when the browser can coordinate the auth lock across same-origin tabs/workers. */
export function hasOriginWideAuthLock(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
}

function lockWaitTimeoutError(): Error {
  const error = new Error('Timed out waiting for the authentication lock');
  error.name = 'AbortError';
  return error;
}

/**
 * Run `fn` under the origin-wide exclusive auth lock so authenticate() and logout() never
 * interleave. Uses the Web Locks API when available; otherwise a per-tab promise chain.
 */
export function runExclusiveAuth<T>(fn: () => Promise<T>): Promise<T> {
  const lockManager = hasOriginWideAuthLock() ? navigator.locks : undefined;

  if (lockManager) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => controller.abort(lockWaitTimeoutError()),
      AUTH_LOCK_WAIT_TIMEOUT_MS,
    );
    const clearWaitTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    return lockManager
      .request(AUTH_LOCK_NAME, { mode: 'exclusive', signal: controller.signal }, async () => {
        // Once granted, the Web Locks specification ignores the request's AbortSignal.
        // The mutation itself owns a separate network/body timeout.
        clearWaitTimer();
        return fn();
      })
      .finally(clearWaitTimer) as Promise<T>;
  }

  let timedOut = false;
  let rejectWait!: (reason: Error) => void;
  const waitTimeout = new Promise<never>((_resolve, reject) => {
    rejectWait = reject;
  });
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    timedOut = true;
    rejectWait(lockWaitTimeoutError());
  }, AUTH_LOCK_WAIT_TIMEOUT_MS);
  const clearWaitTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const execute = async () => {
    if (timedOut) throw lockWaitTimeoutError();
    clearWaitTimer();
    return fn();
  };
  const run = fallbackChain.then(execute, execute);
  // Keep the chain alive regardless of fn's outcome so one failure can't wedge it.
  fallbackChain = run.then(
    () => undefined,
    () => undefined,
  );
  return Promise.race([run, waitTimeout]).finally(clearWaitTimer);
}

export interface AuthSessionClearResult {
  /** True only when the logout route returned a response that confirms cookie deletion. */
  confirmed: boolean;
}

interface ClearAuthSessionOptions {
  /**
   * Shared localStorage may only be removed when the caller has origin-wide ordering.
   * A per-tab fallback cannot exclude a newer verify in another tab.
   */
  clearSharedHint?: boolean;
}

/**
 * Clear the server session and this tab's status cache while the caller ALREADY owns the auth
 * lock. The shared display hint is also removed unless the caller explicitly lacks origin-wide
 * ordering.
 *
 * This is exported only for AuthProvider's stale-success cleanup. Calling it without
 * `runExclusiveAuth` would forfeit verify/logout ordering.
 */
export async function clearAuthSessionWithinLock(
  options: ClearAuthSessionOptions = {},
): Promise<AuthSessionClearResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_LOGOUT_TIMEOUT_MS);
  let confirmed = false;
  try {
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        signal: controller.signal,
      });
      // Only a 2xx confirms the origin route ran and issued the cookie-deletion Set-Cookie. A
      // non-2xx (429 rate-limit, 5xx) can originate from a CDN/edge BEFORE the route executes,
      // where no Set-Cookie is guaranteed — the client cannot tell that apart from our own
      // route's 429, so it must NOT report a confirmed sign-out. Conservative: unconfirmed.
      confirmed = response.ok;
    } catch {
      // Best-effort: local state must still be cleared and the lock must eventually release.
    }
  } finally {
    clearTimeout(timer);
  }
  if (options.clearSharedHint !== false) clearAuthMeta();
  invalidateAuthStatus();
  return { confirmed };
}

/**
 * Explicit user logout. It always executes once it reaches the lock: Web-Lock queue order
 * implements "the later requested mutation wins" and cannot be replaced with tab-local stale
 * cancellation. In the per-tab fallback the server request still runs, but shared localStorage
 * is preserved because another tab may concurrently publish a newer session hint.
 */
export async function logoutSession(): Promise<AuthSessionClearResult> {
  const originWide = hasOriginWideAuthLock();
  try {
    return await runExclusiveAuth(() =>
      clearAuthSessionWithinLock({ clearSharedHint: originWide }),
    );
  } catch {
    // Lock acquisition can time out or the platform API can reject. Preserve local safety,
    // but report that server cookie deletion was not confirmed.
    invalidateAuthStatus();
    return { confirmed: false };
  }
}
