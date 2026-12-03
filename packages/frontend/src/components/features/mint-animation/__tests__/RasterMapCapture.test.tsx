/**
 * Characterization tests for the mint RasterMapCapture wrapper. The shared-util unit
 * tests can't catch a wrong `size/2` + pixelRatio mapping, so assert the exact options
 * the wrapper passes and its callback/cancellation contract.
 */
import React from 'react';
import { render, act } from '@testing-library/react';

jest.mock('../../map/rasterCapture', () => {
  const actual = jest.requireActual('../../map/rasterCapture');
  return { ...actual, captureRasterMap: jest.fn() };
});

import { captureRasterMap } from '../../map/rasterCapture';
import { RasterMapCapture } from '../RasterMapCapture';

const mockCapture = captureRasterMap as jest.Mock;

beforeEach(() => mockCapture.mockReset());

it('maps a 1024×1024 request to logical 512×512, pixelRatio 2, no zoom offset', () => {
  mockCapture.mockReturnValue(new Promise(() => {}));
  render(
    <RasterMapCapture
      latitude={35.68}
      longitude={139.7}
      zoom={16}
      width={1024}
      height={1024}
      onCaptured={jest.fn()}
      onError={jest.fn()}
    />,
  );

  expect(mockCapture).toHaveBeenCalledTimes(1);
  const [options, cfg] = mockCapture.mock.calls[0];
  expect(options).toMatchObject({ center: [139.7, 35.68], zoom: 16, width: 512, height: 512 });
  expect(cfg).toMatchObject({
    pixelRatio: 2,
    rasterZoom: 16, // mint zoom used directly (no MapLibre offset)
    maxMissingVisibleTiles: Number.POSITIVE_INFINITY, // lenient
    background: '#e8e8e8',
  });
  expect(cfg.signal).toBeInstanceOf(AbortSignal);
});

it('invokes onCaptured once with the data URL on success', async () => {
  mockCapture.mockResolvedValue('data:image/png;base64,MINT');
  const onCaptured = jest.fn();
  const onError = jest.fn();
  await act(async () => {
    render(
      <RasterMapCapture
        latitude={35.68}
        longitude={139.7}
        width={1024}
        height={1024}
        onCaptured={onCaptured}
        onError={onError}
      />,
    );
  });
  expect(onCaptured).toHaveBeenCalledTimes(1);
  expect(onCaptured).toHaveBeenCalledWith('data:image/png;base64,MINT');
  expect(onError).not.toHaveBeenCalled();
});

it('invokes onError once on failure', async () => {
  mockCapture.mockRejectedValue(new Error('mint boom'));
  const onCaptured = jest.fn();
  const onError = jest.fn();
  await act(async () => {
    render(
      <RasterMapCapture
        latitude={35.68}
        longitude={139.7}
        width={1024}
        height={1024}
        onCaptured={onCaptured}
        onError={onError}
      />,
    );
  });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith('mint boom');
  expect(onCaptured).not.toHaveBeenCalled();
});

it('does not invoke callbacks after unmount (aborts in flight)', async () => {
  let resolveCapture!: (url: string) => void;
  mockCapture.mockReturnValue(
    new Promise<string>((resolve) => {
      resolveCapture = resolve;
    }),
  );
  const onCaptured = jest.fn();
  const { unmount } = render(
    <RasterMapCapture
      latitude={35.68}
      longitude={139.7}
      width={1024}
      height={1024}
      onCaptured={onCaptured}
      onError={jest.fn()}
    />,
  );
  unmount();
  await act(async () => {
    resolveCapture('data:image/png;base64,LATE');
    await Promise.resolve();
  });
  expect(onCaptured).not.toHaveBeenCalled();
});
