import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { WalletReconnectProvider } from './WalletReconnectProvider';
import { useWalletReconnect } from '@/hooks/useWalletReconnect';
import { useConnectionPersistence } from '@/hooks/useConnectionPersistence';

jest.mock('@/hooks/useWalletReconnect', () => ({ useWalletReconnect: jest.fn() }));
jest.mock('@/hooks/useConnectionPersistence', () => ({ useConnectionPersistence: jest.fn() }));
jest.mock('@/hooks/useWalletWeatherSync', () => ({ useWalletWeatherSync: jest.fn() }));

const mockUseWalletReconnect = useWalletReconnect as jest.MockedFunction<typeof useWalletReconnect>;
const mockUseConnectionPersistence = useConnectionPersistence as jest.MockedFunction<
  typeof useConnectionPersistence
>;

describe('WalletReconnectProvider', () => {
  beforeEach(() => jest.clearAllMocks());

  it('holds the custom reconnect and persistence for the first commit (#135)', () => {
    const { getByText } = render(
      <WalletReconnectProvider>
        <p>child</p>
      </WalletReconnectProvider>,
    );

    expect(getByText('child')).toBeInTheDocument();
    // Behind wagmi's native reconnect on the first commit, then enabled once mounted.
    expect(mockUseWalletReconnect.mock.calls[0][0]).toBe(false);
    expect(mockUseWalletReconnect.mock.calls.at(-1)?.[0]).toBe(true);
    expect(mockUseConnectionPersistence.mock.calls[0]).toEqual([false, false]);
    expect(mockUseConnectionPersistence.mock.calls.at(-1)).toEqual([true, true]);
  });
});
