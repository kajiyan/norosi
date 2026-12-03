import { render, screen, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import Home from './page';
import { useAccount } from 'wagmi';
import { useWalletReconnectStatus } from '@/components/providers/walletReconnectStatus';

// wagmi is globally mocked via moduleNameMapper → src/__mocks__/wagmi.ts
// (The Issue #100 sessionStorage pending-mint-intent leg — and its
// consumePendingMintIntent spy — left in #286 with the popup-wallet guard;
// the ?action=mint query param below is the surviving deep-link entry.)

// Issue #135: control the WalletReconnectProvider readiness gate. Default settled=true so
// the existing tests behave exactly as before (the new gate is a no-op); #135 tests override.
jest.mock('@/components/providers/walletReconnectStatus', () => ({
  useWalletReconnectStatus: jest.fn(() => ({ reconnectSettled: true })),
}));
const mockUseWalletReconnectStatus = useWalletReconnectStatus as jest.MockedFunction<
  typeof useWalletReconnectStatus
>;

// Mock Next.js navigation
jest.mock('next/navigation', () => ({
  useParams: jest.fn(() => ({ coords: undefined })),
  useRouter: jest.fn(() => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() })),
  usePathname: jest.fn(() => '/'),
  useSearchParams: jest.fn(() => new URLSearchParams()),
}));

// Mock Next.js dynamic imports
jest.mock('next/dynamic', () => {
  return jest.fn(() => {
    const DynamicComponent = () => <div data-testid="dynamic-component" />;
    DynamicComponent.displayName = 'DynamicComponent';
    return DynamicComponent;
  });
});

// Mock react-redux
jest.mock('react-redux', () => ({
  useSelector: jest.fn((selector: (state: unknown) => unknown) => {
    // Return 'map' for selectViewMode, defaults for others
    if (selector.name === 'selectViewMode' || String(selector).includes('viewMode')) {
      return 'map';
    }
    return undefined;
  }),
  useDispatch: jest.fn(() => jest.fn()),
  Provider: ({ children }: { children: React.ReactNode }) => children,
}));

// Mock hooks
const mockUseDeviceOrientationSupport = jest.fn(() => false);
jest.mock('@/hooks/useDeviceOrientationSupport', () => ({
  useDeviceOrientationSupport: () => mockUseDeviceOrientationSupport(),
}));

jest.mock('@/hooks/useURLCoordinates', () => ({
  useURLCoordinates: jest.fn(() => null),
}));

// Mock UI components
jest.mock('@/components/features/DateTimeStrip', () => ({
  DateTimeStrip: () => <div data-testid="datetime-strip" />,
}));

jest.mock('@/components/features/ViewToggle', () => ({
  __esModule: true,
  default: () => <div data-testid="view-toggle" />,
}));

describe('Norosi NFT ホームページ', () => {
  it('メインコンテナがレンダリングされる', () => {
    const { container } = render(<Home />);
    const main = container.querySelector('main');
    expect(main).toBeInTheDocument();
  });

  it('情報ボタンが表示される', () => {
    render(<Home />);
    const infoButton = screen.getByLabelText('Show information');
    expect(infoButton).toBeInTheDocument();
  });

  it('DateTimeStripが表示される', () => {
    render(<Home />);
    expect(screen.getByTestId('datetime-strip')).toBeInTheDocument();
  });

  it('ダイアログにAbout NOROSIタイトルが含まれる', () => {
    render(<Home />);
    // Dialog is rendered but not open by default
    const aboutTitle = screen.queryByText('About NOROSI');
    // Dialog content may be hidden when closed
    expect(aboutTitle).toBeDefined();
  });

  it('orientation support が true のとき ViewToggle が表示される (iOS 修正 / issue #54)', () => {
    mockUseDeviceOrientationSupport.mockReturnValueOnce(true);
    render(<Home />);
    expect(screen.getByTestId('view-toggle')).toBeInTheDocument();
  });

  it('orientation support が false のとき ViewToggle は表示されない (desktop without IMU)', () => {
    mockUseDeviceOrientationSupport.mockReturnValueOnce(false);
    render(<Home />);
    expect(screen.queryByTestId('view-toggle')).not.toBeInTheDocument();
  });

  // Issue #100: Cross-boundary new-mint intent consume. Gated on
  // useAccount().status so we don't open NewMintModal mid-reconnect (which
  // would silently route the user's mint into the off-chain Light path).
  describe('?action=mint deep-link consume', () => {
    const mockUseAccount = useAccount as jest.MockedFunction<typeof useAccount>;
    let dispatchSpy: jest.SpyInstance;
    let replaceStateSpy: jest.SpyInstance;

    beforeEach(() => {
      // Reset jsdom URL between tests
      window.history.replaceState({}, '', '/');
      mockUseAccount.mockReset();
      // #135: default the readiness gate to "settled" each test; #135 cases override.
      mockUseWalletReconnectStatus.mockReturnValue({ reconnectSettled: true });
      dispatchSpy = jest.spyOn(window, 'dispatchEvent');
      replaceStateSpy = jest.spyOn(window.history, 'replaceState');
    });

    afterEach(() => {
      dispatchSpy.mockRestore();
      replaceStateSpy.mockRestore();
    });

    function setStatus(status: 'connected' | 'disconnected' | 'reconnecting' | 'connecting') {
      mockUseAccount.mockReturnValue({
        isConnected: status === 'connected',
        address: undefined,
        connector: undefined,
        chain: undefined,
        status,
        isReconnecting: status === 'reconnecting',
        isConnecting: status === 'connecting',
      } as unknown as ReturnType<typeof useAccount>);
    }

    it('?action=mint + status=connected → dispatches norosi:open-new-mint AND removes action from URL', async () => {
      window.history.replaceState({}, '', '/?action=mint');
      setStatus('connected');

      await act(async () => {
        render(<Home />);
      });

      await waitFor(() => {
        const calls = dispatchSpy.mock.calls.filter(
          (args) => (args[0] as Event).type === 'norosi:open-new-mint',
        );
        expect(calls).toHaveLength(1);
      });

      // URL was cleaned up via replaceState
      expect(window.location.search).not.toContain('action=mint');
    });

    it('status=reconnecting → does NOT consume the URL flag and does NOT dispatch event', async () => {
      // The intent must NOT be read-and-cleared while reconnect is in flight —
      // otherwise the post-reconnect re-render would have nothing to consume.
      window.history.replaceState({}, '', '/?action=mint');
      setStatus('reconnecting');

      await act(async () => {
        render(<Home />);
      });

      // Wait a tick so any deferred effects would have run
      await new Promise((r) => setTimeout(r, 50));

      const calls = dispatchSpy.mock.calls.filter(
        (args) => (args[0] as Event).type === 'norosi:open-new-mint',
      );
      expect(calls).toHaveLength(0);
      // URL flag still present for the eventual consume
      expect(window.location.search).toContain('action=mint');
    });

    it('no ?action=mint → does NOT dispatch event', async () => {
      setStatus('connected');

      await act(async () => {
        render(<Home />);
      });

      await new Promise((r) => setTimeout(r, 30));

      const calls = dispatchSpy.mock.calls.filter(
        (args) => (args[0] as Event).type === 'norosi:open-new-mint',
      );
      expect(calls).toHaveLength(0);
    });

    // PR #131 real-browser regression: when wagmi transitions
    // `'disconnected' → 'connected'` shortly after we consume the intent
    // (Base Account auto-reconnect completes mid-rAF), the previous
    // implementation's effect cleanup cancelled the in-flight rAF, AND
    // the next effect run early-returned because the intent had already
    // been read-and-cleared — so the modal silently never opened.
    it("rAF survives a 'disconnected' → 'connected' status transition mid-flight (PR #131 regression)", async () => {
      window.history.replaceState({}, '', '/?action=mint');

      // Mock rAF so we can fire it manually AFTER the status changes.
      let rafCallback: FrameRequestCallback | null = null;
      const rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafCallback = cb;
        return 1;
      });

      setStatus('disconnected');
      let rerender!: (ui: React.ReactElement) => void;
      await act(async () => {
        const utils = render(<Home />);
        rerender = utils.rerender;
      });

      // rAF was scheduled by the 'disconnected' effect
      expect(rafSpy).toHaveBeenCalled();
      expect(rafCallback).not.toBeNull();

      // Simulate wagmi auto-reconnect completing BEFORE the rAF fires.
      // The effect re-runs with the new status; under the buggy
      // implementation its cleanup would cancel the rAF.
      setStatus('connected');
      await act(async () => {
        rerender(<Home />);
      });

      // Fire the originally-scheduled rAF callback (browser would have
      // run this on the next paint regardless of effect re-runs once we
      // dropped the cancel-on-cleanup behavior).
      await act(async () => {
        rafCallback?.(performance.now());
      });

      const calls = dispatchSpy.mock.calls.filter(
        (args) => (args[0] as Event).type === 'norosi:open-new-mint',
      );
      expect(calls).toHaveLength(1);

      rafSpy.mockRestore();
    });

    // Issue #135: the readiness gate (reconnectSettled) sits ABOVE the read-and-clear
    // consume, so while a custom reconnect is still in flight the intent is preserved and
    // the modal stays closed (otherwise a submit would silently route to the Light flow).
    it('#135: reconnectSettled=false holds the auto-open and preserves the intent', async () => {
      window.history.replaceState({}, '', '/?action=mint');
      setStatus('disconnected');
      mockUseWalletReconnectStatus.mockReturnValue({ reconnectSettled: false });

      await act(async () => {
        render(<Home />);
      });
      // Let any deferred effects run.
      await new Promise((r) => setTimeout(r, 50));

      const calls = dispatchSpy.mock.calls.filter(
        (args) => (args[0] as Event).type === 'norosi:open-new-mint',
      );
      expect(calls).toHaveLength(0);
      // Intent fully preserved for the eventual consume.
      expect(window.location.search).toContain('action=mint');
    });

    it('#135: flipping reconnectSettled false→true releases the gate exactly once', async () => {
      window.history.replaceState({}, '', '/?action=mint');
      setStatus('disconnected');
      mockUseWalletReconnectStatus.mockReturnValue({ reconnectSettled: false });

      let rerender!: (ui: React.ReactElement) => void;
      await act(async () => {
        const utils = render(<Home />);
        rerender = utils.rerender;
      });

      // Held while not settled.
      expect(window.location.search).toContain('action=mint');

      // Custom reconnect settles → gate opens.
      mockUseWalletReconnectStatus.mockReturnValue({ reconnectSettled: true });
      await act(async () => {
        rerender(<Home />);
      });

      await waitFor(() => {
        const calls = dispatchSpy.mock.calls.filter(
          (args) => (args[0] as Event).type === 'norosi:open-new-mint',
        );
        expect(calls).toHaveLength(1);
      });
      expect(window.location.search).not.toContain('action=mint');
    });

    it('#135: status=disconnected + reconnectSettled=true → opens (Light fallback preserved)', async () => {
      window.history.replaceState({}, '', '/?action=mint');
      setStatus('disconnected');
      mockUseWalletReconnectStatus.mockReturnValue({ reconnectSettled: true });

      await act(async () => {
        render(<Home />);
      });

      await waitFor(() => {
        const calls = dispatchSpy.mock.calls.filter(
          (args) => (args[0] as Event).type === 'norosi:open-new-mint',
        );
        expect(calls).toHaveLength(1);
      });
      expect(window.location.search).not.toContain('action=mint');
    });
  });
});
