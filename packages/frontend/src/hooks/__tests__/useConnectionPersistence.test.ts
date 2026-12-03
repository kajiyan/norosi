import { renderHook } from '@testing-library/react';
import { useConnectionPersistence } from '../useConnectionPersistence';
import { useAccount } from 'wagmi';

jest.mock('wagmi', () => ({
  createConfig: jest.fn((config) => config),
  http: jest.fn((url) => ({ url })),
  createStorage: jest.fn((config) => config),
  useAccount: jest.fn(),
}));

const mockUseAccount = useAccount as jest.MockedFunction<typeof useAccount>;

// Create a minimal Connector mock - only the properties actually used by the hook
const createMockConnector = (id: string, name: string) => ({
  id,
  name,
  // Additional required Connector properties (mocked)
  type: 'injected' as const,
  connect: jest.fn(),
  disconnect: jest.fn(),
  getAccounts: jest.fn(),
  getChainId: jest.fn(),
  isAuthorized: jest.fn(),
  getProvider: jest.fn(),
  onAccountsChanged: jest.fn(),
  onChainChanged: jest.fn(),
  onConnect: jest.fn(),
  onDisconnect: jest.fn(),
});

describe('useConnectionPersistence', () => {
  const mockConnector = createMockConnector('injected', 'MetaMask');
  let mockLocalStorage: { [key: string]: string };

  beforeEach(() => {
    jest.clearAllMocks();
    mockLocalStorage = {};

    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: jest.fn((key: string) => mockLocalStorage[key] || null),
        setItem: jest.fn((key: string, value: string) => {
          mockLocalStorage[key] = value;
        }),
        removeItem: jest.fn((key: string) => {
          delete mockLocalStorage[key];
        }),
      },
      writable: true,
    });
  });

  it('should store connector info when connected', () => {
    mockUseAccount.mockReturnValue({
      isConnected: true,
      connector: mockConnector,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    expect(window.localStorage.setItem).toHaveBeenCalledWith('norosi-wallet-connector', 'injected');
  });

  it('should not store connector info when not connected', () => {
    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    expect(window.localStorage.setItem).not.toHaveBeenCalled();
  });

  it('should clear storage when disconnected', () => {
    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connector');
  });

  it('should update storage when connector changes', () => {
    const newConnector = createMockConnector('walletConnect', 'WalletConnect');

    mockUseAccount.mockReturnValue({
      isConnected: true,
      connector: mockConnector,
    } as unknown as ReturnType<typeof useAccount>);

    const { rerender } = renderHook(() => useConnectionPersistence());

    expect(window.localStorage.setItem).toHaveBeenCalledWith('norosi-wallet-connector', 'injected');

    mockUseAccount.mockReturnValue({
      isConnected: true,
      connector: newConnector,
    } as unknown as ReturnType<typeof useAccount>);

    rerender();

    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'norosi-wallet-connector',
      'walletConnect',
    );
  });

  // The initial isConnected=false frame must NOT wipe the reconnect hint before the
  // (1-render-delayed) useWalletReconnect can read it.
  it('clearOnDisconnect=false keeps WALLET_CONNECTOR (first render)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    // enabled=false (no save), clearOnDisconnect=false (first render).
    renderHook(() => useConnectionPersistence(false, false));

    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connector');
    // The reconnect hint survives for useWalletReconnect to read once mounted.
    expect(mockLocalStorage['norosi-wallet-connector']).toBe('injected');
  });

  it('clearOnDisconnect=true clears on disconnect (mounted)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence(true, true));

    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connector');
  });

  // Issue #135: while a connect/reconnect is IN FLIGHT (isConnected=false but isConnecting or
  // isReconnecting true), the reconnect hint must survive — the custom useWalletReconnect stands
  // down during this window (its `!isConnecting` guard), so wiping it here would leave the
  // post-failure fallback with nothing and silently route a mint into the Light flow. Pairs with
  // useWalletReconnect's stand-down. Only a genuine terminal disconnect should clear the hint.
  it('#135: does NOT clear the reconnect hint while wagmi is connecting (in flight)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      isConnecting: true,
      isReconnecting: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence(true, true));

    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connector');
    expect(mockLocalStorage['norosi-wallet-connector']).toBe('injected');
  });

  it('#135: does NOT clear the reconnect hint while wagmi is reconnecting (in flight)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      isConnecting: false,
      isReconnecting: true,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence(true, true));

    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connector');
    expect(mockLocalStorage['norosi-wallet-connector']).toBe('injected');
  });
});
