import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import ViewToggle from '../ViewToggle';
import { createTestStore } from '@/test-utils/createTestStore';
import { setArPermissionDenied, setArPermissionGranted } from '@/lib/slices/sensorSlice';

// next/navigation mocks
let mockPathname = '/';
let mockParams: { coords?: string[] } = {};

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useParams: () => mockParams,
}));

// arBoundary helper mock — verifies the cross-COI-boundary hard navigation
// (window.location.assign) is invoked instead of soft router.push(), and
// the iOS permission handoff is persisted across the reload.
// See lib/navigation/arBoundary.ts for the underlying rationale.
const mockHardNavigate = jest.fn();
const mockSetIosPermissionHandoff = jest.fn();
jest.mock('@/lib/navigation/arBoundary', () => {
  const actual = jest.requireActual('@/lib/navigation/arBoundary');
  return {
    ...actual,
    hardNavigate: (path: string) => mockHardNavigate(path),
    setIosPermissionHandoff: () => mockSetIosPermissionHandoff(),
  };
});

/**
 * Issue #54 — iOS で AR↔Map 切替時に native motion permission を preflight する。
 * Issue #80 — AR は独立 route (`/ar`) に分離され、ViewToggle は hard navigation で
 *             COOP/COEP の異なるルート境界をまたぐ (soft nav だと crossOriginIsolated が
 *             更新されないため、PR-γ で観測された WASM single-thread fallback が継続する)。
 */
// Since the ONNX removal (`onnx-skyseg-final` tag) there is a single AR route
// (renamed back to /ar after the migration), so the Map→AR target is
// engine-independent.
const AR_PREFIX = '/ar';

describe('ViewToggle', () => {
  let originalDOE: typeof window.DeviceOrientationEvent | undefined;

  beforeEach(() => {
    originalDOE = (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent })
      .DeviceOrientationEvent;
    mockHardNavigate.mockClear();
    mockSetIosPermissionHandoff.mockClear();
    window.sessionStorage.clear();
    mockPathname = '/';
    mockParams = {};
  });

  afterEach(() => {
    if (originalDOE) {
      (
        window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
      ).DeviceOrientationEvent = originalDOE;
    } else {
      delete (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent })
        .DeviceOrientationEvent;
    }
  });

  function setupIOSStub(requestPermission: jest.Mock): void {
    const stub =
      function DeviceOrientationEvent() {} as unknown as typeof window.DeviceOrientationEvent & {
        requestPermission: jest.Mock;
      };
    stub.requestPermission = requestPermission;
    (
      window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
    ).DeviceOrientationEvent = stub;
  }

  function setupNonIOSStub(): void {
    const stub =
      function DeviceOrientationEvent() {} as unknown as typeof window.DeviceOrientationEvent;
    (
      window as unknown as { DeviceOrientationEvent: typeof DeviceOrientationEvent }
    ).DeviceOrientationEvent = stub;
  }

  function renderWithStore() {
    const store = createTestStore();
    const dispatchSpy = jest.spyOn(store, 'dispatch');
    const utils = render(
      <Provider store={store}>
        <ViewToggle />
      </Provider>,
    );
    return { ...utils, store, dispatchSpy };
  }

  it('iOS + granted: dispatches setArPermissionDenied(false), setArPermissionGranted(true), persists handoff, and hard-navigates to /ar', async () => {
    const requestPermission = jest.fn().mockResolvedValue('granted');
    setupIOSStub(requestPermission);

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionDenied(false));
    // Hand off the grant so DeviceOrientationControls can skip its click wait
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionGranted(true));
    // Persist the grant across the upcoming hard reload (Codex P2 on PR #98)
    expect(mockSetIosPermissionHandoff).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockHardNavigate).toHaveBeenCalledWith(AR_PREFIX));
  });

  it('iOS + denied: dispatches setArPermissionDenied(true), setArPermissionGranted(false), does NOT persist handoff or navigate', async () => {
    const requestPermission = jest.fn().mockResolvedValue('denied');
    setupIOSStub(requestPermission);

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionDenied(true));
    // Symmetric reset so a previously-granted session is cleared
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionGranted(false));
    expect(mockSetIosPermissionHandoff).not.toHaveBeenCalled();
    expect(mockHardNavigate).not.toHaveBeenCalled();
  });

  it('iOS + thrown error: dispatches setArPermissionDenied(true) and setArPermissionGranted(false), does NOT navigate', async () => {
    const requestPermission = jest.fn().mockRejectedValue(new Error('boom'));
    setupIOSStub(requestPermission);

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionDenied(true)));
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionGranted(false));
    expect(mockHardNavigate).not.toHaveBeenCalled();
  });

  it('non-iOS (requestPermission missing): hard-navigates to /ar immediately without permission dispatches or handoff', async () => {
    setupNonIOSStub();

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(mockHardNavigate).toHaveBeenCalledWith(AR_PREFIX));
    expect(dispatchSpy).not.toHaveBeenCalledWith(setArPermissionDenied(true));
    expect(dispatchSpy).not.toHaveBeenCalledWith(setArPermissionDenied(false));
    // Non-iOS path has no DeviceOrientation gesture to hand off
    expect(mockSetIosPermissionHandoff).not.toHaveBeenCalled();
  });

  it('AR route -> Map: hard-navigates to / without permission preflight', async () => {
    const requestPermission = jest.fn();
    setupIOSStub(requestPermission);
    mockPathname = '/ar';

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Map view' }));

    expect(requestPermission).not.toHaveBeenCalled();
    await waitFor(() => expect(mockHardNavigate).toHaveBeenCalledWith('/'));
  });

  it('preserves coords segment: / + @lat,lon → hard-navigate to /ar/@lat,lon', async () => {
    setupNonIOSStub();
    mockParams = { coords: ['@35.6762,139.6503'] };

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() =>
      expect(mockHardNavigate).toHaveBeenCalledWith(`${AR_PREFIX}/@35.6762,139.6503`),
    );
  });

  it('preserves coords segment: /ar/@lat,lon → hard-navigate to /@lat,lon', async () => {
    setupNonIOSStub();
    mockPathname = '/ar/@35.6762,139.6503';
    mockParams = { coords: ['@35.6762,139.6503'] };

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Map view' }));

    await waitFor(() => expect(mockHardNavigate).toHaveBeenCalledWith('/@35.6762,139.6503'));
  });

  // Analytics: the toggle hard-navigates, so view_mode_changed cannot be fired
  // inline (it would race the page teardown). Instead it persists a pending
  // transition that the destination page replays on mount. These assert the
  // pending payload is written before the hard navigation, in both directions.
  it('Map→AR: persists pending view_mode_changed (map→ar) before hard-navigation', async () => {
    setupNonIOSStub();

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(mockHardNavigate).toHaveBeenCalledWith(AR_PREFIX));
    expect(window.sessionStorage.getItem('norosi.pendingViewModeChanged')).toBe(
      JSON.stringify({ from: 'map', to: 'ar' }),
    );
  });

  it('AR→Map: persists pending view_mode_changed (ar→map) before hard-navigation', async () => {
    const requestPermission = jest.fn();
    setupIOSStub(requestPermission);
    mockPathname = '/ar';

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Map view' }));

    await waitFor(() => expect(mockHardNavigate).toHaveBeenCalledWith('/'));
    expect(window.sessionStorage.getItem('norosi.pendingViewModeChanged')).toBe(
      JSON.stringify({ from: 'ar', to: 'map' }),
    );
  });
});
