/**
 * Marker stacking: while a tree is selected, its markers (NFTs and the temporary signals
 * hanging off them) sit above every other marker and keep their own order; with nothing
 * selected the order is the usual one (signals behind NFTs).
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import type { ProcessedToken } from '@/types/mapTypes';
import { pixelsPerMeter } from '@/utils/mapScaling';
import NFTMarkers from '../NFTMarkers';

const mockMapMarquee = jest.fn(({ text }: { text: string }) => <span>{text}</span>);
jest.mock('../MapMarquee', () => (props: { text: string }) => mockMapMarquee(props));

const token = (id: string, message: string, numericLatitude = 35.68) =>
  ({
    id,
    message,
    numericLatitude,
    numericLongitude: 139.7,
    numericColorIndex: 0,
    numericElevation: 0,
    numericGeneration: 0,
    numericTree: 0,
    numericTreeIndex: 0,
    createdAtTimestamp: 1,
    firstReferenceAt: null,
    refCount: '0',
  }) as unknown as ProcessedToken;

// NFT 1 and sig_a are in the selected tree; NFT 9 is not
const tokens = [token('1', 'in-nft'), token('sig_a', 'in-signal'), token('9', 'out-nft')];

const onTokenClick = () => {};
const markers = (
  list: ProcessedToken[],
  props: Partial<React.ComponentProps<typeof NFTMarkers>> = {},
) => (
  <NextIntlClientProvider locale="ja" messages={clientMessages('ja')}>
    <NFTMarkers tokens={list} currentZoom={14} onTokenClick={onTokenClick} {...props} />
  </NextIntlClientProvider>
);

const zIndexOf = (message: string) =>
  (screen.getByText(message).closest('[data-testid="map-marker"]') as HTMLElement).style.zIndex;

describe('NFTMarkers stacking', () => {
  it('keeps the usual order with nothing selected', () => {
    render(markers(tokens, { dimmedTokenIds: null }));
    expect(zIndexOf('in-nft')).toBe('10');
    expect(zIndexOf('in-signal')).toBe('1');
    expect(zIndexOf('out-nft')).toBe('10');
  });

  it("brings the selected tree's markers, signals included, above everything else", () => {
    render(markers(tokens, { dimmedTokenIds: new Set(['9']) }));
    expect(zIndexOf('in-nft')).toBe('110');
    expect(zIndexOf('in-signal')).toBe('101');
    expect(zIndexOf('out-nft')).toBe('10');
  });
});

describe('NFTMarkers badge', () => {
  it('numbers NFTs by their tree index and leaves temporary signals unnumbered', () => {
    mockMapMarquee.mockClear();
    render(markers(tokens, { dimmedTokenIds: null }));
    const badgeOf = (message: string) =>
      (mockMapMarquee.mock.calls.find(([p]) => p.text === message)?.[0] as { badgeNumber?: number })
        .badgeNumber;
    expect(badgeOf('in-nft')).toBe(0);
    expect(badgeOf('in-signal')).toBeUndefined();
  });
});

describe('NFTMarkers re-rendering', () => {
  it('re-renders no marker when a pan frame hands it a new array of the same tokens', () => {
    const { rerender } = render(markers(tokens));
    mockMapMarquee.mockClear();

    rerender(markers([...tokens]));

    expect(mockMapMarquee).not.toHaveBeenCalled();
  });
});

describe('NFTMarkers zoom scale', () => {
  // The marquee's scale wrapper is the parent of the (mocked) MapMarquee
  const scaleOf = (message: string) =>
    Number(screen.getByText(message).parentElement!.style.transform.match(/^scale\((.+)\)$/)?.[1]);

  function withFakeMap(initialZoom: number) {
    const container = document.createElement('div');
    let zoom = initialZoom;
    let onZoom: (() => void) | null = null;
    const fakeMap = {
      getCanvasContainer: () => container,
      getZoom: () => zoom,
      on: jest.fn((_type: string, fn: () => void) => {
        onZoom = fn;
      }),
      off: jest.fn(),
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the same module instance NFTMarkers imports
    const mapMock = require('react-map-gl/maplibre');
    // One stable value, as react-maplibre's useMap returns
    const useMapSpy = jest
      .spyOn(mapMock, 'useMap')
      .mockReturnValue({ current: { getMap: () => fakeMap } });
    const zoomTo = (z: number) => {
      zoom = z;
      onZoom!();
    };
    const stopped = () => container.hasAttribute('data-ofm-lod');
    return { fakeMap, zoomTo, stopped, restore: () => useMapSpy.mockRestore() };
  }

  it("scales each marquee to its latitude's px per meter, at mount and on maplibre's zoom event", () => {
    const map = withFakeMap(16);
    try {
      const { rerender } = render(markers(tokens));
      expect(scaleOf('in-nft')).toBeCloseTo(pixelsPerMeter(35.68, 16), 10);

      // A marker that mounts between zoom events is scaled from the start
      rerender(markers([...tokens, token('5', 'north', 43.06)]));
      expect(scaleOf('north')).toBeCloseTo(pixelsPerMeter(43.06, 16), 10);

      map.zoomTo(17.5);
      expect(scaleOf('in-nft')).toBeCloseTo(pixelsPerMeter(35.68, 17.5), 10);
      expect(scaleOf('north')).toBeCloseTo(pixelsPerMeter(43.06, 17.5), 10);
    } finally {
      map.restore();
    }
  });

  it('stops the scroll below zoom 14 and resumes only from 14.2, so hovering at 14 does not flap', () => {
    const map = withFakeMap(16);
    try {
      render(markers(tokens));
      expect(map.stopped()).toBe(false);
      map.zoomTo(14.5);
      expect(map.stopped()).toBe(false);
      map.zoomTo(13.99);
      expect(map.stopped()).toBe(true);
      map.zoomTo(14.1);
      expect(map.stopped()).toBe(true);
      map.zoomTo(14.2);
      expect(map.stopped()).toBe(false);
      map.zoomTo(14.05);
      expect(map.stopped()).toBe(false);
    } finally {
      map.restore();
    }
  });

  it('stops listening and clears its attribute on unmount', () => {
    const map = withFakeMap(13);
    try {
      const { unmount } = render(markers(tokens));
      expect(map.stopped()).toBe(true);
      unmount();
      expect(map.fakeMap.off).toHaveBeenCalledWith('zoom', map.fakeMap.on.mock.calls[0][1]);
      expect(map.stopped()).toBe(false);
    } finally {
      map.restore();
    }
  });
});
