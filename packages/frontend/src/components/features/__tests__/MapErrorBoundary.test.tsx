/**
 * MapErrorBoundary analytics wiring (Issue #156 PR-B).
 *
 * The boundary reports errors through the central tracker with the full typed
 * MapErrorParams payload (MapErrorParams requires all three fields). Dropping
 * error_message / error_id on production hosts is the tracker transform's job
 * — asserted against the final dataLayer payload in tracker.production.test.ts.
 */
import { render, screen } from '@testing-library/react';
import MapErrorBoundary from '../MapErrorBoundary';
import { tracker } from '@/lib/analytics';

function Boom(): never {
  throw new Error('WebGL context lost at https://example.com/tile/35.6,139.7');
}

describe('MapErrorBoundary', () => {
  let trackSpy: jest.SpyInstance;
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    trackSpy = jest.spyOn(tracker, 'track').mockImplementation(() => {});
    // React logs the caught error; keep test output clean.
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    trackSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  it('reports the error through tracker.track with the full typed map_error payload', () => {
    render(
      <MapErrorBoundary component="marker">
        <Boom />
      </MapErrorBoundary>,
    );

    expect(trackSpy).toHaveBeenCalledTimes(1);
    const [eventName, params] = trackSpy.mock.calls[0];
    expect(eventName).toBe('map_error');
    expect(params).toMatchObject({
      component: 'marker',
      error_message: expect.stringContaining('WebGL context lost'),
      error_id: expect.any(String),
    });

    // The fallback UI renders (boundary caught the error).
    expect(screen.getAllByText(/NFT Marker/).length).toBeGreaterThan(0);
  });

  it('never touches window.gtag (all analytics goes through the tracker)', () => {
    const gtagMock = jest.fn();
    (window as unknown as { gtag: jest.Mock }).gtag = gtagMock;

    render(
      <MapErrorBoundary component="map">
        <Boom />
      </MapErrorBoundary>,
    );

    expect(gtagMock).not.toHaveBeenCalled();
    delete (window as unknown as { gtag?: jest.Mock }).gtag;
  });
});
