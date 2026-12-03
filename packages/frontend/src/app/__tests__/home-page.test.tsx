import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';

import Home from '../[[...coords]]/page';
import { createTestStore } from '@/test-utils/createTestStore';
import { tracker } from '@/lib/analytics';

// next/navigation
let mockParams: { coords?: string[] } = {};
jest.mock('next/navigation', () => ({
  useParams: () => mockParams,
}));

// wagmi account status (drives the unrelated mint-intent effect; not the replay).
// createConfig/http/createStorage are needed because the Redux test store pulls
// in src/lib/wagmi.ts at module load.
let mockStatus = 'disconnected';
jest.mock('wagmi', () => ({
  createConfig: jest.fn((config) => config),
  http: jest.fn((url) => ({ url })),
  createStorage: jest.fn((config) => config),
  useAccount: () => ({ status: mockStatus }),
}));

// Heavy / irrelevant children mocked to keep the unit test focused on the
// view_mode_changed replay seam. arBoundary is intentionally NOT mocked so the
// real sessionStorage read-and-clear runs.
jest.mock('@/components/features/MapComponent', () => ({
  __esModule: true,
  default: () => <div data-testid="map-mock" />,
}));
jest.mock('@/components/features/ViewToggle', () => ({
  __esModule: true,
  default: () => <button>toggle</button>,
}));
jest.mock('@/components/features/DateTimeStrip', () => ({
  __esModule: true,
  DateTimeStrip: () => <div />,
}));
jest.mock('@/components/features/InfoDialogContent', () => ({
  __esModule: true,
  InfoDialogContent: () => null,
}));
jest.mock('@/hooks/useDeviceOrientationSupport', () => ({
  useDeviceOrientationSupport: () => true,
}));
jest.mock('@/hooks/useURLCoordinates', () => ({
  useURLCoordinates: () => undefined,
}));
jest.mock('@/hooks/useTimingTracker', () => ({
  useTimingTracker: () => undefined,
}));

// The replayed event carries the BUILD-time engine (AR_ENGINE): derive the
// expectation from the same flag so the suite passes under both build flavors
// (unset/onnx → 'onnx', NEXT_PUBLIC_AR_ENGINE=8thwall → '8thwall').
const EXPECTED_AR_ENGINE = process.env.NEXT_PUBLIC_AR_ENGINE === '8thwall' ? '8thwall' : 'onnx';

describe('app/[[...coords]]/page — view_mode_changed replay (map side)', () => {
  beforeEach(() => {
    mockParams = {};
    mockStatus = 'disconnected';
    try {
      window.sessionStorage.removeItem('norosi.pendingViewModeChanged');
      window.sessionStorage.removeItem('norosi.pendingMintIntent');
    } catch {
      /* ignore */
    }
  });

  const vmCalls = (spy: jest.SpyInstance) =>
    spy.mock.calls.filter((c) => c[0] === 'view_mode_changed');

  it('replays a pending view_mode_changed exactly once on mount, then clears it', async () => {
    window.sessionStorage.setItem(
      'norosi.pendingViewModeChanged',
      JSON.stringify({ from: 'ar', to: 'map' }),
    );
    const trackSpy = jest.spyOn(tracker, 'track').mockImplementation(() => {});

    const store = createTestStore();
    render(
      <Provider store={store}>
        <Home />
      </Provider>,
    );

    await waitFor(() =>
      expect(trackSpy).toHaveBeenCalledWith('view_mode_changed', {
        from_mode: 'ar',
        to_mode: 'map',
        ar_engine: EXPECTED_AR_ENGINE,
      }),
    );
    // Read-and-clear → fires exactly once and the key is consumed.
    expect(vmCalls(trackSpy)).toHaveLength(1);
    expect(window.sessionStorage.getItem('norosi.pendingViewModeChanged')).toBeNull();

    trackSpy.mockRestore();
  });

  it('does NOT fire view_mode_changed on a direct load (no pending handoff)', async () => {
    const trackSpy = jest.spyOn(tracker, 'track').mockImplementation(() => {});

    const store = createTestStore();
    render(
      <Provider store={store}>
        <Home />
      </Provider>,
    );

    // Let mount effects flush.
    await waitFor(() => expect(store.getState().sensor.viewMode).toBe('map'));
    expect(vmCalls(trackSpy)).toHaveLength(0);

    trackSpy.mockRestore();
  });
});
