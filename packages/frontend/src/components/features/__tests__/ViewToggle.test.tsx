import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import ViewToggle from '../ViewToggle';
import { createTestStore } from '@/test-utils/createTestStore';
import { setArPermissionDenied, setLastMapViewport } from '@/lib/slices/sensorSlice';
import { tracker } from '@/lib/analytics';
import { AR_ENGINE } from '@/lib/navigation/arBoundary';

// next/navigation mocks. next-intl's createNavigation wraps these, so the real
// locale prefixing (`/en/ar` vs the unprefixed Japanese `/ar`) runs on top of
// the mocked router — the assertions below check the final, prefixed paths.
let mockPathname = '/';
/** The route under test: next-intl's usePathname (locale stripped by its wrapper) AND the
 *  browser URL, which ViewToggle reads the position from. */
const atPath = (p: string) => {
  mockPathname = p;
  window.history.replaceState(null, '', p);
};
const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush, replace: mockReplace, prefetch: jest.fn() }),
}));

/**
 * Issue #54 — iOS で AR↔Map 切替時に native motion permission を preflight する。
 * Issue #386 — Map ⇄ AR はクライアント遷移（router.push）。全ルートのヘッダが同一に
 *              なったので、COOP/CSP 境界のためのフルロードは不要になった。
 */
// Since the ONNX removal (`onnx-skyseg-final` tag) there is a single AR route
// (renamed back to /ar after the migration), so the Map→AR target is
// engine-independent. These tests run in English, whose pages live under /en.
const EN = '/en';
const AR_PREFIX = `${EN}/ar`;

const viewModeChanged = (from: 'map' | 'ar', to: 'map' | 'ar') => ({
  from_mode: from,
  to_mode: to,
  ar_engine: AR_ENGINE,
});

describe('ViewToggle', () => {
  let originalDOE: typeof window.DeviceOrientationEvent | undefined;
  let trackSpy: jest.SpyInstance;

  beforeEach(() => {
    originalDOE = (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent })
      .DeviceOrientationEvent;
    mockPush.mockClear();
    mockReplace.mockClear();
    trackSpy = jest.spyOn(tracker, 'track').mockImplementation(() => {});
    atPath(EN);
  });

  afterEach(() => {
    trackSpy.mockRestore();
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

  function renderWithStore(locale: 'en' | 'ja' = 'en') {
    const store = createTestStore();
    const dispatchSpy = jest.spyOn(store, 'dispatch');
    const utils = render(
      <NextIntlClientProvider locale={locale} messages={clientMessages(locale)}>
        <Provider store={store}>
          <ViewToggle />
        </Provider>
      </NextIntlClientProvider>,
    );
    return { ...utils, store, dispatchSpy };
  }

  it('iOS + granted: dispatches setArPermissionDenied(false) and navigates to /ar', async () => {
    const requestPermission = jest.fn().mockResolvedValue('granted');
    setupIOSStub(requestPermission);

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionDenied(false));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(AR_PREFIX));
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('iOS + denied: dispatches setArPermissionDenied(true), does NOT navigate or track', async () => {
    const requestPermission = jest.fn().mockResolvedValue('denied');
    setupIOSStub(requestPermission);

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
    expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionDenied(true));
    expect(mockPush).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
  });

  it('iOS + thrown error: dispatches setArPermissionDenied(true), does NOT navigate', async () => {
    const requestPermission = jest.fn().mockRejectedValue(new Error('boom'));
    setupIOSStub(requestPermission);

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(dispatchSpy).toHaveBeenCalledWith(setArPermissionDenied(true)));
    expect(mockPush).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
  });

  it('non-iOS (requestPermission missing): navigates to /ar immediately without permission dispatches', async () => {
    setupNonIOSStub();

    const { dispatchSpy } = renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(AR_PREFIX));
    expect(dispatchSpy).not.toHaveBeenCalledWith(setArPermissionDenied(true));
    expect(dispatchSpy).not.toHaveBeenCalledWith(setArPermissionDenied(false));
  });

  it('AR route -> Map: navigates to / without permission preflight', async () => {
    const requestPermission = jest.fn();
    setupIOSStub(requestPermission);
    atPath(AR_PREFIX);

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Map view' }));

    expect(requestPermission).not.toHaveBeenCalled();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(EN));
  });

  it('preserves coords segment: / + @lat,lon → /ar/@lat,lon', async () => {
    setupNonIOSStub();
    atPath(`${EN}/@35.6762,139.6503`);

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(`${AR_PREFIX}/@35.6762,139.6503`));
  });

  // The map rewrites its URL on every pan outside Next's router (useMapNavigation), so
  // the toggle reads the position from window.location, not usePathname/useParams.
  it('carries the coords the map last wrote into the URL (fractional zoom)', async () => {
    setupNonIOSStub();
    atPath(`${EN}/@34.6937,135.5023,13.25z`);

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith(`${AR_PREFIX}/@34.6937,135.5023,13.25z`),
    );
  });

  // While an NFT is selected the map's URL is `/?select=<tokenId>` with no position.
  it('selected NFT, map moved: carries the last saved viewport into AR', async () => {
    setupNonIOSStub();
    window.history.replaceState(null, '', '/en?select=356812000139767100');
    const { store } = renderWithStore();
    store.dispatch(setLastMapViewport({ latitude: 35.7, longitude: 139.8, zoom: 14.37 }));
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith(`${AR_PREFIX}/@35.700000,139.800000,14.37z`),
    );
  });

  // The map seeds the saved viewport at mount from the URL (useMapNavigation); with none
  // saved there is nothing to carry.
  it('selected NFT, no saved viewport: nothing to carry, plain /ar', async () => {
    setupNonIOSStub();
    window.history.replaceState(null, '', '/en?select=356812000139767100');
    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(AR_PREFIX));
  });

  it('preserves coords segment: /ar/@lat,lon → /@lat,lon', async () => {
    setupNonIOSStub();
    atPath(`${AR_PREFIX}/@35.6762,139.6503`);

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Map view' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(`${EN}/@35.6762,139.6503`));
  });

  // Analytics: the switch is a client-side navigation, so view_mode_changed is
  // fired inline, exactly once, BEFORE the navigation (no sessionStorage replay).
  it('Map→AR: tracks view_mode_changed (map→ar) once, before router.push', async () => {
    setupNonIOSStub();

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to AR view' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(AR_PREFIX));
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith('view_mode_changed', viewModeChanged('map', 'ar'));
    expect(trackSpy.mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
  });

  it('AR→Map: tracks view_mode_changed (ar→map) once, before router.push', async () => {
    const requestPermission = jest.fn();
    setupIOSStub(requestPermission);
    atPath(AR_PREFIX);

    renderWithStore();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Map view' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(EN));
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith('view_mode_changed', viewModeChanged('ar', 'map'));
    expect(trackSpy.mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
  });

  describe('Japanese (the default, unprefixed)', () => {
    it('/ar is recognized as AR and returns to the Japanese map, coords kept', async () => {
      setupNonIOSStub();
      atPath('/ar/@35.6,139.7,16z');

      renderWithStore('ja');
      await userEvent.click(screen.getByRole('button', { name: '地図に切り替える' }));

      await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/@35.6,139.7,16z'));
    });

    it('/ goes to the Japanese AR route', async () => {
      setupNonIOSStub();
      atPath('/');

      renderWithStore('ja');
      await userEvent.click(screen.getByRole('button', { name: 'ARに切り替える' }));

      await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/ar'));
    });
  });
});
