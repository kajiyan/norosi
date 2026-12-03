import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';

import Home from '../[locale]/[[...coords]]/page';
import { createTestStore } from '@/test-utils/createTestStore';
import { tracker } from '@/lib/analytics';
import { setArPermissionDenied, setViewMode } from '@/lib/slices/sensorSlice';

// next/navigation
let mockPathname = '/';
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

// wagmi account status (drives the unrelated mint-intent effect).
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
// page's mount-time Redux resets.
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
jest.mock('@/hooks/useDeviceOrientationSupport', () => ({
  useDeviceOrientationSupport: () => true,
}));
jest.mock('@/hooks/useURLCoordinates', () => ({
  useURLCoordinates: () => undefined,
}));
jest.mock('@/hooks/useTimingTracker', () => ({
  useTimingTracker: () => undefined,
}));

// Map ⇄ AR is a client-side navigation (Issue #386): Redux survives the switch,
// so this page owns the resets a full reload used to perform implicitly.
describe('app/[[...coords]]/page — mount-time Redux resets (map side)', () => {
  beforeEach(() => {
    mockPathname = '/';
    mockStatus = 'disconnected';
  });

  const vmCalls = (spy: jest.SpyInstance) =>
    spy.mock.calls.filter((c) => c[0] === 'view_mode_changed');

  it('asserts viewMode=map and clears a stale AR-permission denial, so the AR toggle comes back after an AR fallback', async () => {
    const store = createTestStore();
    // What an AR-side fallback (camera / GPS / motion denial, context-loss
    // threshold) leaves behind when it router.replace()s the user to the map.
    store.dispatch(setViewMode('ar'));
    store.dispatch(setArPermissionDenied(true));

    render(
      <Provider store={store}>
        <Home />
      </Provider>,
    );

    await waitFor(() => expect(store.getState().sensor.viewMode).toBe('map'));
    expect(store.getState().sensor.arPermissionDenied).toBe(false);
  });

  it('does NOT fire view_mode_changed on mount (the toggle fires it inline before navigating)', async () => {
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
