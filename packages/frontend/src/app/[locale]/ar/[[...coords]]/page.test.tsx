import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import ArPage from './page';
import { createTestStore } from '@/test-utils/createTestStore';
import { setArPermissionDenied, setViewMode } from '@/lib/slices/sensorSlice';
import { tracker } from '@/lib/analytics';
import { AR_ENGINE } from '@/lib/navigation/arBoundary';

// next/navigation: next-intl's createNavigation wraps these, so the real locale
// prefixing runs on top of the mocked router (RTL renders in English → `/en…`).
let mockParams: { coords?: string[] } = {};
const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
  useParams: () => mockParams,
  usePathname: () => '/en/ar',
  useRouter: () => ({ push: mockPush, replace: mockReplace, prefetch: jest.fn() }),
}));
jest.mock(
  'next/dynamic',
  () => () =>
    function ArView() {
      return <div data-testid="ar-view" />;
    },
);
jest.mock('@/components/features/ViewToggle', () => ({
  __esModule: true,
  default: () => <button type="button">Switch to Map view</button>,
}));
jest.mock('@/components/features/DateTimeStrip', () => ({ DateTimeStrip: () => null }));
jest.mock('@/hooks/useTimingTracker', () => ({ useTimingTracker: () => undefined }));

function renderPage(store = createTestStore()) {
  const utils = render(
    <Provider store={store}>
      <ArPage />
    </Provider>,
  );
  return { ...utils, store };
}

beforeEach(() => {
  mockParams = {};
  mockPush.mockClear();
  mockReplace.mockClear();
});

describe('AR page — the way back to the map', () => {
  it('always shows the Map toggle, without checking for motion sensors', () => {
    renderPage();
    expect(screen.getByRole('button', { name: 'Switch to Map view' })).toBeInTheDocument();
  });
});

describe('AR page — taps reach the engine canvas (HUD over the scene)', () => {
  // The <a-scene> lives in a body-level host BEHIND <main>; the transparent full-viewport
  // layers must not swallow taps, only the controls may (Codex P1 on #389).
  it('<main> is pointer-events-none and both top controls opt back in', () => {
    renderPage();
    expect(screen.getByRole('main')).toHaveClass('pointer-events-none');
    for (const name of ['Switch to Map view', 'Show information']) {
      const control = screen.getByRole('button', { name });
      expect(control.closest('.pointer-events-auto')).not.toBeNull();
    }
  });
});

describe('AR page — Information button', () => {
  it('sends norosi:open-info; the dialog itself lives in ClientLayout (InfoDialogHost)', async () => {
    const onOpenInfo = jest.fn();
    window.addEventListener('norosi:open-info', onOpenInfo);
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Show information' }));
    window.removeEventListener('norosi:open-info', onOpenInfo);
    expect(onOpenInfo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

// Map ⇄ AR is a client-side navigation (Issue #386): Redux survives the switch,
// so the page must start clean and its fallback must navigate with the router.
describe('AR page — route-level fallback to the map', () => {
  let trackSpy: jest.SpyInstance;
  beforeEach(() => {
    trackSpy = jest.spyOn(tracker, 'track').mockImplementation(() => {});
  });
  afterEach(() => trackSpy.mockRestore());

  it('a stale denial from an earlier fallback is cleared on entry instead of bouncing the user back', async () => {
    const store = createTestStore();
    store.dispatch(setViewMode('map')); // what the Map page left behind
    store.dispatch(setArPermissionDenied(true)); // …and an earlier AR fallback

    renderPage(store);

    await waitFor(() => expect(store.getState().sensor.viewMode).toBe('ar'));
    expect(store.getState().sensor.arPermissionDenied).toBe(false);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
  });

  it('a permission denial while in AR replaces the entry with the map (coords kept) and tracks ar→map once', async () => {
    mockParams = { coords: ['@35.6,139.7,16z'] };
    const { store } = renderPage();
    await waitFor(() => expect(store.getState().sensor.viewMode).toBe('ar'));

    act(() => {
      store.dispatch(setArPermissionDenied(true));
    });

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/en/@35.6,139.7,16z'));
    expect(mockPush).not.toHaveBeenCalled();
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith('view_mode_changed', {
      from_mode: 'ar',
      to_mode: 'map',
      ar_engine: AR_ENGINE,
    });
    expect(trackSpy.mock.invocationCallOrder[0]).toBeLessThan(
      mockReplace.mock.invocationCallOrder[0],
    );
  });

  it('leaving AR by any route puts Redux back to the map mode on unmount (periodic cache cleanup resumes)', async () => {
    const { store, unmount } = renderPage();
    await waitFor(() => expect(store.getState().sensor.viewMode).toBe('ar'));

    unmount(); // a Bar link to /collection, browser Back, the toggle — no Map page need mount

    expect(store.getState().sensor.viewMode).toBe('map');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('a subsystem asking for the map view (setViewMode) also leaves via router.replace', async () => {
    const { store } = renderPage();
    await waitFor(() => expect(store.getState().sensor.viewMode).toBe('ar'));

    act(() => {
      store.dispatch(setViewMode('map')); // e.g. the WebGL context-loss threshold
    });

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/en'));
  });
});
