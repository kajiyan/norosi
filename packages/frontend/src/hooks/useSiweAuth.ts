'use client';

import { useAuth } from '@/components/providers/AuthProvider';

/**
 * Thin consumer of the single AuthProvider (PR1B-AUTH slice C1). Its call sites (the two
 * mint modals) share ONE auth state, so a login / logout / expiry in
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
    cancelAuthentication,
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
    cancelAuthentication,
    logout,
    needsAuth,
  };
};
