import { renderHook, act } from '@testing-library/react';
import { useNorosiScrollAnimation } from '../useNorosiScrollAnimation';
import { NOROSI_HEIGHT_RATIOS } from '@/lib/constants/norosiAnimation';
import type { Norosi2DRef } from '@/components/features/Norosi2D/types';

/**
 * matchMedia を prefers-reduced-motion の指定値で差し替える
 * （jest.setup.js のグローバルモックは non-configurable/writable なので代入で上書き）
 */
function setReducedMotion(matches: boolean) {
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
}

function createNorosiRefMock(containerHeight = 1000): Norosi2DRef {
  return {
    setViewCenterY: jest.fn().mockReturnValue(true),
    getContainerHeight: jest.fn().mockReturnValue(containerHeight),
    getTotalHeightRatio: jest.fn().mockReturnValue(2.05),
    isReady: jest.fn().mockReturnValue(true),
  };
}

describe('useNorosiScrollAnimation', () => {
  let rafSpy: jest.SpyInstance;

  beforeEach(() => {
    rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  });

  afterEach(() => {
    rafSpy.mockRestore();
  });

  it('jumps straight to the final position under prefers-reduced-motion (no RAF pan)', () => {
    setReducedMotion(true);
    const { result } = renderHook(() => useNorosiScrollAnimation());
    const norosiMock = createNorosiRefMock(1000);
    result.current.norosiRef.current = norosiMock;

    act(() => {
      expect(result.current.setInitialPosition()).toBe(true);
    });

    act(() => {
      result.current.startAnimation();
    });

    // endY = (containerHeight * NEW) / 2
    const expectedEndY = (1000 * NOROSI_HEIGHT_RATIOS.NEW) / 2;
    expect(norosiMock.setViewCenterY).toHaveBeenLastCalledWith(expectedEndY);
    expect(result.current.hasAnimated).toBe(true);
    // 3秒 eased パンの RAF ループは開始されない
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('runs the RAF pan when reduced motion is off', () => {
    setReducedMotion(false);
    const { result } = renderHook(() => useNorosiScrollAnimation());
    const norosiMock = createNorosiRefMock(1000);
    result.current.norosiRef.current = norosiMock;

    act(() => {
      expect(result.current.setInitialPosition()).toBe(true);
    });

    act(() => {
      result.current.startAnimation();
    });

    expect(rafSpy).toHaveBeenCalled();
    expect(result.current.hasAnimated).toBe(false); // 完了は RAF 進行後
  });
});
