import { renderHook, waitFor } from '@testing-library/react';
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
    expect(window.localStorage.setItem).toHaveBeenCalledWith('norosi-wallet-connected', 'true');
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
    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connected');
  });

  it('should initialize from localStorage and maintain state when connected', async () => {
    mockLocalStorage['norosi-wallet-connected'] = 'true';
    mockLocalStorage['norosi-wallet-connector'] = 'injected';

    // Mock as connected with matching connector to test localStorage reading
    mockUseAccount.mockReturnValue({
      isConnected: true,
      connector: mockConnector,
    } as unknown as ReturnType<typeof useAccount>);

    const { result } = renderHook(() => useConnectionPersistence());

    // When connected, the hook should quickly update to show connected state
    // (either from initial localStorage read or from the connected effect)
    await waitFor(() => {
      expect(result.current.wasConnected).toBe(true);
      expect(result.current.lastConnectorId).toBe('injected');
    });

    // Verify localStorage was updated for the connected state
    expect(window.localStorage.setItem).toHaveBeenCalledWith('norosi-wallet-connector', 'injected');
    expect(window.localStorage.setItem).toHaveBeenCalledWith('norosi-wallet-connected', 'true');
  });

  it('should read from localStorage on mount but clear when disconnected', async () => {
    mockLocalStorage['norosi-wallet-connected'] = 'true';
    mockLocalStorage['norosi-wallet-connector'] = 'injected';

    // Start disconnected to test that localStorage is read but then cleared
    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    const { result } = renderHook(() => useConnectionPersistence());

    // Should always show disconnected state when not connected, regardless of localStorage
    expect(result.current.wasConnected).toBe(false);
    expect(result.current.lastConnectorId).toBe(null);

    // Wait to ensure effects have run
    await waitFor(
      () => {
        expect(result.current.wasConnected).toBe(false);
        expect(result.current.lastConnectorId).toBe(null);
      },
      { timeout: 100 },
    );
  });

  it('should return false when no previous connection stored', () => {
    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    const { result } = renderHook(() => useConnectionPersistence());

    expect(result.current.wasConnected).toBe(false);
    expect(result.current.lastConnectorId).toBe(null);
  });

  it('should handle server-side rendering gracefully', () => {
    const originalWindow = global.window;
    delete (global as unknown as { window: unknown }).window;

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    const { result } = renderHook(() => useConnectionPersistence());

    expect(result.current.wasConnected).toBe(false);
    expect(result.current.lastConnectorId).toBe(null);

    global.window = originalWindow;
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

  // Issue #100: sticky LAST_CONNECTOR_HINT is written on successful connect
  // (alongside WALLET_CONNECTOR) but never cleared on disconnect — so the
  // AR popup-wallet guard can detect users whose Base Account SDK silently
  // failed under /ar's same-origin COOP.

  it('writes LAST_CONNECTOR_HINT alongside WALLET_CONNECTOR when connected', () => {
    mockUseAccount.mockReturnValue({
      isConnected: true,
      connector: mockConnector,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'norosi-wallet-connector-hint',
      'injected',
    );
  });

  it('does NOT remove LAST_CONNECTOR_HINT when disconnected (sticky)', () => {
    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connector');
    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connected');
    // sticky hint must survive disconnect
    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connector-hint');
  });

  it('migrates existing WALLET_CONNECTOR to LAST_CONNECTOR_HINT on mount when hint is empty', () => {
    // Pre-PR state: user already has WALLET_CONNECTOR='baseAccount' but no hint.
    mockLocalStorage['norosi-wallet-connector'] = 'baseAccount';
    mockLocalStorage['norosi-wallet-connected'] = 'true';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    // Migration must run BEFORE the disconnect branch clears WALLET_CONNECTOR
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'norosi-wallet-connector-hint',
      'baseAccount',
    );
  });

  it('migration does NOT overwrite an existing hint', () => {
    // User has both old WALLET_CONNECTOR and a more recent hint — hint wins.
    mockLocalStorage['norosi-wallet-connector'] = 'baseAccount';
    mockLocalStorage['norosi-wallet-connector-hint'] = 'walletConnect';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence());

    // Should NOT call setItem with hint key during migration (only the
    // disconnect branch may write other keys, but never the hint).
    const hintWrites = (window.localStorage.setItem as jest.Mock).mock.calls.filter(
      (args) => args[0] === 'norosi-wallet-connector-hint',
    );
    expect(hintWrites).toHaveLength(0);
  });

  // Issue #169: with reconnectOnMount=false the initial isConnected=false frame must NOT
  // wipe the reconnect hint before the (condition-gated) useWalletReconnect can read it.
  it('#169: clearOnDisconnect=false keeps WALLET_CONNECTOR/WALLET_CONNECTED (unresolved)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';
    mockLocalStorage['norosi-wallet-connected'] = 'true';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    // enabled=false (no save), clearOnDisconnect=false (pre-resolution).
    renderHook(() => useConnectionPersistence(false, false));

    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connector');
    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connected');
    // The reconnect hint survives for useWalletReconnect to read after the condition resolves.
    expect(mockLocalStorage['norosi-wallet-connector']).toBe('injected');
  });

  it('#169: clearOnDisconnect=true clears on disconnect (resolved / normal)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';
    mockLocalStorage['norosi-wallet-connected'] = 'true';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence(true, true));

    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connector');
    expect(window.localStorage.removeItem).toHaveBeenCalledWith('norosi-wallet-connected');
  });

  // Issue #135: while a connect/reconnect is IN FLIGHT (isConnected=false but isConnecting or
  // isReconnecting true), the reconnect hint must survive — the custom useWalletReconnect stands
  // down during this window (its `!isConnecting` guard), so wiping it here would leave the
  // post-failure fallback with nothing and silently route a mint into the Light flow. Pairs with
  // useWalletReconnect's stand-down. Only a genuine terminal disconnect should clear the hint.
  it('#135: does NOT clear the reconnect hint while wagmi is connecting (in flight)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';
    mockLocalStorage['norosi-wallet-connected'] = 'true';

    mockUseAccount.mockReturnValue({
      isConnected: false,
      isConnecting: true,
      isReconnecting: false,
      connector: undefined,
    } as unknown as ReturnType<typeof useAccount>);

    renderHook(() => useConnectionPersistence(true, true));

    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connector');
    expect(window.localStorage.removeItem).not.toHaveBeenCalledWith('norosi-wallet-connected');
    expect(mockLocalStorage['norosi-wallet-connector']).toBe('injected');
  });

  it('#135: does NOT clear the reconnect hint while wagmi is reconnecting (in flight)', () => {
    mockLocalStorage['norosi-wallet-connector'] = 'injected';
    mockLocalStorage['norosi-wallet-connected'] = 'true';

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
