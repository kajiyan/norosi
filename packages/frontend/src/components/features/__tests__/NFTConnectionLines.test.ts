/**
 * The signal links' dashes are 8px / 6px on screen. deck.gl's `getDashArray` is in units
 * of HALF the line width (measured on a real render of 8.9.36: dividing by the full width
 * gave 4px / 3px), and the dash ends must stay square, or round caps eat the gap.
 */
import { createSignalConnectionPaths } from '../NFTConnectionLines';

const paths = [
  {
    path: [
      [139.7, 35.68],
      [139.71, 35.68],
    ] as [number, number][],
    colors: [
      [255, 0, 0, 255],
      [255, 0, 0, 255],
    ] as [number, number, number, number][],
  },
];

type DashProps = { getWidth: number; getDashArray: [number, number]; capRounded?: boolean };

describe('createSignalConnectionPaths', () => {
  it('keeps the dashes 8px / 6px on screen at any line width, with square ends', () => {
    for (const zoom of [10, 12, 14]) {
      // The PathLayer mock keeps the props it was given (deck.gl defaults capRounded to false)
      const layer = createSignalConnectionPaths({ paths, zoom }) as unknown as { props: DashProps };
      const { getWidth, getDashArray, capRounded } = layer.props;
      expect(getDashArray[0] * (getWidth / 2)).toBeCloseTo(8);
      expect(getDashArray[1] * (getWidth / 2)).toBeCloseTo(6);
      expect(capRounded).not.toBe(true);
    }
  });

  it('is nothing without paths', () => {
    expect(createSignalConnectionPaths({ paths: [], zoom: 14 })).toBeNull();
  });
});
