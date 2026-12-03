'use client';

/**
 * Same-tab ordering fence for asynchronous consumers of an auth session.
 *
 * A signature request can return 401 after a newer SIWE attempt has started or completed.
 * The old response must not invalidate that newer state. Callers capture the generation when
 * their request starts; authoritative rejection is committed only if it still matches.
 *
 * This generation is intentionally not presented as cross-tab coordination. Cross-tab server
 * mutations are ordered by Web Locks, and asynchronous rejections never mutate the shared
 * display hint.
 */

import { invalidateAuthStatus } from './authStatusClient';
import { notifyAuthSessionInvalidated } from './authHint';

let generation = 0;
let nextTransitionId = 0;
const activeTransitions = new Set<number>();

/** Capture the auth lifecycle generation at the start of an async authenticated operation. */
export function getAuthSessionGeneration(): number {
  return generation;
}

/** Mark the start of a newer auth lifecycle intent (verify, logout, wallet change, expiry). */
export function advanceAuthSessionGeneration(): number {
  generation += 1;
  return generation;
}

/**
 * Mark an asynchronous authenticate/logout transition as active.
 *
 * Requests started before the transition become stale immediately. Requests that start while
 * it is active are also unable to invalidate auth: they may still be using the pre-transition
 * cookie, so their rejection says nothing about the session being established.
 */
export function beginAuthSessionTransition(): number {
  advanceAuthSessionGeneration();
  const id = ++nextTransitionId;
  activeTransitions.add(id);
  return id;
}

/**
 * Finish a transition and fence every authenticated operation that started while it was active.
 * Idempotent so cancellation can finish promptly while the underlying wallet/network promise
 * is still settling.
 */
export function finishAuthSessionTransition(id: number): void {
  if (activeTransitions.delete(id)) {
    advanceAuthSessionGeneration();
  }
}

/**
 * Commit an authoritative rejection only if no newer auth lifecycle intent has overtaken the
 * request. Returns false for a stale response and leaves the new hint/cache/Provider untouched.
 */
export function invalidateAuthSessionIfCurrent(expectedGeneration: number): boolean {
  if (activeTransitions.size > 0 || generation !== expectedGeneration) return false;
  advanceAuthSessionGeneration();
  invalidateAuthStatus();
  notifyAuthSessionInvalidated();
  return true;
}
