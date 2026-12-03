/**
 * AuthProvider — the single client auth authority (PR1B-AUTH slice C1).
 *
 * Migrates the session-expiry + verify-response-validation coverage from the retired
 * useSiweAuth.expiry suite (behavior unchanged: storage-disabled sessions aren't force
 * logged-out, an untrusted hint can't extend/short the verified expiry, a malformed verify
 * seeds nothing) and adds the C1 guarantees: one shared state across consumers and a single
 * "session expired" toast.
 *
 * authStatusClient keeps the real (pure) deriveLocalExpiry; getFreshAuthStatus (the mount
 * reconcile) and seed/invalidate are stubbed. authLock is stubbed to a pass-through so these
 * tests isolate the Provider (the lock/logout race is covered in authLock.test.ts). authHint
 * uses real jsdom localStorage so the hint/expiry logic is exercised for real.
 */
import React from 'react';
import { render, screen, renderHook, act, fireEvent, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';

const getFreshAuthStatusMock = jest.fn();
const seedAuthenticatedMock = jest.fn();
const invalidateAuthStatusMock = jest.fn();
jest.mock('@/lib/auth/authStatusClient', () => ({
  ...jest.requireActual('@/lib/auth/authStatusClient'),
  getFreshAuthStatus: (...a: unknown[]) => getFreshAuthStatusMock(...a),
  seedAuthenticated: (...a: unknown[]) => seedAuthenticatedMock(...a),
  invalidateAuthStatus: () => invalidateAuthStatusMock(),
}));

const logoutSessionMock = jest.fn().mockResolvedValue({ confirmed: true });
const clearAuthSessionWithinLockMock = jest.fn().mockResolvedValue({ confirmed: true });
const hasOriginWideAuthLockMock = jest.fn().mockReturnValue(true);
let mockUseRealAuthLock = false;
jest.mock('@/lib/auth/authLock', () => ({
  runExclusiveAuth: (fn: () => Promise<unknown>) =>
    mockUseRealAuthLock ? jest.requireActual('@/lib/auth/authLock').runExclusiveAuth(fn) : fn(),
  logoutSession: () =>
    mockUseRealAuthLock
      ? jest.requireActual('@/lib/auth/authLock').logoutSession()
      : logoutSessionMock(),
  hasOriginWideAuthLock: () =>
    mockUseRealAuthLock
      ? jest.requireActual('@/lib/auth/authLock').hasOriginWideAuthLock()
      : hasOriginWideAuthLockMock(),
  clearAuthSessionWithinLock: () =>
    mockUseRealAuthLock
      ? jest.requireActual('@/lib/auth/authLock').clearAuthSessionWithinLock()
      : clearAuthSessionWithinLockMock(),
}));

const addToastMock = jest.fn();
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ addToast: addToastMock }) }));
jest.mock('@/lib/auth/siweMessage', () => ({
  createSiweMessage: (_address: string, _domain: string, nonce: string) => `siwe-message:${nonce}`,
}));

const useAccountMock = jest.fn();
const signMessageAsyncMock = jest.fn();
jest.mock('wagmi', () => ({
  useAccount: () => useAccountMock(),
  useSignMessage: () => ({ signMessageAsync: signMessageAsyncMock }),
}));
const dismissMetaMaskHandoffMock = jest.fn();
const retryMetaMaskHandoffMock = jest.fn();
jest.mock('@/lib/wallet/metaMaskHandoff', () => ({
  beginMetaMaskRequest: () => 1,
  dismissMetaMaskHandoff: () => dismissMetaMaskHandoffMock(),
  retryMetaMaskHandoff: (token?: number) => retryMetaMaskHandoffMock(token),
}));

import { AuthProvider, useAuth } from '../AuthProvider';
import {
  getAuthSessionGeneration,
  invalidateAuthSessionIfCurrent,
} from '@/lib/auth/authSessionFence';

const VALID_ADDR = '0xabc0000000000000000000000000000000000000';
const OTHER_ADDR = '0xdef0000000000000000000000000000000000000';
const AUTH_META_KEY = 'norosi_auth_meta';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <AuthProvider>{children}</AuthProvider>
);

function mockAuthFetch(expiresAt: number, serverTime: number) {
  global.fetch = jest.fn(async (url: unknown) => {
    const u = String(url);
    if (u.includes('/api/auth/nonce'))
      return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
    if (u.includes('/api/auth/verify')) {
      return { ok: true, json: async () => ({ address: VALID_ADDR, expiresAt, serverTime }) };
    }
    return { ok: true, json: async () => ({}) };
  }) as never;
}

function retryResponse(status: 429 | 503, retryAfter = 5): Response {
  const body = JSON.stringify({
    error: status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVICE_UNAVAILABLE',
    retryAfter,
    requestId: REQUEST_ID,
  });
  return {
    ok: false,
    status,
    headers: { get: () => null },
    text: async () => body,
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AuthProvider', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    useAccountMock.mockReturnValue({ address: VALID_ADDR, isConnected: true });
    signMessageAsyncMock.mockResolvedValue('0xsignature');
    hasOriginWideAuthLockMock.mockReturnValue(true);
    mockUseRealAuthLock = false;
    // Mount reconcile resolves unauthenticated by default; the action-epoch guard keeps it from
    // clobbering an authenticate() that completes while the reconcile is pending.
    getFreshAuthStatusMock.mockResolvedValue({ state: 'unauthenticated' });
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  describe('session expiration', () => {
    it('does NOT log out a storage-disabled session on the 5-minute check (in-memory expiry)', async () => {
      jest.useFakeTimers();
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);
      const setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await result.current.authenticate();
      });
      expect(result.current.isAuthenticated).toBe(true);
      expect(setItemSpy).toHaveBeenCalled();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
      });
      expect(result.current.isAuthenticated).toBe(true);
      setItemSpy.mockRestore();
    });

    it('does NOT log out when a stale EXPIRED hint persists but the fresh verify write fails', async () => {
      jest.useFakeTimers();
      const now = Date.now();
      localStorage.setItem(
        AUTH_META_KEY,
        JSON.stringify({ address: VALID_ADDR, expiresAt: now - 1000 }),
      );
      mockAuthFetch(now + 3_600_000, now);
      const setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('read-only');
      });

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await result.current.authenticate();
      });
      expect(result.current.isAuthenticated).toBe(true);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
      });
      expect(result.current.isAuthenticated).toBe(true);
      setItemSpy.mockRestore();
    });

    it('does not let an untrusted FUTURE hint extend the verified (shorter) expiry', async () => {
      jest.useFakeTimers();
      const now = Date.now();
      localStorage.setItem(
        AUTH_META_KEY,
        JSON.stringify({ address: VALID_ADDR, expiresAt: now + 3_600_000 }),
      );
      mockAuthFetch(now + 6 * 60 * 1000, now); // real 6-minute session
      const setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('read-only');
      });

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await result.current.authenticate();
      });
      expect(result.current.isAuthenticated).toBe(true);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(11 * 60 * 1000);
      });
      expect(result.current.isAuthenticated).toBe(false);
      setItemSpy.mockRestore();
    });

    it('DOES log out once the session actually expires', async () => {
      jest.useFakeTimers();
      const now = Date.now();
      mockAuthFetch(now + 6 * 60 * 1000, now);

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await result.current.authenticate();
      });
      expect(result.current.isAuthenticated).toBe(true);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(11 * 60 * 1000);
      });
      expect(result.current.isAuthenticated).toBe(false);
    });
  });

  describe('verify response validation', () => {
    it.each([
      ['missing expiresAt/serverTime', { address: VALID_ADDR }],
      ['expiresAt <= serverTime', { address: VALID_ADDR, expiresAt: 1000, serverTime: 2000 }],
      ['non-numeric expiresAt', { address: VALID_ADDR, expiresAt: 'soon', serverTime: Date.now() }],
      [
        'non-numeric serverTime',
        { address: VALID_ADDR, expiresAt: Date.now() + 3_600_000, serverTime: null },
      ],
      [
        'invalid address',
        { address: 'not-a-wallet', expiresAt: Date.now() + 3_600_000, serverTime: Date.now() },
      ],
      [
        'different valid wallet',
        { address: OTHER_ADDR, expiresAt: Date.now() + 3_600_000, serverTime: Date.now() },
      ],
    ])(
      'rejects a malformed verify body (%s) — no auth state / hint / seed',
      async (_label, body) => {
        global.fetch = jest.fn(async (url: unknown) => {
          const u = String(url);
          if (u.includes('/api/auth/nonce'))
            return { ok: true, json: async () => ({ nonce: 'n' }) };
          if (u.includes('/api/auth/verify')) return { ok: true, json: async () => body };
          return { ok: true, json: async () => ({}) };
        }) as never;

        const { result } = renderHook(() => useAuth(), { wrapper });
        let ok: boolean | undefined;
        await act(async () => {
          ok = await result.current.authenticate();
        });

        expect(ok).toBe(false);
        expect(result.current.isAuthenticated).toBe(false);
        expect(seedAuthenticatedMock).not.toHaveBeenCalled();
        expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
      },
    );

    it('accepts a well-formed verify body and seeds the skew-corrected expiry', async () => {
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);

      const { result } = renderHook(() => useAuth(), { wrapper });
      let ok: boolean | undefined;
      await act(async () => {
        ok = await result.current.authenticate();
      });

      expect(ok).toBe(true);
      expect(result.current.isAuthenticated).toBe(true);
      expect(result.current.address).toBe(VALID_ADDR);
      expect(seedAuthenticatedMock).toHaveBeenCalledTimes(1);
      const hint = JSON.parse(localStorage.getItem(AUTH_META_KEY) as string);
      expect(hint.address).toBe(VALID_ADDR);
      expect(hint.expiresAt).toBeGreaterThanOrEqual(now + 3_600_000 - 1000);
    });

    it('does not extend a verified session by response-body latency', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(100_000);
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return {
          ok: true,
          json: () =>
            new Promise((resolve) => {
              setTimeout(
                () =>
                  resolve({
                    address: VALID_ADDR,
                    serverTime: 1_000_000,
                    expiresAt: 4_600_000,
                  }),
                10_000,
              );
            }),
        };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
        await expect(authPromise).resolves.toBe(true);
      });

      const hint = JSON.parse(localStorage.getItem(AUTH_META_KEY) as string);
      expect(hint.expiresAt).toBe(3_700_000);
    });

    it('rejects a verify body that arrives after its corrected lifetime has elapsed', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(100_000);
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return {
          ok: true,
          json: () =>
            new Promise((resolve) => {
              setTimeout(
                () =>
                  resolve({
                    address: VALID_ADDR,
                    serverTime: 1_000_000,
                    expiresAt: 1_005_000,
                  }),
                10_000,
              );
            }),
        };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
        await expect(authPromise).resolves.toBe(false);
      });

      expect(result.current.isAuthenticated).toBe(false);
      expect(seedAuthenticatedMock).not.toHaveBeenCalled();
      expect(clearAuthSessionWithinLockMock).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
    });
  });

  describe('manual auth retry gate', () => {
    it.each([429, 503] as const)(
      'hard-gates a nonce HTTP %s until an explicit retry at the deadline',
      async (status) => {
        jest.useFakeTimers();
        jest.setSystemTime(100_000);
        let nonceCalls = 0;
        const verifyBodies: Array<{ message: string }> = [];
        global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
          const requestUrl = String(url);
          if (requestUrl.includes('/api/auth/nonce')) {
            nonceCalls += 1;
            if (nonceCalls === 1) return retryResponse(status);
            return { ok: true, status: 200, json: async () => ({ nonce: 'nonce-2' }) };
          }
          if (requestUrl.includes('/api/auth/verify')) {
            verifyBodies.push(JSON.parse(String(init?.body)) as { message: string });
            const serverTime = Date.now();
            return {
              ok: true,
              status: 200,
              json: async () => ({
                address: VALID_ADDR,
                expiresAt: serverTime + 3_600_000,
                serverTime,
              }),
            };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }) as never;

        const { result } = renderHook(() => useAuth(), { wrapper });
        await act(async () => {
          await expect(result.current.authenticate()).resolves.toBe(false);
        });

        expect(result.current.retryIssue).toMatchObject({
          status,
          incident: { source: 'server-body', id: REQUEST_ID },
          requiresManualRetry: true,
          retry: { retryAtClientMs: 105_000 },
        });
        expect(signMessageAsyncMock).not.toHaveBeenCalled();
        expect(addToastMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));

        // An explicit click before the deadline is a hard no-op.
        await act(async () => {
          await expect(result.current.authenticate()).resolves.toBe(false);
        });
        expect(nonceCalls).toBe(1);

        // Passing the deadline alone cannot trigger a nonce/sign/verify in the background.
        await act(async () => {
          await jest.advanceTimersByTimeAsync(5_000);
        });
        expect(nonceCalls).toBe(1);
        expect(signMessageAsyncMock).not.toHaveBeenCalled();

        await act(async () => {
          await expect(result.current.authenticate()).resolves.toBe(true);
        });
        expect(nonceCalls).toBe(2);
        expect(signMessageAsyncMock).toHaveBeenCalledWith({ message: 'siwe-message:nonce-2' });
        expect(verifyBodies).toEqual([
          expect.objectContaining({ message: 'siwe-message:nonce-2' }),
        ]);
        expect(result.current.retryIssue).toBeNull();
      },
    );

    it.each([429, 503] as const)(
      'restarts verify HTTP %s recovery from a fresh nonce/message/signature',
      async (status) => {
        jest.useFakeTimers();
        jest.setSystemTime(200_000);
        let nonceCalls = 0;
        let verifyCalls = 0;
        const verifyBodies: Array<{ message: string; signature: string }> = [];
        signMessageAsyncMock.mockImplementation(
          async ({ message }: { message: string }) => `signature:${message}`,
        );
        global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
          const requestUrl = String(url);
          if (requestUrl.includes('/api/auth/nonce')) {
            nonceCalls += 1;
            return {
              ok: true,
              status: 200,
              json: async () => ({ nonce: `nonce-${nonceCalls}` }),
            };
          }
          if (requestUrl.includes('/api/auth/verify')) {
            verifyCalls += 1;
            verifyBodies.push(
              JSON.parse(String(init?.body)) as { message: string; signature: string },
            );
            if (verifyCalls === 1) return retryResponse(status);
            const serverTime = Date.now();
            return {
              ok: true,
              status: 200,
              json: async () => ({
                address: VALID_ADDR,
                expiresAt: serverTime + 3_600_000,
                serverTime,
              }),
            };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }) as never;

        const { result } = renderHook(() => useAuth(), { wrapper });
        await act(async () => {
          await expect(result.current.authenticate()).resolves.toBe(false);
        });
        expect(result.current.retryIssue).toMatchObject({
          status,
          retry: { retryAtClientMs: 205_000 },
        });
        expect(clearAuthSessionWithinLockMock).not.toHaveBeenCalled();
        expect(addToastMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));

        await act(async () => {
          await expect(result.current.authenticate()).resolves.toBe(false);
          await jest.advanceTimersByTimeAsync(5_000);
        });
        expect(nonceCalls).toBe(1);
        expect(verifyCalls).toBe(1);

        await act(async () => {
          await expect(result.current.authenticate()).resolves.toBe(true);
        });

        expect(nonceCalls).toBe(2);
        expect(verifyCalls).toBe(2);
        expect(signMessageAsyncMock).toHaveBeenNthCalledWith(1, {
          message: 'siwe-message:nonce-1',
        });
        expect(signMessageAsyncMock).toHaveBeenNthCalledWith(2, {
          message: 'siwe-message:nonce-2',
        });
        expect(verifyBodies).toEqual([
          expect.objectContaining({
            message: 'siwe-message:nonce-1',
            signature: 'signature:siwe-message:nonce-1',
          }),
          expect.objectContaining({
            message: 'siwe-message:nonce-2',
            signature: 'signature:siwe-message:nonce-2',
          }),
        ]);
        expect(result.current.retryIssue).toBeNull();
      },
    );

    it('keeps a route retry gate when its originating auth attempt becomes stale', async () => {
      const nonce = deferred<Response>();
      global.fetch = jest.fn((url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) return nonce.promise;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      }) as never;

      const { result, rerender } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));

      useAccountMock.mockReturnValue({ address: OTHER_ADDR, isConnected: true });
      rerender();

      await act(async () => {
        nonce.resolve(retryResponse(429));
        await expect(authPromise).resolves.toBe(false);
      });

      expect(result.current.retryIssue).toMatchObject({ status: 429 });
      expect(addToastMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));

      // The old wallet cannot publish auth state, but the observed IP gate still blocks the
      // newly connected wallet from sending another nonce request before Retry-After.
      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('does not bypass a current route retry issue on explicit logout', async () => {
      let nonceCalls = 0;
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          nonceCalls += 1;
          return retryResponse(429);
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await result.current.authenticate();
      });
      expect(result.current.retryIssue).not.toBeNull();

      await act(async () => {
        await result.current.logout();
      });
      expect(result.current.retryIssue).toMatchObject({ status: 429 });

      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });
      expect(nonceCalls).toBe(1);
    });
  });

  describe('single shared authority (C1)', () => {
    it('shares one auth state across consumers — a login in one is visible in the other', async () => {
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);

      // Two consumers + an actor (button) under ONE provider.
      const Consumer = ({ id }: { id: string }) => {
        const { isAuthenticated } = useAuth();
        return <div data-testid={id}>{isAuthenticated ? 'yes' : 'no'}</div>;
      };
      const Actor = () => {
        const { authenticate } = useAuth();
        return <button data-testid="do-auth" onClick={() => void authenticate()} />;
      };
      render(
        <AuthProvider>
          <Consumer id="a" />
          <Consumer id="b" />
          <Actor />
        </AuthProvider>,
      );

      expect(screen.getByTestId('a')).toHaveTextContent('no');
      await act(async () => {
        fireEvent.click(screen.getByTestId('do-auth'));
      });

      // BOTH consumers reflect the single shared state (no per-instance drift).
      expect(screen.getByTestId('a')).toHaveTextContent('yes');
      expect(screen.getByTestId('b')).toHaveTextContent('yes');
    });

    it('emits a single "session expired" toast even with multiple consumers', async () => {
      jest.useFakeTimers();
      const now = Date.now();
      mockAuthFetch(now + 6 * 60 * 1000, now);

      const Actor = () => {
        const { authenticate } = useAuth();
        return <button data-testid="do-auth" onClick={() => void authenticate()} />;
      };
      const Consumer = () => {
        useAuth();
        return null;
      };
      render(
        <AuthProvider>
          <Actor />
          <Consumer />
          <Consumer />
        </AuthProvider>,
      );
      await act(async () => {
        fireEvent.click(screen.getByTestId('do-auth'));
      });

      await act(async () => {
        await jest.advanceTimersByTimeAsync(11 * 60 * 1000);
      });

      const expiredToasts = addToastMock.mock.calls.filter(
        (c) => typeof c[0]?.message === 'string' && c[0].message.includes('session has expired'),
      );
      expect(expiredToasts).toHaveLength(1);
    });
  });

  describe('wallet-keyed async mutation fencing', () => {
    it('drops wallet A immediately when the account changes to B, even if status is transient', async () => {
      const now = Date.now();
      localStorage.setItem(
        AUTH_META_KEY,
        JSON.stringify({ address: VALID_ADDR, expiresAt: now + 3_600_000 }),
      );
      getFreshAuthStatusMock.mockResolvedValue({
        state: 'authenticated',
        address: VALID_ADDR,
        expiresAt: now + 3_600_000,
      });

      const { result, rerender } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

      getFreshAuthStatusMock.mockResolvedValue({ state: 'temporarily_unavailable' });
      useAccountMock.mockReturnValue({ address: OTHER_ADDR, isConnected: true });
      rerender();

      // The public value is wallet-keyed during render; it never exposes A as authenticated B.
      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.address).toBeNull();
      expect(result.current.needsAuth).toBe(true);
      await waitFor(() => expect(result.current.status).toBe('temporarily_unavailable'));
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('cancels an A attempt during wallet signing when the account changes to B', async () => {
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValue(signing.promise);
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return {
          ok: true,
          json: async () => ({
            address: VALID_ADDR,
            expiresAt: Date.now() + 3_600_000,
            serverTime: Date.now(),
          }),
        };
      }) as never;

      const { result, rerender } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));

      useAccountMock.mockReturnValue({ address: OTHER_ADDR, isConnected: true });
      rerender();
      await act(async () => {
        signing.resolve('0xsignature');
        await expect(authPromise).resolves.toBe(false);
      });

      const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));
      expect(requestedUrls.filter((url) => url.includes('/api/auth/verify'))).toHaveLength(0);
      expect(seedAuthenticatedMock).not.toHaveBeenCalled();
      expect(result.current.isAuthenticated).toBe(false);
      expect(
        addToastMock.mock.calls.some(
          (call) =>
            String(call[0]?.message).includes('Successfully authenticated') ||
            String(call[0]?.message).includes('Authentication failed'),
        ),
      ).toBe(false);
    });

    it('an invalidated attempt (account change) also dismisses the MetaMask handoff card', async () => {
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValue(signing.promise);
      mockAuthFetch(Date.now() + 3_600_000, Date.now());

      const { result, rerender } = renderHook(() => useAuth(), { wrapper });
      act(() => {
        void result.current.authenticate();
      });
      await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));
      dismissMetaMaskHandoffMock.mockClear();

      useAccountMock.mockReturnValue({ address: OTHER_ADDR, isConnected: true });
      rerender();
      expect(dismissMetaMaskHandoffMock).toHaveBeenCalled();
    });

    it('cancelAuthentication() releases the waiting caller but keeps the request: the next authenticate() waits on the same prompt and its signature signs in', async () => {
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValue(signing.promise);
      mockAuthFetch(Date.now() + 3_600_000, Date.now());

      const { result } = renderHook(() => useAuth(), { wrapper });
      let first!: Promise<boolean>;
      act(() => {
        first = result.current.authenticate();
      });
      await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));
      expect(result.current.isAuthenticating).toBe(true);

      // The wallet has not answered (dropped mobile deep link); the user leaves the form.
      await act(async () => {
        result.current.cancelAuthentication();
        await expect(first).resolves.toBe(false);
      });
      expect(result.current.isAuthenticating).toBe(true); // the prompt is still pending
      expect(dismissMetaMaskHandoffMock).not.toHaveBeenCalled(); // the card still has a request to open

      // Reopen + submit: no second wallet prompt, the same request is awaited, and the
      // submit tap re-fires that request's own deep link.
      let second!: Promise<boolean>;
      act(() => {
        second = result.current.authenticate();
      });
      expect(signMessageAsyncMock).toHaveBeenCalledTimes(1);
      expect(retryMetaMaskHandoffMock).toHaveBeenCalledWith(1);

      await act(async () => {
        signing.resolve('0xsignature');
        await expect(second).resolves.toBe(true);
      });
      const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));
      expect(requestedUrls.filter((url) => url.includes('/api/auth/verify'))).toHaveLength(1);
      expect(seedAuthenticatedMock).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
      expect(result.current.isAuthenticating).toBe(false);
      expect(dismissMetaMaskHandoffMock).toHaveBeenCalled(); // answered ⇒ card over
    });

    it('cancelAuthentication() before the wallet is asked (nonce in flight) abandons the attempt: no prompt after the form is gone', async () => {
      const nonce = deferred<{ ok: boolean; json: () => Promise<{ nonce: string }> }>();
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) return nonce.promise;
        return { ok: true, json: async () => ({}) };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      expect(result.current.isAuthenticating).toBe(true);

      await act(async () => {
        result.current.cancelAuthentication();
        await expect(authPromise).resolves.toBe(false);
      });
      expect(result.current.isAuthenticating).toBe(false);

      await act(async () => {
        nonce.resolve({ ok: true, json: async () => ({ nonce: 'nonce-1' }) });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(signMessageAsyncMock).not.toHaveBeenCalled();
    });

    it('cancelAuthentication() releases EVERY caller waiting on the same prompt', async () => {
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValue(signing.promise);
      mockAuthFetch(Date.now() + 3_600_000, Date.now());

      const { result } = renderHook(() => useAuth(), { wrapper });
      let first!: Promise<boolean>;
      act(() => {
        first = result.current.authenticate();
      });
      await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));
      let second!: Promise<boolean>;
      act(() => {
        second = result.current.authenticate(); // same wallet, same attempt
      });

      await act(async () => {
        result.current.cancelAuthentication();
        await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
      });
      expect(signMessageAsyncMock).toHaveBeenCalledTimes(1);
    });

    it('a parked request expires on its own at the nonce TTL: isAuthenticating clears and its card goes', async () => {
      jest.useFakeTimers();
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValue(signing.promise);
      mockAuthFetch(Date.now() + 3_600_000, Date.now());

      const { result } = renderHook(() => useAuth(), { wrapper });
      let first!: Promise<boolean>;
      act(() => {
        first = result.current.authenticate();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(signMessageAsyncMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        result.current.cancelAuthentication();
        await expect(first).resolves.toBe(false);
      });
      expect(result.current.isAuthenticating).toBe(true);
      dismissMetaMaskHandoffMock.mockClear();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
      });
      expect(result.current.isAuthenticating).toBe(false);
      expect(dismissMetaMaskHandoffMock).toHaveBeenCalled();

      // The expired prompt's late signature is fenced; a new authenticate() asks afresh.
      signMessageAsyncMock.mockReturnValue(deferred<string>().promise);
      act(() => {
        void result.current.authenticate();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(signMessageAsyncMock).toHaveBeenCalledTimes(2);
    });

    it('a parked request older than the nonce TTL is replaced by a fresh one, and its late signature is fenced', async () => {
      let now = 1_700_000_000_000;
      const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        const firstSigning = deferred<string>();
        const secondSigning = deferred<string>();
        signMessageAsyncMock
          .mockReturnValueOnce(firstSigning.promise)
          .mockReturnValueOnce(secondSigning.promise);
        mockAuthFetch(now + 3_600_000, now);

        const { result } = renderHook(() => useAuth(), { wrapper });
        let first!: Promise<boolean>;
        act(() => {
          first = result.current.authenticate();
        });
        await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));
        await act(async () => {
          result.current.cancelAuthentication();
          await expect(first).resolves.toBe(false);
        });

        now += 5 * 60 * 1000 + 1; // past the nonce TTL
        let second!: Promise<boolean>;
        act(() => {
          second = result.current.authenticate();
        });
        await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(2));

        // The stale prompt's answer must not verify; the fresh one signs in.
        await act(async () => {
          firstSigning.resolve('0xstale');
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        let verifyCalls = (global.fetch as jest.Mock).mock.calls.filter((call) =>
          String(call[0]).includes('/api/auth/verify'),
        );
        expect(verifyCalls).toHaveLength(0);

        await act(async () => {
          secondSigning.resolve('0xfresh');
          await expect(second).resolves.toBe(true);
        });
        verifyCalls = (global.fetch as jest.Mock).mock.calls.filter((call) =>
          String(call[0]).includes('/api/auth/verify'),
        );
        expect(verifyCalls).toHaveLength(1);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('discards a successful A verify that resolves after the account changed to B', async () => {
      const verify = deferred<{
        ok: boolean;
        json: () => Promise<{ address: string; expiresAt: number; serverTime: number }>;
      }>();
      global.fetch = jest.fn((url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return Promise.resolve({ ok: true, json: async () => ({ nonce: 'nonce-1' }) });
        }
        if (String(url).includes('/api/auth/verify')) return verify.promise;
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }) as never;

      const { result, rerender } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await waitFor(() =>
        expect(
          (global.fetch as jest.Mock).mock.calls.some((call) =>
            String(call[0]).includes('/api/auth/verify'),
          ),
        ).toBe(true),
      );

      useAccountMock.mockReturnValue({ address: OTHER_ADDR, isConnected: true });
      rerender();
      const serverTime = Date.now();
      await act(async () => {
        verify.resolve({
          ok: true,
          json: async () => ({
            address: VALID_ADDR,
            expiresAt: serverTime + 3_600_000,
            serverTime,
          }),
        });
        await expect(authPromise).resolves.toBe(false);
      });

      expect(clearAuthSessionWithinLockMock).toHaveBeenCalledTimes(1);
      expect(seedAuthenticatedMock).not.toHaveBeenCalled();
      expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('cleans up a malformed 200 verify from optimistic hint state and commits unauthenticated', async () => {
      const now = Date.now();
      localStorage.setItem(
        AUTH_META_KEY,
        JSON.stringify({ address: VALID_ADDR, expiresAt: now + 3_600_000 }),
      );
      // The hint may render optimistically while the status service is transient. It is not
      // authoritative and therefore must not suppress a real authenticate attempt.
      getFreshAuthStatusMock.mockResolvedValue({ state: 'temporarily_unavailable' });
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return {
          ok: true,
          json: async () => {
            throw new SyntaxError('truncated JSON');
          },
        };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });

      expect(clearAuthSessionWithinLockMock).toHaveBeenCalledTimes(1);
      expect(seedAuthenticatedMock).not.toHaveBeenCalled();
      expect(result.current.status).toBe('unauthenticated');
      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.error).toBe('Authentication failed');
    });

    it('does not issue an unsafe cleanup logout when only the per-tab fallback is available', async () => {
      hasOriginWideAuthLockMock.mockReturnValue(false);
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return {
          ok: true,
          json: async () => {
            throw new SyntaxError('truncated JSON');
          },
        };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });

      // A tab-local lock cannot prove that another tab did not establish the shared cookie.
      // Keep the server cookie untouched; fail closed in this tab until status is reconciled.
      expect(clearAuthSessionWithinLockMock).not.toHaveBeenCalled();
      expect(invalidateAuthStatusMock).toHaveBeenCalled();
      expect(result.current.status).toBe('unauthenticated');
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('times out a stalled verify body, releases the attempt, and cleans up ambiguous cookie state', async () => {
      jest.useFakeTimers();
      global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
        if (String(url).includes('/api/auth/nonce')) {
          return Promise.resolve({ ok: true, json: async () => ({ nonce: 'nonce-1' }) });
        }
        return Promise.resolve({
          ok: true,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
              });
            }),
        });
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        (global.fetch as jest.Mock).mock.calls.some((call) =>
          String(call[0]).includes('/api/auth/verify'),
        ),
      ).toBe(true);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(15_001);
        await expect(authPromise).resolves.toBe(false);
      });

      expect(clearAuthSessionWithinLockMock).toHaveBeenCalledTimes(1);
      expect(result.current.isAuthenticating).toBe(false);
      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.error).toBe('Authentication request timed out');
    });

    it('releases the real fallback lock after a body timeout and runs one queued explicit logout', async () => {
      jest.useFakeTimers();
      const originalLocks = navigator.locks;
      try {
        mockUseRealAuthLock = true;
        Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
        global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
          if (String(url).includes('/api/auth/nonce')) {
            return Promise.resolve({ ok: true, json: async () => ({ nonce: 'nonce-1' }) });
          }
          if (String(url).includes('/api/auth/verify')) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () =>
                new Promise((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => {
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                  });
                }),
            });
          }
          if (String(url).includes('/api/auth/logout')) {
            return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
          }
          return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
        }) as never;

        const { result } = renderHook(() => useAuth(), { wrapper });
        let authPromise!: Promise<boolean>;
        act(() => {
          authPromise = result.current.authenticate();
        });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(
          (global.fetch as jest.Mock).mock.calls.some((call) =>
            String(call[0]).includes('/api/auth/verify'),
          ),
        ).toBe(true);

        let logoutPromise!: Promise<void>;
        act(() => {
          logoutPromise = result.current.logout();
        });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(
          (global.fetch as jest.Mock).mock.calls.filter((call) =>
            String(call[0]).includes('/api/auth/logout'),
          ),
        ).toHaveLength(0);

        await act(async () => {
          await jest.advanceTimersByTimeAsync(15_001);
          await expect(authPromise).resolves.toBe(false);
          await logoutPromise;
        });

        expect(
          (global.fetch as jest.Mock).mock.calls.filter((call) =>
            String(call[0]).includes('/api/auth/logout'),
          ),
        ).toHaveLength(1);
        const realAuthLock = jest.requireActual('@/lib/auth/authLock') as {
          runExclusiveAuth: <T>(fn: () => Promise<T>) => Promise<T>;
        };
        await expect(realAuthLock.runExclusiveAuth(async () => 'released')).resolves.toBe(
          'released',
        );
        expect(result.current.isAuthenticated).toBe(false);
      } finally {
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: originalLocks,
        });
      }
    });

    it('deduplicates simultaneous authenticate calls for the same wallet', async () => {
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);

      const { result } = renderHook(() => useAuth(), { wrapper });
      let first!: Promise<boolean>;
      let second!: Promise<boolean>;
      act(() => {
        first = result.current.authenticate();
        second = result.current.authenticate();
      });

      // Each caller gets its own (releasable) promise, but they wait on ONE attempt: a single
      // nonce fetch, a single wallet prompt, a single verify, and both resolve together.
      await act(async () => {
        await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      });

      const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));
      expect(requestedUrls.filter((url) => url.includes('/api/auth/nonce'))).toHaveLength(1);
      expect(requestedUrls.filter((url) => url.includes('/api/auth/verify'))).toHaveLength(1);
      expect(signMessageAsyncMock).toHaveBeenCalledTimes(1);
    });

    it('does not reauthenticate an already-current unexpired wallet session', async () => {
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(true);
        await expect(result.current.authenticate()).resolves.toBe(true);
      });

      const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));
      expect(requestedUrls.filter((url) => url.includes('/api/auth/nonce'))).toHaveLength(1);
      expect(requestedUrls.filter((url) => url.includes('/api/auth/verify'))).toHaveLength(1);
      expect(signMessageAsyncMock).toHaveBeenCalledTimes(1);
    });

    it('keeps a later explicit logout authoritative while an old signature prompt is pending', async () => {
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValue(signing.promise);
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return { ok: true, json: async () => ({}) };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));

      await act(async () => {
        await result.current.logout();
      });

      // The wallet-controlled signing promise is STILL pending here. Cancelling the attempt
      // must nevertheless release its module-wide transition immediately; otherwise every
      // later authoritative 401 in this tab would be suppressed until the wallet settles.
      const currentGeneration = getAuthSessionGeneration();
      act(() => {
        expect(invalidateAuthSessionIfCurrent(currentGeneration)).toBe(true);
      });

      await act(async () => {
        signing.resolve('0xsignature');
        await expect(authPromise).resolves.toBe(false);
      });

      expect(logoutSessionMock).toHaveBeenCalledTimes(1);
      expect(seedAuthenticatedMock).not.toHaveBeenCalled();
      expect(result.current.isAuthenticated).toBe(false);
      const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));
      expect(requestedUrls.filter((url) => url.includes('/api/auth/verify'))).toHaveLength(0);
    });

    it('uses only the queued explicit logout when logout is requested during verify', async () => {
      const verify = deferred<{
        ok: boolean;
        json: () => Promise<{ address: string; expiresAt: number; serverTime: number }>;
      }>();
      const logoutResult = deferred<{ confirmed: boolean }>();
      logoutSessionMock.mockReturnValueOnce(logoutResult.promise);
      global.fetch = jest.fn((url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return Promise.resolve({ ok: true, json: async () => ({ nonce: 'nonce-1' }) });
        }
        if (String(url).includes('/api/auth/verify')) return verify.promise;
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await waitFor(() =>
        expect(
          (global.fetch as jest.Mock).mock.calls.some((call) =>
            String(call[0]).includes('/api/auth/verify'),
          ),
        ).toBe(true),
      );

      let logoutPromise!: Promise<void>;
      act(() => {
        logoutPromise = result.current.logout();
      });
      const serverTime = Date.now();
      await act(async () => {
        verify.resolve({
          ok: true,
          json: async () => ({
            address: VALID_ADDR,
            expiresAt: serverTime + 3_600_000,
            serverTime,
          }),
        });
        await expect(authPromise).resolves.toBe(false);
      });

      // The explicit request is already queued and owns cleanup; verify must not duplicate it.
      expect(clearAuthSessionWithinLockMock).not.toHaveBeenCalled();
      expect(logoutSessionMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        logoutResult.resolve({ confirmed: true });
        await logoutPromise;
      });
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('does not absorb a later logout when authenticate intervened after an earlier logout', async () => {
      const firstLogoutResult = deferred<{ confirmed: boolean }>();
      logoutSessionMock.mockReturnValueOnce(firstLogoutResult.promise);
      const signing = deferred<string>();
      signMessageAsyncMock.mockReturnValueOnce(signing.promise);
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return { ok: true, json: async () => ({}) };
      }) as never;

      const { result } = renderHook(() => useAuth(), { wrapper });
      let firstLogout!: Promise<void>;
      act(() => {
        firstLogout = result.current.logout();
      });
      await waitFor(() => expect(logoutSessionMock).toHaveBeenCalledTimes(1));

      let authPromise!: Promise<boolean>;
      act(() => {
        authPromise = result.current.authenticate();
      });
      await waitFor(() => expect(signMessageAsyncMock).toHaveBeenCalledTimes(1));

      // This is a distinct, later user intent. It must invalidate the intervening authenticate
      // and enqueue its own server logout instead of reusing logout #1.
      await act(async () => {
        await result.current.logout();
      });
      expect(logoutSessionMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        signing.resolve('0xsignature');
        await expect(authPromise).resolves.toBe(false);
        firstLogoutResult.resolve({ confirmed: true });
        await firstLogout;
      });

      const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));
      expect(requestedUrls.filter((url) => url.includes('/api/auth/verify'))).toHaveLength(0);
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('does not republish the pre-logout session from a focus reconcile while logout is pending', async () => {
      jest.useFakeTimers();
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);
      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(true);
      });
      expect(result.current.isAuthenticated).toBe(true);

      const logoutResult = deferred<{ confirmed: boolean }>();
      logoutSessionMock.mockReturnValueOnce(logoutResult.promise);
      getFreshAuthStatusMock.mockResolvedValue({
        state: 'authenticated',
        address: VALID_ADDR,
        expiresAt: now + 3_600_000,
      });

      let logoutPromise!: Promise<void>;
      act(() => {
        logoutPromise = result.current.logout();
      });
      expect(result.current.isAuthenticated).toBe(false);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(31_000);
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
        await Promise.resolve();
      });

      // The status GET may have observed the cookie before the logout response arrived, but a
      // pending mutation must keep the public Provider state fail-closed.
      expect(result.current.isAuthenticated).toBe(false);

      await act(async () => {
        logoutResult.resolve({ confirmed: true });
        await logoutPromise;
      });
      expect(result.current.isAuthenticated).toBe(false);
    });

    it('clears a pre-logout hint rehydrated by wallet reconnect before logout completes', async () => {
      const now = Date.now();
      mockAuthFetch(now + 3_600_000, now);
      const { result, rerender } = renderHook(() => useAuth(), { wrapper });
      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(true);
      });
      expect(result.current.isAuthenticated).toBe(true);
      expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();

      const logoutResult = deferred<{ confirmed: boolean }>();
      logoutSessionMock.mockReturnValueOnce(logoutResult.promise);
      let logoutPromise!: Promise<void>;
      act(() => {
        logoutPromise = result.current.logout();
      });
      expect(result.current.isAuthenticated).toBe(false);

      // The pending logout has not removed the shared hint yet. A reconnect for the same wallet
      // must not leave that optimistic state behind after the server logout finishes.
      useAccountMock.mockReturnValue({ address: undefined, isConnected: false });
      rerender();
      useAccountMock.mockReturnValue({ address: VALID_ADDR, isConnected: true });
      rerender();
      expect(result.current.isAuthenticated).toBe(true);

      await act(async () => {
        localStorage.removeItem(AUTH_META_KEY); // what the real logoutSession does under Web Locks
        logoutResult.resolve({ confirmed: false });
        await logoutPromise;
      });

      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.address).toBeNull();
      expect(addToastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'warning',
          message: 'Sign-out could not be confirmed. Please try again.',
        }),
      );
    });
  });

  it('reacts immediately when another auth consumer receives an authoritative 401', async () => {
    const now = Date.now();
    mockAuthFetch(now + 3_600_000, now);
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.authenticate();
    });
    expect(result.current.isAuthenticated).toBe(true);

    act(() => {
      invalidateAuthSessionIfCurrent(getAuthSessionGeneration());
    });

    expect(result.current.status).toBe('unauthenticated');
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.address).toBeNull();
    expect(result.current.needsAuth).toBe(true);
  });

  it('ignores an old 401 after a newer authenticate has established the session', async () => {
    const oldGeneration = getAuthSessionGeneration();
    const now = Date.now();
    mockAuthFetch(now + 3_600_000, now);
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.authenticate();
    });
    expect(result.current.isAuthenticated).toBe(true);

    act(() => {
      expect(invalidateAuthSessionIfCurrent(oldGeneration)).toBe(false);
    });

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.address).toBe(VALID_ADDR);
  });

  it('does NOT fence a genuine 401 when status confirms an optimistic hint for the same wallet (Codex P2)', async () => {
    const now = Date.now();
    localStorage.setItem(
      AUTH_META_KEY,
      JSON.stringify({ address: VALID_ADDR, expiresAt: now + 3_600_000 }),
    );
    const statusResult = deferred<{
      state: 'authenticated';
      address: string;
      expiresAt: number;
    }>();
    getFreshAuthStatusMock.mockReturnValueOnce(statusResult.promise);

    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.isAuthenticated).toBe(true); // optimistic display hint

    // A mint captures the auth generation from the SAME shared status request the Provider is
    // about to adopt. Confirming the optimistic hint for the same wallet must NOT advance the
    // generation — otherwise a mint's genuine signature 401 would be misclassified as stale and
    // silently cancelled instead of prompting re-auth (the incident class).
    const operationGeneration = getAuthSessionGeneration();

    await act(async () => {
      statusResult.resolve({
        state: 'authenticated',
        address: VALID_ADDR,
        expiresAt: now + 3_600_000,
      });
      await statusResult.promise;
    });
    expect(result.current.isAuthenticated).toBe(true);

    act(() => {
      // The genuine 401 commits (→ re-auth prompt), it is not silently cancelled as stale.
      expect(invalidateAuthSessionIfCurrent(operationGeneration)).toBe(true);
    });
    // Committing the 401 tears down this tab's authority so the user is prompted to reconnect.
    expect(result.current.isAuthenticated).toBe(false);
  });

  it('ignores a 401 from an operation started while authenticate is transitioning', async () => {
    const verify = deferred<{
      ok: boolean;
      json: () => Promise<{ address: string; expiresAt: number; serverTime: number }>;
    }>();
    global.fetch = jest.fn((url: unknown) => {
      if (String(url).includes('/api/auth/nonce')) {
        return Promise.resolve({ ok: true, json: async () => ({ nonce: 'nonce-1' }) });
      }
      if (String(url).includes('/api/auth/verify')) return verify.promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    }) as never;

    const { result } = renderHook(() => useAuth(), { wrapper });
    let authPromise!: Promise<boolean>;
    act(() => {
      authPromise = result.current.authenticate();
    });
    await waitFor(() =>
      expect(
        (global.fetch as jest.Mock).mock.calls.some((call) =>
          String(call[0]).includes('/api/auth/verify'),
        ),
      ).toBe(true),
    );

    const operationGeneration = getAuthSessionGeneration();
    act(() => {
      expect(invalidateAuthSessionIfCurrent(operationGeneration)).toBe(false);
    });

    const serverTime = Date.now();
    await act(async () => {
      verify.resolve({
        ok: true,
        json: async () => ({
          address: VALID_ADDR,
          expiresAt: serverTime + 3_600_000,
          serverTime,
        }),
      });
      await expect(authPromise).resolves.toBe(true);
    });
    expect(result.current.isAuthenticated).toBe(true);

    // The transition completion advances the fence, so the same delayed rejection is also
    // ignored if it arrives just after the new verify commits.
    act(() => {
      expect(invalidateAuthSessionIfCurrent(operationGeneration)).toBe(false);
    });
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('surfaces an unconfirmed explicit logout instead of claiming success', async () => {
    logoutSessionMock.mockResolvedValueOnce({ confirmed: false });
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(addToastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('could not be confirmed'),
      }),
    );
  });

  describe('in Japanese (#50 PR9)', () => {
    const jaMessages = clientMessages('ja');
    const jaWrapper = ({ children }: { children: React.ReactNode }) => (
      <NextIntlClientProvider locale="ja" messages={jaMessages}>
        <AuthProvider>{children}</AuthProvider>
      </NextIntlClientProvider>
    );

    it('toasts its own sentence instead of the raw wallet error, which stays in English state', async () => {
      mockAuthFetch(Date.now() + 3_600_000, Date.now());
      signMessageAsyncMock.mockRejectedValueOnce(new Error('User rejected the request.'));
      const { result } = renderHook(() => useAuth(), { wrapper: jaWrapper });

      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });

      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        message: '認証できませんでした。もう一度お試しください。',
        duration: 8000,
      });
      expect(result.current.error).toBe('User rejected the request.');
    });

    it('names the failed step when the nonce cannot be fetched', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      })) as never;
      const { result } = renderHook(() => useAuth(), { wrapper: jaWrapper });

      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });

      expect(addToastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          message: '認証を始められませんでした。しばらくしてから、もう一度お試しください。',
        }),
      );
      expect(result.current.error).toBe('Failed to get nonce');
    });

    // #50 PR9b: the toast copy follows the verify response `code`; English keeps the message.
    const expiredNonceFetch = () => {
      global.fetch = jest.fn(async (url: unknown) => {
        if (String(url).includes('/api/auth/nonce')) {
          return { ok: true, json: async () => ({ nonce: 'nonce-1' }) };
        }
        return {
          ok: false,
          status: 401,
          json: async () => ({
            error: 'NONCE_INVALID',
            message: 'Nonce expired',
            code: 'NONCE_EXPIRED',
          }),
        };
      }) as never;
    };

    it('says the signing window passed when verify answers NONCE_EXPIRED', async () => {
      expiredNonceFetch();
      const { result } = renderHook(() => useAuth(), { wrapper: jaWrapper });

      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });

      expect(addToastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          message: '署名の受付時間が過ぎたため、認証できませんでした。もう一度お試しください。',
        }),
      );
      expect(result.current.error).toBe('Nonce expired');
    });

    it('keeps the English toast byte-identical for the same response', async () => {
      expiredNonceFetch();
      const { result } = renderHook(() => useAuth(), { wrapper });

      await act(async () => {
        await expect(result.current.authenticate()).resolves.toBe(false);
      });

      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        message: 'Authentication failed: Nonce expired',
        duration: 8000,
      });
    });
  });
});
