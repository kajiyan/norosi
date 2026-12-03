/**
 * authLock — Web-Locks serialization + ordered explicit logout (PR1B-AUTH slice C1).
 *
 * jsdom has no Web Locks API, so these exercise the in-memory fallback chain — which has the
 * same serialization semantics used to prove the logout↔verify race fix.
 */
import { runExclusiveAuth, logoutSession } from '../authLock';
import { seedAuthenticated } from '../authStatusClient';

const AUTH_META_KEY = 'norosi_auth_meta';

describe('authLock', () => {
  const originalFetch = global.fetch;
  const originalLocks = navigator.locks;

  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as never;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: originalLocks });
  });

  describe('runExclusiveAuth', () => {
    it('serializes: the second op does not start until the first completes', async () => {
      const order: string[] = [];
      let resolveFirst!: () => void;

      const first = runExclusiveAuth(async () => {
        order.push('first-start');
        await new Promise<void>((r) => {
          resolveFirst = r;
        });
        order.push('first-end');
      });
      const second = runExclusiveAuth(async () => {
        order.push('second-start');
      });

      await Promise.resolve();
      await Promise.resolve();
      // first is in-flight; second must be queued behind it (not started).
      expect(order).toEqual(['first-start']);

      resolveFirst();
      await Promise.all([first, second]);
      expect(order).toEqual(['first-start', 'first-end', 'second-start']);
    });

    it('a throwing op does not wedge the chain', async () => {
      await expect(
        runExclusiveAuth(async () => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      await expect(runExclusiveAuth(async () => 'ok')).resolves.toBe('ok');
    });

    it('uses the origin-wide exclusive Web Lock when the API is available', async () => {
      const request = jest.fn(
        async (
          _name: string,
          _options: LockOptions,
          callback: () => Promise<string>,
        ): Promise<string> => callback(),
      );
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request } as unknown as LockManager,
      });

      await expect(runExclusiveAuth(async () => 'locked')).resolves.toBe('locked');
      expect(request).toHaveBeenCalledWith(
        'norosi-auth',
        expect.objectContaining({
          mode: 'exclusive',
          signal: expect.any(AbortSignal),
        }),
        expect.any(Function),
      );
    });

    it('times out a Web Lock request that is never granted', async () => {
      jest.useFakeTimers();
      try {
        const request = jest.fn(
          (_name: string, options: LockOptions) =>
            new Promise((_resolve, reject) => {
              options.signal?.addEventListener('abort', () => reject(options.signal?.reason));
            }),
        );
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: { request } as unknown as LockManager,
        });

        const pending = expect(runExclusiveAuth(async () => 'never')).rejects.toMatchObject({
          name: 'AbortError',
        });
        await jest.advanceTimersByTimeAsync(30_001);
        await pending;
      } finally {
        jest.useRealTimers();
      }
    });

    it('falls back safely when navigator.locks is present but request is not callable', async () => {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: {} });
      await expect(runExclusiveAuth(async () => 'fallback')).resolves.toBe('fallback');
    });

    it('times out a queued fallback request and never executes it later', async () => {
      jest.useFakeTimers();
      try {
        let releaseFirst!: () => void;
        const first = runExclusiveAuth(
          () =>
            new Promise<void>((resolve) => {
              releaseFirst = resolve;
            }),
        );
        await Promise.resolve();
        await Promise.resolve();

        const secondOperation = jest.fn(async () => 'must-not-run');
        const second = expect(runExclusiveAuth(secondOperation)).rejects.toMatchObject({
          name: 'AbortError',
        });

        await jest.advanceTimersByTimeAsync(30_001);
        await second;
        expect(secondOperation).not.toHaveBeenCalled();

        releaseFirst();
        await first;
        await Promise.resolve();
        await Promise.resolve();
        expect(secondOperation).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('logoutSession', () => {
    it('POSTs /api/auth/logout but preserves the shared hint with only per-tab ordering', async () => {
      const fetchSpy = global.fetch as jest.Mock;
      localStorage.setItem(AUTH_META_KEY, JSON.stringify({ address: '0xabc', expiresAt: 1 }));

      await expect(logoutSession()).resolves.toEqual({ confirmed: true });

      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/auth/logout',
        expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }),
      );
      // Another tab can verify concurrently with the fallback. Removing its newer display
      // hint would be unsafe; Provider/cache state is still invalidated in this tab.
      expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
    });

    it('clears the shared hint when the origin-wide lock provides mutation ordering', async () => {
      const request = jest.fn(
        async (
          _name: string,
          _options: LockOptions,
          callback: () => Promise<{ confirmed: boolean }>,
        ) => callback(),
      );
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request } as unknown as LockManager,
      });
      localStorage.setItem(AUTH_META_KEY, JSON.stringify({ address: '0xabc', expiresAt: 1 }));

      await expect(logoutSession()).resolves.toEqual({ confirmed: true });

      expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
    });

    it.each([
      // Only a 2xx confirms the origin route ran + issued the cookie-deletion Set-Cookie. A
      // 429 or 5xx may come from a CDN/edge before the route, so both are unconfirmed.
      [429, false],
      [500, false],
    ])(
      'classifies a non-2xx logout HTTP %s as unconfirmed (confirmed=%s)',
      async (status, confirmed) => {
        const request = jest.fn(
          async (
            _name: string,
            _options: LockOptions,
            callback: () => Promise<{ confirmed: boolean }>,
          ) => callback(),
        );
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: { request } as unknown as LockManager,
        });
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status }) as never;

        await expect(logoutSession()).resolves.toEqual({ confirmed });
      },
    );

    it('reports an unconfirmed logout when the origin-wide lock request itself fails', async () => {
      const request = jest.fn().mockRejectedValue(new Error('lock manager failed'));
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request } as unknown as LockManager,
      });
      localStorage.setItem(AUTH_META_KEY, JSON.stringify({ address: '0xabc', expiresAt: 1 }));

      await expect(logoutSession()).resolves.toEqual({ confirmed: false });

      expect(global.fetch).not.toHaveBeenCalled();
      // Lock acquisition never established safe ordering, so shared storage is preserved.
      expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
    });

    it('executes a later explicit logout after a verify queued ahead of it', async () => {
      const fetchSpy = global.fetch as jest.Mock;
      let releaseVerify!: () => void;
      let verifyStarted = false;

      const verify = runExclusiveAuth(async () => {
        verifyStarted = true;
        await new Promise<void>((resolve) => {
          releaseVerify = resolve;
        });
        seedAuthenticated('0xabc0000000000000000000000000000000000000', Date.now() + 3_600_000);
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(verifyStarted).toBe(true);

      const logout = logoutSession();
      await Promise.resolve();
      expect(fetchSpy).not.toHaveBeenCalled();

      releaseVerify();
      await Promise.all([verify, logout]);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/auth/logout',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('clears the shared hint under the origin-wide lock even when the request fails', async () => {
      const request = jest.fn(
        async (
          _name: string,
          _options: LockOptions,
          callback: () => Promise<{ confirmed: boolean }>,
        ) => callback(),
      );
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request } as unknown as LockManager,
      });
      localStorage.setItem(AUTH_META_KEY, JSON.stringify({ address: '0xabc', expiresAt: 1 }));
      global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as never;

      await expect(logoutSession()).resolves.toEqual({ confirmed: false });
      expect(localStorage.getItem(AUTH_META_KEY)).toBeNull();
    });

    it('aborts a hung fallback logout, reports it unconfirmed, and releases the lock', async () => {
      jest.useFakeTimers();
      try {
        localStorage.setItem(AUTH_META_KEY, JSON.stringify({ address: '0xabc', expiresAt: 1 }));
        global.fetch = jest.fn(
          (_url: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
              });
            }),
        ) as never;

        const logout = logoutSession();
        await jest.advanceTimersByTimeAsync(8_001);

        await expect(logout).resolves.toEqual({ confirmed: false });
        expect(localStorage.getItem(AUTH_META_KEY)).not.toBeNull();
        await expect(runExclusiveAuth(async () => 'released')).resolves.toBe('released');
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
