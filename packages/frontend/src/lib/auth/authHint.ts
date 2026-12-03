'use client';

/**
 * Local `norosi_auth_meta` display hint (PR1B-AUTH slice C1).
 *
 * The hint is a DISPLAY optimization only — the server cookie/JWT (via authStatusClient) is the
 * authority. These pure helpers were factored out of useSiweAuth so auth coordination code can
 * share them without a provider↔hook import cycle, and they route through the shared
 * `safeStorage` (SSR-safe + try/catch) instead of raw localStorage literals.
 */

import { safeStorage, STORAGE_KEYS } from '@/constants/storage';

const AUTH_META_KEY = STORAGE_KEYS.AUTH_META;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Same-tab notification for an authoritative session rejection (for example, a signature
 * 401). localStorage's `storage` event is not fired in the tab that performed the write, so
 * the single AuthProvider needs an explicit local signal. Cross-tab session synchronization
 * remains a separate concern.
 */
export const AUTH_SESSION_INVALIDATED_EVENT = 'norosi:auth-session-invalidated';

export interface AuthMeta {
  address: string;
  expiresAt: number;
}

/** Persist the display hint (best-effort; safeStorage swallows quota / SSR failures). */
export const writeAuthMeta = (address: string, expiresAt: number): void => {
  if (!EVM_ADDRESS_RE.test(address) || !Number.isFinite(expiresAt) || expiresAt <= 0) return;
  safeStorage.setItem(AUTH_META_KEY, JSON.stringify({ address, expiresAt }));
};

/**
 * Parse the raw stored hint REGARDLESS of expiry, or null if absent / unreadable / malformed.
 * The single source the other readers build on (so address vs expiry logic stays consistent).
 */
export const readAuthMeta = (): AuthMeta | null => {
  const raw = safeStorage.getItem(AUTH_META_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const meta = parsed as { address?: unknown; expiresAt?: unknown };
    if (
      typeof meta.address !== 'string' ||
      !EVM_ADDRESS_RE.test(meta.address) ||
      typeof meta.expiresAt !== 'number' ||
      !Number.isFinite(meta.expiresAt) ||
      meta.expiresAt <= 0
    ) {
      return null;
    }
    return { address: meta.address, expiresAt: meta.expiresAt };
  } catch {
    return null;
  }
};

/**
 * True iff a stored hint indicates an unexpired session. A client-side heuristic only; actual
 * JWT validation happens server-side via the httpOnly cookie. Safe on the server (false).
 */
export const isAuthMetaValid = (): boolean => {
  const meta = readAuthMeta();
  return meta !== null && Date.now() < meta.expiresAt;
};

/** The stored hint's address if the session appears valid (unexpired), else null. */
export const getAuthAddress = (): string | null => {
  const meta = readAuthMeta();
  return meta !== null && Date.now() < meta.expiresAt ? meta.address : null;
};

/**
 * The stored hint's expiry (epoch ms), or null if absent / unreadable / malformed. Distinct
 * from isAuthMetaValid(): lets callers tell "no hint" (storage unavailable) apart from "hint
 * present but expired".
 */
export const getAuthMetaExpiry = (): number | null => {
  const meta = readAuthMeta();
  return meta !== null && Number.isFinite(meta.expiresAt) ? meta.expiresAt : null;
};

/**
 * Clear the shared local hint as part of a lock-serialized verify/logout mutation.
 *
 * Do not call this from a delayed asynchronous rejection: another tab may have established a
 * newer session since that request began.
 */
export const clearAuthMeta = (): void => {
  safeStorage.removeItem(AUTH_META_KEY);
};

/**
 * Notify the single AuthProvider in THIS tab about an authoritative rejection.
 *
 * Deliberately do not mutate the shared localStorage hint here. A delayed 401 from one tab
 * cannot prove that another tab has not since established a newer session. The hint remains
 * display-only and the server status/mint gate remain authoritative.
 */
export const notifyAuthSessionInvalidated = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new window.Event(AUTH_SESSION_INVALIDATED_EVENT));
  }
};
