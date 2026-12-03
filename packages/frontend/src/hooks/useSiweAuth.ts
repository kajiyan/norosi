'use client';

import { useAuth } from '@/components/providers/AuthProvider';

// Backward-compatible hint helpers (pure, non-hook) now live in lib/auth/authHint and are
// re-exported here so existing importers (useMintingLogic, the hooks barrel) are unchanged.
export { isAuthMetaValid, getAuthAddress, clearAuthMeta } from '@/lib/auth/authHint';

/**
 * Thin consumer of the single AuthProvider (PR1B-AUTH slice C1). The three call sites
 * (NorosiMint + the two mint modals) now share ONE auth state, so a login / logout / expiry in
 * one is immediately visible in the others — no per-instance drift, no post-Close re-mint
 * prompt loop, and a single "session expired" toast. Retry metadata is passed through without
 * adding another hook-local authority.
 */
export const useSiweAuth = () => {
  const {
    isAuthenticated,
    address,
    isAuthenticating,
    error,
    retryIssue,
    authenticate,
    logout,
    needsAuth,
  } = useAuth();
  return {
    isAuthenticated,
    address,
    isAuthenticating,
    error,
    retryIssue,
    authenticate,
    logout,
    needsAuth,
  };
};
