/**
 * The relay dialog shows the source beacon's paper below the new one and opens
 * scrolled to it (the strip then slides up to the new paper).
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { ProcessedToken } from '@/types/mapTypes';
import { NOROSI_ANIMATION_TIMING as T } from '@/lib/constants/norosiAnimation';

/** From opening to the start of the slide (its timer) */
const START = T.INIT_DELAY_MS + T.GRAYSCALE_DURATION_MS + T.SCROLL_ANIMATION_DELAY_MS;
/**
 * Under fake timers: the start timer, then the slide's own frames to the end. Separate acts:
 * starting the slide is a render, and its frames are only requested once that has run.
 */
function runSlide() {
  act(() => jest.advanceTimersByTime(START));
  act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS + 50));
}

let mockReducedMotion = false;
let mockSmokeMounted = false;
const SMOKE_COLORS = [
  ['#F3A0B6', '#F3A0B6', '#F3A0B6'],
  ['#B8B3FB00', '#B8B3FB', '#F3A0B6'],
];
jest.mock('@/hooks', () => ({
  usePrefersReducedMotion: () => mockReducedMotion,
  useNorosiDialogAnimation: () => ({
    shouldMountNorosi: mockSmokeMounted,
    isNorosiVisible: mockSmokeMounted,
    isColorReady: mockSmokeMounted,
    gradientColors: SMOKE_COLORS,
  }),
}));
// Records what the smoke is handed and where its view is centred (it draws nothing
// under jsdom)
const mockSmokeProps: Array<{ groupHeightRatio: number[]; gradientColors: string[][] }> = [];
const mockViewCenters: number[] = [];
// Jest resolves next/dynamic to the pages-router loader, which keeps the ref for itself;
// the app router's (production) passes it through. Render the smoke directly.
jest.mock(
  'next/dynamic',
  () => () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@/components/features/Norosi2D/Norosi2D').Norosi2D,
);
jest.mock('@/components/features/Norosi2D/Norosi2D', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { forwardRef, useImperativeHandle } = require('react');
  return {
    Norosi2D: forwardRef(function MockNorosi2D(
      props: { groupHeightRatio: number[]; gradientColors: string[][] },
      ref: unknown,
    ) {
      useImperativeHandle(ref, () => ({
        setViewCenterY: (y: number) => {
          mockViewCenters.push(y);
          return true;
        },
      }));
      mockSmokeProps.push(props);
      return null;
    }),
  };
});
// Content stays mounted while closed, as Radix keeps it through the exit fade:
// reopening then reuses the same elements.
jest.mock('@/components/ui/Dialog/Dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: React.ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

import { RelayMintDialogContent } from '../RelayMintDialogContent';
import sensorReducer from '@/lib/slices/sensorSlice';

const nft = {
  id: '12345',
  tokenId: '12345',
  treeIndex: '7',
  message: '海が見える',
  createdAtTimestamp: 1760000000,
} as ProcessedToken;

const props = {
  isOpen: true,
  onClose: jest.fn(),
  text: '',
  onTextChange: jest.fn(),
  onSubmit: jest.fn(),
  canSubmit: false,
  isSubmitting: false,
  isOnChain: true,
  refTokenId: '12345',
  parentToken: nft as ProcessedToken | null,
  parentColorIndex: 1,
  newColorIndex: 2,
  parentRefCount: 0,
  showSwitchNetwork: false,
  onSwitchNetwork: jest.fn(),
  isSwitching: false,
};

const store = configureStore({ reducer: { sensor: sensorReducer } });
const ui = (override: Partial<typeof props> = {}) => (
  <Provider store={store}>
    <RelayMintDialogContent {...props} {...override} />
  </Provider>
);
const renderRelay = (override: Partial<typeof props> = {}) => render(ui(override));

// jsdom has no layout: give every section the same height (n = s = 500)
beforeAll(() => {
  jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(500);
});
afterEach(() => {
  mockReducedMotion = false;
  mockSmokeMounted = false;
  mockSmokeProps.length = 0;
  mockViewCenters.length = 0;
});

const sourceOf = (el: HTMLElement) => el.closest('[aria-hidden="true"]');

describe('RelayMintDialogContent — relay source strip', () => {
  it('shows the source paper (hidden from AT), its tree number, and opens scrolled to it', () => {
    renderRelay();
    const number = screen.getByText('#007');
    expect(sourceOf(number)).not.toBeNull();
    expect(screen.getAllByText('海').length).toBeGreaterThan(0);
    // Start: source section centered in the 500px window → strip at -500px
    const strip = sourceOf(number)!.parentElement!;
    expect(strip.style.transform).toBe('translateY(-500px)');
  });

  it('reduced motion opens on the new paper, without drawing the source at all', () => {
    mockReducedMotion = true;
    renderRelay();
    expect(screen.queryByText('#007')).toBeNull();
    const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
    expect(strip.style.transform).toBe('translateY(0px)');
    expect(document.querySelector('textarea')!.closest('[inert]')).toBeNull();
  });

  it('is inert from the first render, before the strip is measured', () => {
    // Radix auto-focuses on open: an inert applied only after measuring would blur that
    // control to <body>, so the inputs must already be out of reach.
    const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(0);
    try {
      renderRelay();
      expect(document.querySelector('textarea')!.closest('[inert]')).not.toBeNull();
    } finally {
      height.mockReturnValue(500);
    }
  });

  it('keeps the off-screen inputs out of reach until the slide ends', () => {
    jest.useFakeTimers();
    try {
      renderRelay();
      const textarea = document.querySelector('textarea')!;
      const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
      expect(textarea.closest('[inert]')).not.toBeNull();

      act(() => jest.advanceTimersByTime(START)); // the slide starts (separate act: it renders)
      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS / 2));
      // Sliding: about halfway along the eased path, still out of reach
      const midway = -parseFloat(strip.style.transform.replace('translateY(', ''));
      expect(midway).toBeGreaterThan(200);
      expect(midway).toBeLessThan(300);
      expect(textarea.closest('[inert]')).not.toBeNull();

      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS / 2 + 50));
      expect(strip.style.transform).toBe('translateY(0px)');
      expect(textarea.closest('[inert]')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reopening while the content is still mounted starts from the source again', () => {
    jest.useFakeTimers();
    try {
      const { rerender } = renderRelay();
      runSlide();
      rerender(ui({ isOpen: false }));
      rerender(ui({ isOpen: true }));

      const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
      const textarea = document.querySelector('textarea')!;
      expect(strip).not.toHaveClass('invisible');
      expect(strip.style.transform).toBe('translateY(-500px)');
      expect(textarea.closest('[inert]')).not.toBeNull();

      runSlide();
      expect(strip.style.transform).toBe('translateY(0px)');
      expect(textarea.closest('[inert]')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ends the slide on its own frames, not on a clock from opening', () => {
    jest.useFakeTimers();
    try {
      renderRelay();
      const textarea = document.querySelector('textarea')!;
      const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
      // A stalled page: the slide starts, but no frame comes for a long while
      const held: FrameRequestCallback[] = [];
      const raf = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        held.push(cb);
        return held.length;
      });
      act(() => jest.advanceTimersByTime(START));
      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS * 2));
      // Not cut short to the end, not settled
      expect(strip.style.transform).toBe('translateY(-500px)');
      expect(textarea.closest('[inert]')).not.toBeNull();

      // Frames come again: the slide runs its full course from its first frame, then settles
      raf.mockRestore();
      act(() => held[0](performance.now()));
      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS / 2));
      expect(textarea.closest('[inert]')).not.toBeNull();
      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS / 2 + 50));
      expect(strip.style.transform).toBe('translateY(0px)');
      expect(textarea.closest('[inert]')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a source that turns up while the dialog is open does not start the slide', () => {
    const { rerender } = renderRelay({ parentToken: null });
    rerender(ui({ parentToken: nft }));

    expect(screen.queryByText('#007')).toBeNull();
    const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
    expect(strip.style.transform).toBe('translateY(0px)');
    expect(document.querySelector('textarea')!.closest('[inert]')).toBeNull();
  });

  it('a source lost while the dialog is open stays stopped when it comes back', () => {
    jest.useFakeTimers();
    try {
      const { rerender } = renderRelay();
      rerender(ui({ parentToken: null }));
      rerender(ui({ parentToken: nft }));
      act(() => jest.advanceTimersByTime(T.INIT_DELAY_MS));

      expect(screen.queryByText('#007')).toBeNull();
      const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
      expect(strip.style.transform).toBe('translateY(0px)');
      expect(document.querySelector('textarea')!.closest('[inert]')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('without a source token the dialog opens on the inputs (nothing to slide from)', () => {
    renderRelay({ parentToken: null });
    expect(document.querySelector('[aria-hidden="true"] [class*="w-[300px]"]')).toBeNull();
    expect(document.querySelector<HTMLElement>('[style*="translateY"]')!.style.transform).toBe(
      'translateY(0px)',
    );
    expect(document.querySelector('textarea')!.closest('[inert]')).toBeNull();
  });

  it('announces the location status from one live region outside the strip, throughout', () => {
    jest.useFakeTimers();
    try {
      renderRelay();
      // One live region, outside the strip: it speaks while the overlay is inert, and
      // there is no hand-off when the slide settles (nothing to drop in between)
      // (MintSubmitStatus is a status region too, empty unless submitting)
      const live = () =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="status"]')).filter(
          (el) => el.textContent !== '',
        );
      const overlay = screen.getByTestId('location-status');
      expect(overlay).not.toHaveAttribute('role');
      expect(overlay).not.toHaveAttribute('aria-live');
      expect(overlay.closest('[inert]')).not.toBeNull();
      expect(live().map((el) => el.textContent)).toEqual(['Getting current location...']);
      expect(live()[0].closest('[inert]')).toBeNull();

      runSlide();
      expect(live().map((el) => el.textContent)).toEqual(['Getting current location...']);
      // The overlay still describes the submit button
      expect(overlay).toHaveAttribute('id', 'relay-location-status');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the smoke view on the slide when Norosi2D reports ready again mid-slide', () => {
    mockSmokeMounted = true;
    jest.useFakeTimers();
    try {
      renderRelay();
      act(() => jest.advanceTimersByTime(START));
      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS / 2));
      const before = mockViewCenters.at(-1)!;
      // Norosi2D calls onReady again when its height changes; mid-slide that must not
      // snap the view to the rest position (the new paper, 250)
      const onReady = (mockSmokeProps.at(-1) as unknown as { onReady: () => void }).onReady;
      act(() => onReady());
      expect(mockViewCenters.at(-1)).toBe(before);
      expect(before).toBeGreaterThan(250);
    } finally {
      jest.useRealTimers();
    }
  });

  it('hands the window-sized smoke a world as tall as the strip, its view on the source', async () => {
    mockSmokeMounted = true;
    renderRelay();
    // n = s = 500 (offsetHeight stub): source and new groups, one window tall each
    await waitFor(() => expect(mockSmokeProps.length).toBeGreaterThan(0));
    const last = mockSmokeProps[mockSmokeProps.length - 1];
    expect(last.groupHeightRatio).toEqual([1, 1]);
    expect(last.gradientColors).toEqual(SMOKE_COLORS);
    // Strip scrolled 500px up → the view is centred on the source half of the world
    await waitFor(() => expect(mockViewCenters.at(-1)).toBe(500 + 250));
  });

  it('moves the smoke view with the strip, ending on the new paper', () => {
    mockSmokeMounted = true;
    jest.useFakeTimers();
    try {
      renderRelay();
      const strip = document.querySelector<HTMLElement>('[style*="translateY"]')!;
      act(() => jest.advanceTimersByTime(START));
      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS / 2));
      // Midway, the smoke's view is centred where the strip is (offset + window/2)
      const offset = -parseFloat(strip.style.transform.replace('translateY(', ''));
      expect(mockViewCenters.at(-1)).toBeCloseTo(offset + 250, 5);

      act(() => jest.advanceTimersByTime(T.SCROLL_ANIMATION_DURATION_MS));
      expect(mockViewCenters.at(-1)).toBe(250);
    } finally {
      jest.useRealTimers();
    }
  });

  it('under reduced motion hands the smoke only the new group, as tall as the window', async () => {
    mockSmokeMounted = true;
    mockReducedMotion = true;
    renderRelay();
    await waitFor(() => expect(mockSmokeProps.length).toBeGreaterThan(0));
    const last = mockSmokeProps[mockSmokeProps.length - 1];
    expect(last.groupHeightRatio).toEqual([1]);
    expect(last.gradientColors).toEqual([SMOKE_COLORS[1]]);
  });

  it('a temporary beacon (sig_) has no tree number', () => {
    renderRelay({
      parentToken: { ...nft, id: 'sig_abc', tokenId: 'sig_abc', treeIndex: '0' } as ProcessedToken,
    });
    expect(screen.queryByText(/^#\d+$/)).toBeNull();
  });
});
