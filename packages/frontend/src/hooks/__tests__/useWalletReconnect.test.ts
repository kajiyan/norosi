import { renderHook, waitFor, act } from '@testing-library/react';
import { useWalletReconnect } from '../useWalletReconnect';
import { useAccount, useReconnect } from 'wagmi';

jest.mock('wagmi', () => ({
  createConfig: jest.fn((config) => config),
  http: jest.fn((url) => ({ url })),
  createStorage: jest.fn((config) => config),
  useAccount: jest.fn(),
  useReconnect: jest.fn(),
}));

const mockUseAccount = useAccount as jest.MockedFunction<typeof useAccount>;
const mockUseReconnect = useReconnect as jest.MockedFunction<typeof useReconnect>;

describe('useWalletReconnect', () => {
  // #135: the hook awaits `reconnectAsync` (mutateAsync), not `reconnect` (mutate).
  const mockReconnectAsync = jest.fn();
  const mockConnectors = [
    { id: 'injected', name: 'MetaMask' },
    { id: 'walletConnect', name: 'WalletConnect' },
  ];

  beforeEach(() => {
    jest.clearAllMocks();

    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: jest.fn(),
        setItem: jest.fn(),
        removeItem: jest.fn(),
      },
      writable: true,
    });

    // Default: reconnect resolves immediately with no connections.
    mockReconnectAsync.mockResolvedValue([]);
    mockUseReconnect.mockReturnValue({
      reconnectAsync: mockReconnectAsync,
      connectors: mockConnectors,
    } as unknown as ReturnType<typeof useReconnect>);
  });

  function setAccount(
    over: Partial<{ isConnected: boolean; isReconnecting: boolean; isConnecting: boolean }>,
  ) {
    mockUseAccount.mockReturnValue({
      isConnected: false,
      isReconnecting: false,
      isConnecting: false,
      ...over,
    } as unknown as ReturnType<typeof useAccount>);
  }

  it('should not attempt reconnection when already connected', () => {
    setAccount({ isConnected: true });

    const { result } = renderHook(() => useWalletReconnect());

    expect(result.current.isReconnecting).toBe(false);
    expect(result.current.hasAttemptedReconnect).toBe(false);
    expect(mockReconnectAsync).not.toHaveBeenCalled();
  });

  it('should not attempt reconnection when already reconnecting', () => {
    setAccount({ isReconnecting: true });

    const { result } = renderHook(() => useWalletReconnect());

    expect(result.current.isReconnecting).toBe(true);
    expect(result.current.hasAttemptedReconnect).toBe(false);
    expect(mockReconnectAsync).not.toHaveBeenCalled();
  });

  // #135: the core sets status='connecting' (not 'reconnecting') when there's no prior
  // `current` connection (e.g. native reconnect on mount). The hook must stand down then.
  it('#135: should not attempt reconnection while wagmi is connecting', () => {
    setAccount({ isConnecting: true });

    const { result } = renderHook(() => useWalletReconnect());

    expect(result.current.hasAttemptedReconnect).toBe(false);
    expect(mockReconnectAsync).not.toHaveBeenCalled();
  });

  it('should attempt reconnection with stored connector when disconnected', async () => {
    setAccount({});

    const mockGetItem = window.localStorage.getItem as jest.Mock;
    mockGetItem.mockReturnValue('injected');

    const { result } = renderHook(() => useWalletReconnect());

    // Wait for the async reconnection attempt
    await waitFor(() => {
      expect(result.current.hasAttemptedReconnect).toBe(true);
    });

    expect(mockReconnectAsync).toHaveBeenCalledWith({
      connectors: [{ id: 'injected', name: 'MetaMask' }],
    });
  });

  it('should not attempt reconnection when no stored connector', () => {
    setAccount({});

    const mockGetItem = window.localStorage.getItem as jest.Mock;
    mockGetItem.mockReturnValue(null);

    const { result } = renderHook(() => useWalletReconnect());

    // No connector → no await; the synchronous path flips the flag immediately.
    expect(result.current.hasAttemptedReconnect).toBe(true);
    expect(mockReconnectAsync).not.toHaveBeenCalled();
  });

  it('should not attempt reconnection when stored connector not found', () => {
    setAccount({});

    const mockGetItem = window.localStorage.getItem as jest.Mock;
    mockGetItem.mockReturnValue('unknown-connector');

    const { result } = renderHook(() => useWalletReconnect());

    expect(result.current.hasAttemptedReconnect).toBe(true);
    expect(mockReconnectAsync).not.toHaveBeenCalled();
  });

  it('should only attempt reconnection once', () => {
    setAccount({});

    const mockGetItem = window.localStorage.getItem as jest.Mock;
    mockGetItem.mockReturnValue('injected');

    const { rerender } = renderHook(() => useWalletReconnect());

    expect(mockReconnectAsync).toHaveBeenCalledTimes(1);

    rerender();

    expect(mockReconnectAsync).toHaveBeenCalledTimes(1);
  });

  // #135: hasAttemptedReconnect must mean "reconnect SETTLED", not "reconnect fired".
  // With `reconnectAsync` the await holds until wagmi reaches a terminal status.
  it('#135: keeps hasAttemptedReconnect=false while reconnectAsync is pending, then true on resolve', async () => {
    setAccount({});
    (window.localStorage.getItem as jest.Mock).mockReturnValue('injected');

    let resolveReconnect: (value: unknown) => void = () => {};
    mockReconnectAsync.mockReturnValue(
      new Promise((resolve) => {
        resolveReconnect = resolve;
      }),
    );

    const { result } = renderHook(() => useWalletReconnect());

    // Reconnect fired but not settled → still false.
    await waitFor(() => expect(mockReconnectAsync).toHaveBeenCalledTimes(1));
    expect(result.current.hasAttemptedReconnect).toBe(false);

    await act(async () => {
      resolveReconnect([]);
    });

    expect(result.current.hasAttemptedReconnect).toBe(true);
  });

  it('#135: sets hasAttemptedReconnect=true and clears storage when reconnectAsync rejects', async () => {
    setAccount({});
    (window.localStorage.getItem as jest.Mock).mockReturnValue('injected');
    const mockRemoveItem = window.localStorage.removeItem as jest.Mock;

    mockReconnectAsync.mockRejectedValue(new Error('connector unavailable'));

    const { result } = renderHook(() => useWalletReconnect());

    await waitFor(() => expect(result.current.hasAttemptedReconnect).toBe(true));
    expect(result.current.reconnectionError).toBe('connector unavailable');
    expect(mockRemoveItem).toHaveBeenCalledWith('norosi-wallet-connector');
    expect(mockRemoveItem).toHaveBeenCalledWith('norosi-wallet-connected');
  });

  // #135: re-entrancy guard. An `enabled: true→false→true` flip forces the effect to
  // re-run (deps change) while the first reconnectAsync is still pending and
  // hasAttemptedReconnect is still false — without `attemptInFlightRef` this would fire a
  // second reconnect. (Same re-entry as React StrictMode's mount double-invoke in dev.)
  it('#135: re-entrancy guard prevents a double attempt while one is in flight', async () => {
    setAccount({});
    (window.localStorage.getItem as jest.Mock).mockReturnValue('injected');

    let resolveReconnect: (value: unknown) => void = () => {};
    mockReconnectAsync.mockReturnValue(
      new Promise((resolve) => {
        resolveReconnect = resolve;
      }),
    );

    const { result, rerender } = renderHook(({ enabled }) => useWalletReconnect(enabled), {
      initialProps: { enabled: true },
    });

    await waitFor(() => expect(mockReconnectAsync).toHaveBeenCalledTimes(1));
    expect(result.current.hasAttemptedReconnect).toBe(false);

    // Force the effect to re-run while the first attempt is still in flight.
    rerender({ enabled: false });
    rerender({ enabled: true });

    expect(mockReconnectAsync).toHaveBeenCalledTimes(1);
    expect(result.current.hasAttemptedReconnect).toBe(false);

    await act(async () => {
      resolveReconnect([]);
    });

    expect(result.current.hasAttemptedReconnect).toBe(true);
  });

  // Issue #169: `enabled` gates the reconnect (off for condition A and until the
  // experiment condition resolves; on for conditions B/C and the normal app).
  it('#169: does NOT reconnect when enabled=false (condition A / unresolved)', () => {
    setAccount({});

    const mockGetItem = window.localStorage.getItem as jest.Mock;
    mockGetItem.mockReturnValue('injected'); // stored connector present...

    const { result } = renderHook(() => useWalletReconnect(false));

    // ...but disabled → no attempt, no reconnect.
    expect(mockReconnectAsync).not.toHaveBeenCalled();
    expect(result.current.hasAttemptedReconnect).toBe(false);
  });

  it('#169: reconnects from the stored connector when enabled=true (B/C / resolved)', async () => {
    setAccount({});

    const mockGetItem = window.localStorage.getItem as jest.Mock;
    mockGetItem.mockReturnValue('injected');

    const { result } = renderHook(() => useWalletReconnect(true));

    await waitFor(() => {
      expect(result.current.hasAttemptedReconnect).toBe(true);
    });

    expect(mockReconnectAsync).toHaveBeenCalledWith({
      connectors: [{ id: 'injected', name: 'MetaMask' }],
    });
  });
});
