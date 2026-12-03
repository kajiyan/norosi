'use client';

import { parseClientFailure, type RetryableHttpClientFailure } from '@/lib/api/retryIssue';

/**
 * Client-side authoritative auth-status source (PR1B-AUTH slice B2).
 *
 * The server `/api/auth/status` (httpOnly cookie + JWT) is the AUTHORITY — the local
 * `norosi_auth_meta` hint is only a display optimization. This module fetches the closed
 * status schema and classifies it into an authoritative state, WITHOUT ever failing open
 * to the local hint on a network / 429 / 5xx error (which would let a stale local hint
 * outlive the cookie, exactly the incident's root cause).
 *
 * Scope note (B2): this is the mint-gate authority. A minimal invalidation GENERATION
 * fences stale in-flight responses so a logout / session-expiry / 401 / re-auth that races
 * an in-flight status request cannot resurrect the auth state. The full single React Auth
 * Provider, wallet-keyed / cross-tab dedupe, and the logout/verify Web-Locks serialization
 * are slice C. Here we keep a small module-level cache with in-flight dedupe + a freshness
 * window so a mint submit does not hammer the 20/min/IP status endpoint per click.
 */

/** How long an authoritative status is trusted before a submit re-checks it. */
export const AUTH_STATUS_FRESHNESS_MS = 30_000;

/**
 * Hard timeout for a single status fetch. A half-open connection (flaky venue Wi-Fi) can
 * leave `fetch` pending indefinitely; because `inFlight` is shared by every mint entry, one
 * hang would stall them all with no path to AUTH_UNAVAILABLE. On timeout we abort the request
 * and classify it as temporarily_unavailable so `inFlight` is always released.
 */
const AUTH_STATUS_TIMEOUT_MS = 8_000;

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** The status route's closed `authReason` set for an unauthenticated result. */
const AUTH_REASONS: ReadonlySet<string> = new Set(['no_session', 'expired', 'invalid']);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Skew-correct a server-clock expiry to a conservative local request-start clock, returning
 * null when the values are not a well-formed, still-in-the-future session: all finite, a
 * positive finite remaining lifetime, and a finite corrected result. Shared by the status
 * classifier and the SIWE verify path so both enforce the same SEMANTIC time validation (not
 * just per-field finite) — a body with `expiresAt <= serverTime`, a missing clock, or an
 * overflowing difference is rejected rather than yielding an already-past or Infinity expiry.
 */
export function deriveLocalExpiry(
  serverExpiresAt: unknown,
  serverTime: unknown,
  localReferenceTime: number,
): number | null {
  if (
    !isFiniteNumber(serverExpiresAt) ||
    !isFiniteNumber(serverTime) ||
    !isFiniteNumber(localReferenceTime)
  ) {
    return null;
  }
  const remaining = serverExpiresAt - serverTime;
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  // Callers pass the local request-start time. Anchoring to response receipt would extend the
  // JWT by network/body latency (up to the request timeout); request start is conservatively
  // early, so the client may expire slightly early but can never outlive the server token due
  // solely to round-trip delay.
  const localExpiresAt = localReferenceTime + remaining;
  // A response body can consume most or all of the remaining lifetime. Do not report or seed
  // an already-expired session merely because it was still valid at the server's response
  // timestamp; that would guarantee an avoidable signature 401 on the caller's next step.
  return Number.isFinite(localExpiresAt) && localExpiresAt > Date.now() ? localExpiresAt : null;
}

export type AuthStatusState = 'authenticated' | 'unauthenticated' | 'temporarily_unavailable';

export interface AuthStatusResult {
  state: AuthStatusState;
  /** Present only when `authenticated`. */
  address?: string;
  /** Skew-corrected LOCAL-clock expiry (epoch ms); present only when `authenticated`. */
  expiresAt?: number;
  /** Closed reason when `unauthenticated`: no_session | expired | invalid. */
  authReason?: string;
  /** Present only for an exact HTTP 429/503 manual-retry hold. */
  retryIssue?: RetryableHttpClientFailure;
}

let inFlight: Promise<AuthStatusResult> | null = null;
let cached: { result: AuthStatusResult; at: number } | null = null;
/**
 * Exact 429/503 status failures are a hard, manual-only retry gate. Background focus
 * reconciliation must keep returning this issue even after its deadline; only the explicit
 * user-action entry point below may consume an elapsed gate and start one fresh request.
 */
let statusRetryIssue: RetryableHttpClientFailure | null = null;
/**
 * Invalidation generation. Bumped by `invalidateAuthStatus()` and `seedAuthenticated()`.
 * A request captures the generation at start; its result is only committed to the cache and
 * only reported as authoritative if the generation still matches on resolve — so a logout /
 * expiry / 401 / re-auth that races an in-flight status request turns that stale response into
 * a no-op instead of resurrecting the auth state.
 */
let generation = 0;

/**
 * Validate the B1 closed status schema at the network boundary. A TypeScript cast does NOT
 * check runtime shape: a `null` body would TypeError, `{}` / `[]` would masquerade as an
 * authoritative "unauthenticated" (dropping the hint + caching for 30s), and a string
 * `authenticated: "false"` is truthy. Anything that is not a well-formed authoritative
 * verdict is held as temporarily_unavailable (non-cached, hint kept).
 */
function classifyStatusBody(data: unknown, localReferenceTime: number): AuthStatusResult {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { state: 'temporarily_unavailable' };
  }
  const body = data as Record<string, unknown>;

  if (body.authenticated === true) {
    // A real authenticated verdict must carry a well-formed address AND a server-clock pair
    // that yields a positive, finite remaining lifetime (B1 always sends both). deriveLocalExpiry
    // re-anchors it to the client clock (skew-immune) and rejects a missing clock, an
    // already-past `expiresAt <= serverTime`, or an overflowing difference.
    const localExpiresAt = deriveLocalExpiry(body.expiresAt, body.serverTime, localReferenceTime);
    if (
      typeof body.address !== 'string' ||
      !EVM_ADDRESS_RE.test(body.address) ||
      localExpiresAt === null
    ) {
      return { state: 'temporarily_unavailable' };
    }
    return { state: 'authenticated', address: body.address, expiresAt: localExpiresAt };
  }

  if (body.authenticated === false) {
    // Validate the COMPLETE unauthenticated schema before treating this as an authoritative
    // logout (drop hint + 30s cache). A partial / version-skewed body missing serverTime or
    // carrying an out-of-enum authReason is held as temporarily_unavailable — like every other
    // malformed path — so a live session is not forced into reauth by a corrupt response.
    if (
      !isFiniteNumber(body.serverTime) ||
      typeof body.authReason !== 'string' ||
      !AUTH_REASONS.has(body.authReason)
    ) {
      return { state: 'temporarily_unavailable' };
    }
    return { state: 'unauthenticated', authReason: body.authReason };
  }

  // `authenticated` is not a strict boolean → malformed → hold (do not treat as a logout).
  return { state: 'temporarily_unavailable' };
}

/**
 * Fetch and classify the server status into an authoritative state. PURE: NO cache / hint side
 * effects (cache updates are applied by `commit()`, gated on the invalidation generation).
 * A finite timeout aborts a hung request so `inFlight` is always released.
 */
async function requestAuthStatus(): Promise<AuthStatusResult> {
  const localReferenceTime = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_STATUS_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch('/api/auth/status', { signal: controller.signal });
    } catch {
      // Network failure / offline / timeout (abort) — NOT "unauthenticated". Hold the
      // session; the mint gate treats this as temporarily-unavailable and does not fall
      // open to the local hint.
      return { state: 'temporarily_unavailable' };
    }

    // Only exact 429/503 responses establish the shared manual-retry contract. Parse the
    // response inside this request's timeout and consume its body exactly once.
    if (response.status === 429 || response.status === 503) {
      const failure = await parseClientFailure(response, {
        fallbackMessage:
          'Authentication status is temporarily unavailable. Please retry when the wait ends.',
        maxRetryAfterSeconds: 60,
        fallbackRetryAfterSeconds: 60,
      });
      if (failure.requiresManualRetry) {
        return { state: 'temporarily_unavailable', retryIssue: failure };
      }
      return { state: 'temporarily_unavailable' };
    }

    // Other server faults remain transient holds, but do not create a manual retry gate.
    if (response.status >= 500) {
      return { state: 'temporarily_unavailable' };
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      return { state: 'temporarily_unavailable' };
    }

    // /api/auth/status never returns 401; any other non-2xx is unexpected → hold.
    if (!response.ok) {
      return { state: 'temporarily_unavailable' };
    }

    return classifyStatusBody(data, localReferenceTime);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Apply an authoritative result to this tab's module cache, but ONLY when the request's
 * generation still matches (no invalidate / seed happened while it was in flight).
 *
 * Do not mutate the cross-tab localStorage hint from an asynchronous status response: this
 * tab's generation cannot detect a newer verify/logout in another tab, so a late response
 * could erase or resurrect that newer hint. Only lock-serialized verify/logout mutate it.
 * Transient failures are never cached.
 */
function commit(result: AuthStatusResult, gen: number): void {
  if (result.retryIssue) {
    // The limiter is route/IP scoped, not auth-generation scoped. Even when a wallet switch,
    // logout, or successful verify made this status verdict stale, the observed Retry-After
    // still applies to later /status requests. Keep the later deadline if overlapping requests
    // report different windows.
    if (
      statusRetryIssue === null ||
      result.retryIssue.retry.retryAtClientMs > statusRetryIssue.retry.retryAtClientMs
    ) {
      statusRetryIssue = result.retryIssue;
    }
    // Preserve a newer seeded cache when the generation changed; otherwise this failed fetch
    // supersedes the cache that existed in the same generation.
    if (gen === generation) cached = null;
  }

  if (gen !== generation) return; // stale auth verdict — never publish it to the cache

  if (result.state === 'authenticated') {
    statusRetryIssue = null;
    cached = { result, at: Date.now() };
    return;
  }

  if (result.state === 'unauthenticated') {
    statusRetryIssue = null;
    cached = { result, at: Date.now() };
    return;
  }

  // temporarily_unavailable: HOLD — do not cache (a retry must re-hit the server, not
  // replay the failure) and do not touch the hint (a transient outage is not a verdict).
}

/**
 * Start one authoritative auth-status request, de-duplicating concurrent callers onto a
 * single in-flight request. Callers must check/consume the manual gate before entering here.
 */
function startAuthStatusFetch(): Promise<AuthStatusResult> {
  if (inFlight) return inFlight;
  const gen = generation;
  const promise: Promise<AuthStatusResult> = requestAuthStatus()
    .then((result) => {
      commit(result, gen);
      // If invalidated / seeded mid-flight, this response is stale: don't report it as
      // authoritative to its awaiter either — answer "hold" instead of a stale verdict.
      return gen === generation
        ? result
        : ({ state: 'temporarily_unavailable' } as AuthStatusResult);
    })
    .finally(() => {
      // Only clear if THIS promise is still the tracked one — an invalidate + refetch may
      // have already installed a newer in-flight request we must not drop.
      if (inFlight === promise) inFlight = null;
    });
  inFlight = promise;
  return promise;
}

function retryHold(issue: RetryableHttpClientFailure): AuthStatusResult {
  return { state: 'temporarily_unavailable', retryIssue: issue };
}

/**
 * Fetch the authoritative auth status now unless an exact 429/503 gate is active.
 * The gate remains closed before AND after its deadline so background/direct callers cannot
 * turn elapsed time into an automatic request.
 */
export function fetchAuthStatus(): Promise<AuthStatusResult> {
  if (statusRetryIssue) return Promise.resolve(retryHold(statusRetryIssue));
  return startAuthStatusFetch();
}

/**
 * An authenticated cache entry must also be within its (skew-corrected) session expiry: a
 * status fetched just before the JWT lapses must not be served as authenticated after it.
 * Non-authenticated or expiry-less entries are governed by `maxAgeMs` alone.
 */
function isExpiredAuth(result: AuthStatusResult): boolean {
  return (
    result.state === 'authenticated' &&
    typeof result.expiresAt === 'number' &&
    Date.now() >= result.expiresAt
  );
}

function getCachedResult(maxAgeMs: number): AuthStatusResult | null {
  if (!cached) return null;
  const age = Date.now() - cached.at;
  // `age >= 0` guards a wall-clock moved backwards: a negative age must not read as fresh.
  return age >= 0 && age < maxAgeMs && !isExpiredAuth(cached.result) ? cached.result : null;
}

/**
 * Return the authoritative status, reusing a result younger than `maxAgeMs` (default 30s)
 * — but never past its own session expiry — so a mint submit does not re-hit the 20/min/IP
 * status endpoint on every click.
 */
export function getFreshAuthStatus(
  maxAgeMs: number = AUTH_STATUS_FRESHNESS_MS,
): Promise<AuthStatusResult> {
  const cachedResult = getCachedResult(maxAgeMs);
  if (cachedResult) return Promise.resolve(cachedResult);

  if (statusRetryIssue) return Promise.resolve(retryHold(statusRetryIssue));
  return fetchAuthStatus();
}

/**
 * Explicit user-action status entry point. An active gate still blocks before its deadline.
 * Once the deadline is reached, this consumes that gate and starts one fresh status request;
 * concurrent user actions continue to share the existing in-flight singleflight.
 */
export function getFreshAuthStatusForUserAction(
  maxAgeMs: number = AUTH_STATUS_FRESHNESS_MS,
): Promise<AuthStatusResult> {
  const cachedResult = getCachedResult(maxAgeMs);
  if (cachedResult) return Promise.resolve(cachedResult);

  if (statusRetryIssue) {
    if (Date.now() < statusRetryIssue.retry.retryAtClientMs) {
      return Promise.resolve(retryHold(statusRetryIssue));
    }
    statusRetryIssue = null;
    return startAuthStatusFetch();
  }

  return getFreshAuthStatus(maxAgeMs);
}

/**
 * Seed the cache as authenticated after a successful SIWE verify, so the immediate next
 * mint gate does not fire a redundant `/api/auth/status` (the verify response already
 * proved the session). `localExpiresAt` is the client-clock expiry hint. Bumping the
 * generation makes any older in-flight status request unable to overwrite the just-proved
 * session.
 */
export function seedAuthenticated(address: string, localExpiresAt?: number): void {
  generation += 1;
  cached = {
    result: { state: 'authenticated', address, expiresAt: localExpiresAt },
    at: Date.now(),
  };
}

/** Drop the cached status (e.g. after a 401 or logout) so the next check re-fetches. */
export function invalidateAuthStatus(): void {
  generation += 1;
  cached = null;
  inFlight = null;
  // A status-route 429 is IP-scoped. Wallet/session invalidation must not bypass its known
  // deadline; only a same-route authoritative result or the explicit post-deadline user action
  // consumes it.
}

/** Reset module state between isolated Jest cases; production code must not call this. */
export function __resetAuthStatusClientForTests(): void {
  generation += 1;
  cached = null;
  inFlight = null;
  statusRetryIssue = null;
}
