'use client';

/**
 * Single client auth authority (PR1B-AUTH slice C1).
 *
 * Replaces the three independent `useSiweAuth` instances (each with its own state, 5-minute
 * expiry interval, and toasts) with ONE shared context. This kills the post-Close re-mint
 * prompt loop and the duplicate "session expired" toasts. `authenticate()` and `logout()` are
 * serialized via the Web-Locks auth lock (see lib/auth/authLock), while wallet/operation fences
 * prevent an old signing flow from publishing state after a switch, disconnect, or logout.
 *
 * The server `/api/auth/status` (via authStatusClient, slice B2) remains the authority; the
 * `norosi_auth_meta` hint is a display optimization used for optimistic hydrate + the expiry
 * heuristic. Cross-tab BroadcastChannel sync is deferred to slice C2 (Web Locks already
 * serializes logout/verify across tabs of the origin).
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useSignMessage } from 'wagmi';
import { useToast } from '@/components/ui/Toast';
import { parseClientFailure, type RetryableHttpClientFailure } from '@/lib/api/retryIssue';
import { createSiweMessage } from '@/lib/auth/siweMessage';
import {
  getFreshAuthStatus,
  seedAuthenticated,
  invalidateAuthStatus,
  deriveLocalExpiry,
  type AuthStatusResult,
} from '@/lib/auth/authStatusClient';
import {
  clearAuthSessionWithinLock,
  hasOriginWideAuthLock,
  runExclusiveAuth,
  logoutSession,
} from '@/lib/auth/authLock';
import {
  AUTH_SESSION_INVALIDATED_EVENT,
  getAuthAddress,
  getAuthMetaExpiry,
  writeAuthMeta,
} from '@/lib/auth/authHint';
import {
  advanceAuthSessionGeneration,
  beginAuthSessionTransition,
  finishAuthSessionTransition,
} from '@/lib/auth/authSessionFence';
import {
  beginMetaMaskRequest,
  dismissMetaMaskHandoff,
  retryMetaMaskHandoff,
} from '@/lib/wallet/metaMaskHandoff';

type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated' | 'temporarily_unavailable';

interface AuthContextValue {
  status: AuthStatus;
  isAuthenticated: boolean;
  address: string | null;
  isAuthenticating: boolean;
  error: string | null;
  retryIssue: RetryableHttpClientFailure | null;
  authenticate: () => Promise<boolean>;
  /**
   * The user leaves the form while a SIWE attempt is pending (the mobile deep link to
   * MetaMask was dropped). Releases the waiting `authenticate()` callers with false NOW.
   * Before the wallet was asked (nonce still in flight) the attempt is abandoned; once the
   * prompt exists it is kept: it stays answerable, a later signature signs the user in, and
   * the next `authenticate()` for this wallet waits on the same request instead of stacking
   * a second prompt (a request older than the nonce TTL is replaced instead).
   */
  cancelAuthentication: () => void;
  logout: () => Promise<void>;
  needsAuth: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const FOCUS_RECHECK_MS = 30_000;
const EXPIRY_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const AUTH_REQUEST_TIMEOUT_MS = 15_000;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

class AuthRetryIssueError extends Error {
  constructor(readonly retryIssue: RetryableHttpClientFailure) {
    super(retryIssue.message);
    this.name = 'AuthRetryIssueError';
  }
}

function sameAddress(a: string | undefined | null, b: string | undefined | null): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

async function withAuthRequestTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
  try {
    // The timer remains active through response-body consumption performed by `operation`.
    return await operation(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Key of the failure toast's copy under Errors.auth.failed: a client-side step, or the
 * /api/auth/verify `code` when it has its own sentence (docs/i18n.md).
 */
type AuthFailureReason = 'default' | 'timeout' | 'nonceFetch' | 'NONCE_EXPIRED' | 'INTERNAL_ERROR';

/** A failure whose toast copy is picked by `reason`; its English message is the toast's detail. */
class AuthFailureError extends Error {
  constructor(
    message: string,
    readonly reason: AuthFailureReason,
  ) {
    super(message);
    this.name = 'AuthFailureError';
  }
}

/**
 * The English message (the en toast's detail, also stored in AuthContext.error) and the copy
 * key. Raw wallet/library text reaches only the English toast; other locales show their own
 * sentence. The retry-gate path does not come here: it stores the translated retry copy.
 */
function describeAuthError(error: unknown): { message: string; reason: AuthFailureReason } {
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'AbortError'
  ) {
    return { message: 'Authentication request timed out', reason: 'timeout' };
  }
  if (error instanceof AuthFailureError) return { message: error.message, reason: error.reason };
  if (error instanceof SyntaxError) return { message: 'Authentication failed', reason: 'default' };
  return {
    message: error instanceof Error ? error.message : 'Authentication failed',
    reason: 'default',
  };
}

interface AuthAttempt {
  id: number;
  address: string;
  epoch: number;
  transitionId: number;
  /** The attempt itself: nonce → wallet signature → verify. It outlives a released waiter. */
  settled: Promise<boolean>;
  /** One per caller waiting on `settled`; each resolves that caller's promise with false. */
  releases: Set<() => void>;
  /** True from the moment the wallet is asked to sign: the prompt now exists in the wallet. */
  signing: boolean;
  /** MetaMask handoff token of the signature request (beginMetaMaskRequest); null before signing. */
  handoff: number | null;
  /** When the nonce was requested: past the nonce TTL the attempt can no longer verify. */
  startedAt: number;
}

/**
 * How long a parked SIWE attempt (the user left the form, the wallet prompt is still
 * pending) may be reused by the next authenticate() for the same wallet. Equal to the
 * server's nonce TTL (lib/auth/hmacNonce.ts, server-only), after which its signature would
 * be rejected anyway, so a fresh request is the only way forward.
 */
const PENDING_ATTEMPT_MAX_AGE_MS = 5 * 60 * 1000;

/** A promise for one caller: ends with the attempt, or earlier (false) when the caller is released. */
function waitOn(attempt: AuthAttempt): Promise<boolean> {
  let release = () => {};
  const released = new Promise<boolean>((resolve) => {
    release = () => resolve(false);
  });
  attempt.releases.add(release);
  return Promise.race([attempt.settled, released]);
}

/** Resolve every caller currently waiting on the attempt with false. */
function releaseWaiters(attempt: AuthAttempt): void {
  for (const release of attempt.releases) release();
  attempt.releases.clear();
}

interface LogoutAttempt {
  id: number;
  epoch: number;
  transitionId: number;
  promise: Promise<void>;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { addToast } = useToast();
  const t = useTranslations('Errors');

  const [status, setStatus] = useState<AuthStatus>('checking');
  const [authedAddress, setAuthedAddress] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryIssue, setRetryIssue] = useState<RetryableHttpClientFailure | null>(null);

  // The verified session expiry (epoch ms), kept in memory so the expiry check stays correct
  // even when the localStorage hint could not be written (storage disabled).
  const sessionExpiresAtRef = useRef<number | null>(null);
  const lastCheckAtRef = useRef<number>(0);
  // Bumped by an explicit authenticate/logout so an in-flight background reconcile cannot
  // clobber the fresh result of a user action that completed while its fetch was pending.
  const actionEpochRef = useRef(0);
  // Latest connected address for the focus listener / async reconcile (avoids stale closures).
  const addressRef = useRef<string | undefined>(address);
  const isConnectedRef = useRef(isConnected);
  const authedAddressRef = useRef<string | null>(null);
  // True only after a server status verdict or this tab's successful verify. A localStorage
  // hint may render optimistically, but must never suppress a real SIWE attempt.
  const authoritativeAuthRef = useRef(false);
  const walletKey = isConnected && address ? address.toLowerCase() : null;
  const walletKeyRef = useRef<string | null>(walletKey);
  const nextAuthAttemptIdRef = useRef(0);
  const activeAuthAttemptRef = useRef<AuthAttempt | null>(null);
  const pendingExplicitLogoutRef = useRef(false);
  const nextLogoutAttemptIdRef = useRef(0);
  const activeLogoutRef = useRef<LogoutAttempt | null>(null);
  // The ref is the synchronous hard gate; state is only its React/UI projection.
  const retryIssueRef = useRef<RetryableHttpClientFailure | null>(null);
  addressRef.current = address;
  isConnectedRef.current = isConnected;

  const commitRetryIssue = useCallback((issue: RetryableHttpClientFailure | null) => {
    if (
      issue !== null &&
      retryIssueRef.current !== null &&
      retryIssueRef.current.retry.retryAtClientMs > issue.retry.retryAtClientMs
    ) {
      return;
    }
    retryIssueRef.current = issue;
    setRetryIssue(issue);
  }, []);

  const resetLocalAuth = useCallback(
    (nextStatus: Extract<AuthStatus, 'unauthenticated' | 'temporarily_unavailable'>) => {
      sessionExpiresAtRef.current = null;
      authedAddressRef.current = null;
      authoritativeAuthRef.current = false;
      setStatus(nextStatus);
      setAuthedAddress(null);
      setError(null);
    },
    [],
  );

  const cancelActiveAuthAttempt = useCallback(() => {
    const active = activeAuthAttemptRef.current;
    if (!active) return;
    // Finish immediately even if a wallet-sign prompt cannot itself be aborted. Its eventual
    // finally block is idempotent and cannot interfere with a newer transition.
    finishAuthSessionTransition(active.transitionId);
    activeAuthAttemptRef.current = null;
    // Release whoever awaits this attempt now, with false — on EVERY invalidation (wallet
    // change, expiry, logout, a superseding authenticate), because the wallet may never
    // answer a prompt the browser dropped. The late answer is fenced by isCurrent(). The
    // "Open MetaMask" card for that request (and only that one) is stale too.
    releaseWaiters(active);
    if (active.handoff !== null) dismissMetaMaskHandoff(active.handoff);
  }, []);

  // A wallet signature promise is controlled by the external wallet and may never settle.
  // Do not leave a module-wide transition fence active forever if this Provider unmounts.
  useEffect(() => () => cancelActiveAuthAttempt(), [cancelActiveAuthAttempt]);

  const applyStatus = useCallback(
    (result: AuthStatusResult, connected: string | undefined) => {
      if (result.state === 'authenticated') {
        // The authoritative session must belong to the currently connected wallet.
        if (sameAddress(result.address, connected)) {
          if (!sameAddress(authedAddressRef.current, result.address)) {
            // This tab has adopted an authenticated session for a DIFFERENT address than it was
            // showing (often one established by another tab). Rejections from operations started
            // against the previous session must not invalidate that newly adopted authority.
            //
            // Do NOT advance when merely promoting an optimistic hint to authoritative for the
            // SAME address: that is the same session an in-flight mint is using, so advancing
            // here would make its genuine signature 401 look stale (it captured the generation
            // before this adoption via the same deduplicated status promise) and silently
            // cancel the re-auth prompt.
            advanceAuthSessionGeneration();
          }
          if (typeof result.expiresAt === 'number') sessionExpiresAtRef.current = result.expiresAt;
          authedAddressRef.current = result.address ?? null;
          authoritativeAuthRef.current = true;
          setStatus('authenticated');
          setAuthedAddress(result.address ?? null);
          setError(null);
        } else {
          resetLocalAuth('unauthenticated');
        }
      } else if (result.state === 'unauthenticated') {
        resetLocalAuth('unauthenticated');
      } else {
        // temporarily_unavailable may HOLD only a still-unexpired session for this exact wallet.
        // A stale A-session must never be held after the connected wallet changes to B.
        const expiry = sessionExpiresAtRef.current;
        const canHold =
          sameAddress(authedAddressRef.current, connected) &&
          (expiry === null || Date.now() < expiry);
        if (canHold) {
          setStatus('authenticated');
        } else {
          resetLocalAuth('temporarily_unavailable');
        }
      }
    },
    [resetLocalAuth],
  );

  const reconcile = useCallback(
    async (maxAgeMs?: number) => {
      const epoch = actionEpochRef.current;
      lastCheckAtRef.current = Date.now();
      const result = await getFreshAuthStatus(maxAgeMs);
      // Drop the result if an authenticate/logout committed a newer state during the fetch.
      // Also suppress a verdict obtained while a mutation is still active: a focus recheck can
      // otherwise republish the pre-logout cookie before /logout returns, or the pre-verify
      // cookie while a wallet signature is pending.
      if (
        actionEpochRef.current !== epoch ||
        pendingExplicitLogoutRef.current ||
        activeAuthAttemptRef.current !== null
      ) {
        return;
      }
      applyStatus(result, addressRef.current);
    },
    [applyStatus],
  );

  // Mount + wallet identity change: immediately key local state to the new wallet, then
  // reconcile. A changed wallet also invalidates any pending auth attempt and cached status.
  useEffect(() => {
    const walletChanged = walletKeyRef.current !== walletKey;
    if (walletChanged) {
      walletKeyRef.current = walletKey;
      actionEpochRef.current += 1;
      advanceAuthSessionGeneration();
      cancelActiveAuthAttempt();
      setIsAuthenticating(false);
      invalidateAuthStatus();
    }

    if (!isConnected || !address) {
      resetLocalAuth('unauthenticated');
      return;
    }

    const hinted = getAuthAddress();
    if (sameAddress(hinted, address)) {
      sessionExpiresAtRef.current = getAuthMetaExpiry();
      authedAddressRef.current = hinted;
      authoritativeAuthRef.current = false;
      setStatus('authenticated');
      setAuthedAddress(hinted);
      setError(null);
    } else {
      resetLocalAuth('unauthenticated');
    }
    void reconcile(walletChanged ? 0 : undefined);
  }, [address, isConnected, walletKey, reconcile, resetLocalAuth, cancelActiveAuthAttempt]);

  // Server-authoritative failures discovered outside the Provider (notably a signature 401
  // in useMintingLogic) must update this single React authority immediately. Otherwise closing
  // and reopening the mint dialog can keep skipping SIWE with stale `authenticated` state.
  useEffect(() => {
    const onInvalidated = () => {
      actionEpochRef.current += 1;
      cancelActiveAuthAttempt();
      setIsAuthenticating(false);
      resetLocalAuth('unauthenticated');
    };
    window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, onInvalidated);
    return () => window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, onInvalidated);
  }, [resetLocalAuth, cancelActiveAuthAttempt]);

  // Re-check on focus, but only if the last authoritative check is older than the window.
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastCheckAtRef.current >= FOCUS_RECHECK_MS) void reconcile();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reconcile]);

  // A SINGLE session-expiry interval (replaces the three per-instance ones → one toast). Prefer
  // this instance's verified in-memory expiry over the untrusted hint; a missing expiry is not
  // "expired" (storage may be unavailable), and the signature 401 remains the backstop.
  useEffect(() => {
    if (status !== 'authenticated') return;
    const check = () => {
      const effectiveExpiry = sessionExpiresAtRef.current ?? getAuthMetaExpiry();
      if (effectiveExpiry !== null && Date.now() >= effectiveExpiry) {
        actionEpochRef.current += 1;
        advanceAuthSessionGeneration();
        cancelActiveAuthAttempt();
        setIsAuthenticating(false);
        resetLocalAuth('unauthenticated');
        invalidateAuthStatus();
        addToast({ type: 'warning', message: t('auth.sessionExpired'), duration: 8000 });
      }
    };
    const interval = setInterval(check, EXPIRY_CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [status, addToast, t, resetLocalAuth, cancelActiveAuthAttempt]);

  const authenticate = useCallback((): Promise<boolean> => {
    const startAddress = addressRef.current;
    if (!startAddress || !isConnectedRef.current) {
      addToast({ type: 'error', message: t('wallet.connectFirst') });
      return Promise.resolve(false);
    }

    const normalizedAddress = startAddress.toLowerCase();
    const currentExpiry = sessionExpiresAtRef.current;
    if (
      sameAddress(authedAddressRef.current, startAddress) &&
      authoritativeAuthRef.current &&
      (currentExpiry === null || Date.now() < currentExpiry)
    ) {
      // Public authenticate is idempotent for the Provider's current wallet/session. Besides
      // avoiding needless wallet prompts and rate-limit use, this removes an ambiguous
      // "reauth failed while an old-session 401 arrived" transition.
      return Promise.resolve(true);
    }

    const currentEpoch = actionEpochRef.current;
    const existing = activeAuthAttemptRef.current;
    if (existing && existing.address === normalizedAddress && existing.epoch === currentEpoch) {
      // The same request (a parked one included): wait on it rather than stacking a second
      // wallet prompt, and use this user tap to bring the wallet forward for it again. Past
      // the nonce TTL it cannot succeed, so replace it instead.
      if (Date.now() - existing.startedAt < PENDING_ATTEMPT_MAX_AGE_MS) {
        if (existing.handoff !== null) retryMetaMaskHandoff(existing.handoff);
        return waitOn(existing);
      }
      cancelActiveAuthAttempt();
    }

    const currentRetryIssue = retryIssueRef.current;
    if (currentRetryIssue) {
      // Equality is intentionally allowed: retryAtClientMs is the first permitted instant.
      if (Date.now() < currentRetryIssue.retry.retryAtClientMs) {
        return Promise.resolve(false);
      }
      // Reaching the deadline alone does nothing. Only this explicit authenticate() consumes
      // the gate, and the normal flow below always begins from a fresh nonce.
      commitRetryIssue(null);
    }

    // A new authenticate intent supersedes a pending reconcile/logout completion and fences
    // delayed 401s from operations that started against the previous session.
    cancelActiveAuthAttempt();
    const startEpoch = ++actionEpochRef.current;
    const transitionId = beginAuthSessionTransition();
    const attemptId = ++nextAuthAttemptIdRef.current;
    setIsAuthenticating(true);
    setError(null);
    let terminalFailureEpoch: number | null = null;

    const isCurrent = () =>
      actionEpochRef.current === startEpoch &&
      activeAuthAttemptRef.current?.id === attemptId &&
      isConnectedRef.current &&
      sameAddress(addressRef.current, startAddress);

    const discardVerifySession = async (commitCurrentFailure: boolean) => {
      // With an origin-wide lock, no newer verify can interleave, so deleting the just-created
      // stale cookie is safe. A per-tab fallback cannot make that claim; preserve the server
      // cookie there and rely on wallet matching + the server mint gate (closed, never fail-open).
      // If an explicit logout invalidated this older attempt and is already queued behind its
      // verify, it owns the cleanup; do not spend a second /logout request (10/min/IP at shared
      // venues). A newer, current authenticate may itself be queued behind that logout, though,
      // and must still clean up its own malformed/ambiguous verify response.
      const cleanupOwnedByExplicitLogout = pendingExplicitLogoutRef.current && !isCurrent();
      if (!cleanupOwnedByExplicitLogout) {
        if (hasOriginWideAuthLock()) {
          await clearAuthSessionWithinLock();
        } else {
          invalidateAuthStatus();
        }
      }

      // For a current malformed/ambiguous success, commit the Provider to unauthenticated only
      // after cleanup. Re-check because wallet/logout can change while cleanup is awaiting I/O.
      if (commitCurrentFailure && isCurrent()) {
        resetLocalAuth('unauthenticated');
        terminalFailureEpoch = ++actionEpochRef.current;
      }
    };

    const attempt: AuthAttempt = {
      id: attemptId,
      address: normalizedAddress,
      epoch: startEpoch,
      transitionId,
      settled: Promise.resolve(false), // replaced right below, before anyone can wait on it
      releases: new Set(),
      signing: false,
      handoff: null,
      startedAt: Date.now(),
    };
    attempt.settled = (async (): Promise<boolean> => {
      try {
        // Nonce + wallet signing happen OUTSIDE the lock (signing can wait on the user); only
        // verify + seed are serialized against an explicit logout.
        const { response: nonceResponse, data: nonceData } = await withAuthRequestTimeout(
          async (signal) => {
            const response = await fetch('/api/auth/nonce', { signal });
            if (response.status === 429 || response.status === 503) {
              const failure = await parseClientFailure(response, {
                // Shown as-is by the mint error dialog, so it is the translated copy.
                fallbackMessage: t('retry.auth'),
                maxRetryAfterSeconds: 60,
                fallbackRetryAfterSeconds: 60,
              });
              if (failure.requiresManualRetry) {
                // Retry-After belongs to the route limiter, not the wallet/session generation.
                // Record it before stale-attempt handling so switching wallets cannot bypass an
                // already-observed IP-scoped gate.
                commitRetryIssue(failure);
                throw new AuthRetryIssueError(failure);
              }
              throw new AuthFailureError('Failed to get nonce', 'nonceFetch');
            }
            const data: unknown = await response.json();
            return { response, data };
          },
        );
        if (!nonceResponse.ok) throw new AuthFailureError('Failed to get nonce', 'nonceFetch');
        const nonce =
          typeof nonceData === 'object' &&
          nonceData !== null &&
          typeof (nonceData as { nonce?: unknown }).nonce === 'string'
            ? (nonceData as { nonce: string }).nonce
            : null;
        if (!nonce) throw new AuthFailureError('Failed to get nonce', 'nonceFetch');
        if (!isCurrent()) return false;

        const message = createSiweMessage(
          startAddress,
          window.location.host,
          nonce,
          window.location.origin,
        );
        // From here the prompt exists in the wallet: the SDK launch that follows belongs to
        // this attempt, and a cancel now parks the attempt instead of abandoning it.
        attempt.signing = true;
        attempt.handoff = beginMetaMaskRequest();
        const signature = await signMessageAsync({ message });
        if (!isCurrent()) return false;

        return await runExclusiveAuth(async () => {
          // Logout/address-change may have happened while signing or waiting for the lock.
          if (!isCurrent()) return false;

          let verifyStarted = false;
          let verifyLocalReferenceTime: number | null = null;
          let verifyResponse: Response | null = null;
          let verifyData: unknown;
          try {
            const result = await withAuthRequestTimeout(async (signal) => {
              verifyStarted = true;
              verifyLocalReferenceTime = Date.now();
              const response = await fetch('/api/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ address: startAddress, signature, message }),
                signal,
              });
              verifyResponse = response;
              if (response.status === 429 || response.status === 503) {
                const failure = await parseClientFailure(response, {
                  fallbackMessage: t('retry.auth'),
                  maxRetryAfterSeconds: 60,
                  fallbackRetryAfterSeconds: 60,
                });
                if (failure.requiresManualRetry) {
                  commitRetryIssue(failure);
                  throw new AuthRetryIssueError(failure);
                }
                throw new Error('Authentication failed');
              }
              // Keep the same timeout alive until the complete body is consumed.
              const data: unknown = await response.json();
              return { response, data };
            });
            verifyResponse = result.response;
            verifyData = result.data;
          } catch (verifyError) {
            // Once dispatched, a network/timeout failure is ambiguous: the server may have
            // committed Set-Cookie even if JS never obtained a complete response. A known 2xx
            // with malformed/truncated JSON is likewise a committed-cookie protocol failure.
            const mayHaveSetCookie =
              verifyStarted && (verifyResponse === null || verifyResponse.ok);
            if (mayHaveSetCookie) {
              await discardVerifySession(isCurrent());
            }
            throw verifyError;
          }

          // A successful verify sets an httpOnly cookie before JS sees the body. If the wallet
          // changed during the request, remove that now-stale cookie while still holding the
          // origin-wide lock; never publish it to the hint/cache/Provider.
          if (!isCurrent()) {
            if (verifyResponse.ok) await discardVerifySession(false);
            return false;
          }

          if (!verifyResponse.ok) {
            const body =
              typeof verifyData === 'object' && verifyData !== null
                ? (verifyData as { message?: unknown; code?: unknown })
                : {};
            const responseMessage = typeof body.message === 'string' ? body.message : null;
            throw new AuthFailureError(
              responseMessage || 'Authentication failed',
              body.code === 'NONCE_EXPIRED' || body.code === 'INTERNAL_ERROR'
                ? body.code
                : 'default',
            );
          }

          // Runtime-validate the verify body at the network boundary (a TS cast does not check
          // shape): a valid EVM address for THIS wallet + a positive finite remaining lifetime.
          if (!isCurrent()) {
            await discardVerifySession(false);
            return false;
          }
          const verified =
            typeof verifyData === 'object' && verifyData !== null
              ? (verifyData as { address?: unknown; expiresAt?: unknown; serverTime?: unknown })
              : {};
          const verifiedAddress =
            typeof verified.address === 'string' && EVM_ADDRESS_RE.test(verified.address)
              ? verified.address
              : null;
          const localExpiresAt =
            verifyLocalReferenceTime === null
              ? null
              : deriveLocalExpiry(
                  verified.expiresAt,
                  verified.serverTime,
                  verifyLocalReferenceTime,
                );
          if (
            !verifiedAddress ||
            !sameAddress(verifiedAddress, startAddress) ||
            localExpiresAt === null
          ) {
            await discardVerifySession(true);
            throw new Error('Authentication failed');
          }

          if (!isCurrent()) {
            await discardVerifySession(false);
            return false;
          }

          writeAuthMeta(verifiedAddress, localExpiresAt);
          sessionExpiresAtRef.current = localExpiresAt;
          authedAddressRef.current = verifiedAddress;
          authoritativeAuthRef.current = true;
          actionEpochRef.current += 1; // background reconcile cannot overwrite this result
          seedAuthenticated(verifiedAddress, localExpiresAt);

          setStatus('authenticated');
          setAuthedAddress(verifiedAddress);
          setError(null);
          commitRetryIssue(null);
          addToast({ type: 'success', message: t('auth.signedIn'), duration: 5000 });
          return true;
        });
      } catch (e) {
        // Wallet changes, disconnects and logout make the old attempt inert. Its late error
        // must not overwrite the newer state or emit a misleading failure toast.
        const ownsTerminalFailure =
          terminalFailureEpoch !== null &&
          actionEpochRef.current === terminalFailureEpoch &&
          activeAuthAttemptRef.current?.id === attemptId &&
          isConnectedRef.current &&
          sameAddress(addressRef.current, startAddress);
        if (!isCurrent() && !ownsTerminalFailure) return false;
        if (e instanceof AuthRetryIssueError) {
          setError(e.retryIssue.message);
          return false;
        }
        const { message, reason } = describeAuthError(e);
        setError(message);
        addToast({
          type: 'error',
          message: t(`auth.failed.${reason}`, { detail: message }),
          duration: 8000,
        });
        return false;
      } finally {
        finishAuthSessionTransition(transitionId);
        // The wallet answered: the "Open MetaMask" card for this request has nothing left
        // to open (a newer request's card is not ours to clear).
        if (attempt.handoff !== null) dismissMetaMaskHandoff(attempt.handoff);
        if (activeAuthAttemptRef.current?.id === attemptId) {
          activeAuthAttemptRef.current = null;
          setIsAuthenticating(false);
        }
      }
    })();
    activeAuthAttemptRef.current = attempt;
    return waitOn(attempt);
  }, [signMessageAsync, addToast, t, resetLocalAuth, cancelActiveAuthAttempt, commitRetryIssue]);

  // The user leaves the form while an attempt is pending.
  // - No wallet prompt yet (nonce still in flight): abandon the attempt, so no prompt pops
  //   up after the form is gone.
  // - Prompt already in the wallet (a dropped mobile deep link, reachable again through the
  //   MetaMask handoff card): keep the request and release only the waiters. The next
  //   authenticate() for this wallet waits on the SAME request instead of stacking a second
  //   prompt, `isAuthenticating` stays true because the prompt is still pending, and a
  //   signature arriving later signs the user in as usual.
  const cancelAuthentication = useCallback(() => {
    const active = activeAuthAttemptRef.current;
    if (!active) return;
    if (!active.signing) {
      actionEpochRef.current += 1;
      cancelActiveAuthAttempt();
      setIsAuthenticating(false);
      return;
    }
    releaseWaiters(active);
    // Nobody may call authenticate() again: expire the parked request at the nonce TTL on
    // our own, so its card and `isAuthenticating` do not outlive the request's usefulness.
    const expiry = setTimeout(
      () => {
        if (activeAuthAttemptRef.current !== active) return;
        actionEpochRef.current += 1;
        cancelActiveAuthAttempt();
        setIsAuthenticating(false);
      },
      Math.max(0, PENDING_ATTEMPT_MAX_AGE_MS - (Date.now() - active.startedAt)),
    );
    const clear = () => clearTimeout(expiry);
    active.settled.then(clear, clear);
  }, [cancelActiveAuthAttempt]);

  const logout = useCallback((): Promise<void> => {
    const existing = activeLogoutRef.current;
    if (existing && existing.epoch === actionEpochRef.current) return existing.promise;

    cancelActiveAuthAttempt();
    const logoutEpoch = ++actionEpochRef.current;
    const transitionId = beginAuthSessionTransition();
    const attemptId = ++nextLogoutAttemptIdRef.current;
    pendingExplicitLogoutRef.current = true;
    setIsAuthenticating(false);
    resetLocalAuth('unauthenticated');
    invalidateAuthStatus();

    const promise = (async () => {
      try {
        const result = await logoutSession(); // serialized; explicit later logout always runs
        // A later authenticate may already have started/committed after this lock released.
        if (actionEpochRef.current !== logoutEpoch) {
          // Wallet disconnect/reconnect also advances the action epoch and can optimistically
          // hydrate the still-present pre-logout hint while this request is pending. Once the
          // logout completes that hint/cookie is gone, so keep no non-authoritative state from
          // that window. Preserve only a newer session that this Provider has actually verified
          // or adopted from an authoritative status response.
          if (!authoritativeAuthRef.current) {
            resetLocalAuth('unauthenticated');
            if (!result.confirmed) {
              addToast({ type: 'warning', message: t('auth.signOutUnconfirmed'), duration: 8000 });
            }
          }
          return;
        }
        resetLocalAuth('unauthenticated');
        addToast(
          result.confirmed
            ? { type: 'info', message: t('auth.signedOut'), duration: 3000 }
            : { type: 'warning', message: t('auth.signOutUnconfirmed'), duration: 8000 },
        );
      } finally {
        finishAuthSessionTransition(transitionId);
        if (activeLogoutRef.current?.id === attemptId) {
          activeLogoutRef.current = null;
          pendingExplicitLogoutRef.current = false;
        }
      }
    })();
    activeLogoutRef.current = { id: attemptId, epoch: logoutEpoch, transitionId, promise };
    return promise;
  }, [addToast, t, resetLocalAuth, cancelActiveAuthAttempt]);

  const isAuthenticated =
    isConnected && status === 'authenticated' && sameAddress(authedAddress, address);
  const value: AuthContextValue = {
    status,
    isAuthenticated,
    address: isAuthenticated ? authedAddress : null,
    isAuthenticating,
    error,
    retryIssue,
    authenticate,
    cancelAuthentication,
    logout,
    needsAuth: isConnected && !isAuthenticated,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Consume the single auth authority. Throws if used outside <AuthProvider>. */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
