import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { WalletReconnectProvider } from './WalletReconnectProvider';
import { useWalletReconnectStatus } from './walletReconnectStatus';
import { useAccount } from 'wagmi';
import { useWalletReconnect } from '@/hooks/useWalletReconnect';
import { useExperimentCondition } from '@/lib/experiment/useExperimentCondition';

// wagmi is globally mocked via moduleNameMapper → src/__mocks__/wagmi.ts; we override
// useAccount per test below.
jest.mock('@/hooks/useWalletReconnect', () => ({
  useWalletReconnect: jest.fn(),
}));
jest.mock('@/lib/experiment/useExperimentCondition', () => ({
  useExperimentCondition: jest.fn(),
}));
// The other orchestrated hooks are pure side-effects irrelevant to the readiness signal.
jest.mock('@/hooks/useConnectionPersistence', () => ({ useConnectionPersistence: jest.fn() }));
jest.mock('@/hooks/useWalletWeatherSync', () => ({ useWalletWeatherSync: jest.fn() }));

const mockUseAccount = useAccount as jest.MockedFunction<typeof useAccount>;
const mockUseWalletReconnect = useWalletReconnect as jest.MockedFunction<typeof useWalletReconnect>;
const mockUseExperimentCondition = useExperimentCondition as jest.MockedFunction<
  typeof useExperimentCondition
>;

let renderCount = 0;
let lastStatus: ReturnType<typeof useWalletReconnectStatus> | null = null;

function Probe() {
  renderCount += 1;
  lastStatus = useWalletReconnectStatus();
  return <div data-testid="settled">{String(lastStatus.reconnectSettled)}</div>;
}

function setup(opts: {
  isConnected?: boolean;
  hasAttemptedReconnect?: boolean;
  isResolved?: boolean;
  disableWalletAutoConnect?: boolean;
}) {
  mockUseAccount.mockReturnValue({
    isConnected: opts.isConnected ?? false,
    isReconnecting: false,
    isConnecting: false,
  } as unknown as ReturnType<typeof useAccount>);

  mockUseWalletReconnect.mockReturnValue({
    isReconnecting: false,
    hasAttemptedReconnect: opts.hasAttemptedReconnect ?? false,
    reconnectionError: null,
  });

  mockUseExperimentCondition.mockReturnValue({
    isResolved: opts.isResolved ?? true,
    disableWalletAutoConnect: opts.disableWalletAutoConnect ?? false,
  } as unknown as ReturnType<typeof useExperimentCondition>);
}

describe('WalletReconnectProvider — reconnectSettled (Issue #135)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    renderCount = 0;
    lastStatus = null;
  });

  function renderProvider() {
    return render(
      <WalletReconnectProvider>
        <Probe />
      </WalletReconnectProvider>,
    );
  }

  it('isResolved=false → settled=false even when connected (wait through resolution)', () => {
    setup({ isResolved: false, isConnected: true });
    renderProvider();
    expect(lastStatus?.reconnectSettled).toBe(false);
  });

  it('native reconnect success (resolved, connected) → settled=true', () => {
    setup({ isResolved: true, isConnected: true, hasAttemptedReconnect: false });
    renderProvider();
    expect(lastStatus?.reconnectSettled).toBe(true);
  });

  it('custom reconnect completed (resolved, disconnected, hasAttemptedReconnect) → settled=true', () => {
    setup({ isResolved: true, isConnected: false, hasAttemptedReconnect: true });
    renderProvider();
    expect(lastStatus?.reconnectSettled).toBe(true);
  });

  it('prod waiting (resolved, enabled, disconnected, not attempted) → settled=false [core bug fix]', () => {
    setup({
      isResolved: true,
      isConnected: false,
      hasAttemptedReconnect: false,
      disableWalletAutoConnect: false,
    });
    renderProvider();
    expect(lastStatus?.reconnectSettled).toBe(false);
  });

  it('condition A (resolved, reconnect disabled, disconnected) → settled=true', () => {
    setup({
      isResolved: true,
      isConnected: false,
      hasAttemptedReconnect: false,
      disableWalletAutoConnect: true,
    });
    renderProvider();
    expect(lastStatus?.reconnectSettled).toBe(true);
  });

  it('memoizes the context value → no consumer re-render on a no-op parent re-render', () => {
    setup({ isResolved: true, isConnected: false, hasAttemptedReconnect: false });
    // Reuse the SAME children element reference so any re-render of Probe is driven by the
    // context value identity, not by a new child element.
    const child = <Probe />;
    const { rerender } = render(<WalletReconnectProvider>{child}</WalletReconnectProvider>);
    expect(renderCount).toBe(1);

    rerender(<WalletReconnectProvider>{child}</WalletReconnectProvider>);
    // Stable memoized value → context consumer bails out → Probe does not re-render.
    expect(renderCount).toBe(1);
  });
});
