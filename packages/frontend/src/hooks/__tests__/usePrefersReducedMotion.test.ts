import { renderHook, act } from '@testing-library/react';
import { usePrefersReducedMotion, getPrefersReducedMotion } from '../usePrefersReducedMotion';

/**
 * matchMedia モック: 初期値と change イベント発火を制御できる
 */
function mockMatchMedia(initialMatches: boolean) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  let matches = initialMatches;

  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-reduced-motion: reduce)',
    addEventListener: jest.fn((_type: string, listener: (e: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    }),
    removeEventListener: jest.fn((_type: string, listener: (e: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    }),
  };

  // jest.setup.js が writable(=代入可) だが non-configurable で定義しているため
  // defineProperty ではなく代入で差し替える
  window.matchMedia = jest.fn().mockReturnValue(mql) as unknown as typeof window.matchMedia;

  return {
    mql,
    setMatches(next: boolean) {
      matches = next;
      listeners.forEach((listener) => listener({ matches: next } as MediaQueryListEvent));
    },
  };
}

describe('usePrefersReducedMotion', () => {
  it('returns false when the user has no reduced-motion preference', () => {
    mockMatchMedia(false);
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);
  });

  it('returns true when reduced motion is enabled at mount', () => {
    mockMatchMedia(true);
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(true);
  });

  it('reacts to system setting changes', () => {
    const media = mockMatchMedia(false);
    const { result } = renderHook(() => usePrefersReducedMotion());
    expect(result.current).toBe(false);

    act(() => {
      media.setMatches(true);
    });
    expect(result.current).toBe(true);

    act(() => {
      media.setMatches(false);
    });
    expect(result.current).toBe(false);
  });

  it('removes the change listener on unmount', () => {
    const media = mockMatchMedia(false);
    const { unmount } = renderHook(() => usePrefersReducedMotion());
    unmount();
    expect(media.mql.removeEventListener).toHaveBeenCalled();
  });

  describe('getPrefersReducedMotion (call-time getter)', () => {
    it('returns the current matchMedia value at call time', () => {
      const media = mockMatchMedia(false);
      expect(getPrefersReducedMotion()).toBe(false);

      media.setMatches(true);
      expect(getPrefersReducedMotion()).toBe(true);
    });
  });
});
