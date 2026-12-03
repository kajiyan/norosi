const React = require('react');

// Value exports (needed when wagmi.ts is imported at module load time)
export const http = jest.fn((url?: string) => ({ url }));
export const createStorage = jest.fn((config: unknown) => config);
export const createConfig = jest.fn((config: unknown) => config);

// React hooks
export const useAccount = jest.fn(() => ({
  isConnected: false,
  address: undefined,
  connector: undefined,
  chain: undefined,
  chainId: undefined,
  status: 'disconnected' as const,
  isReconnecting: false,
  isConnecting: false,
}));

export const useWriteContract = jest.fn(() => ({
  writeContract: jest.fn(),
  writeContractAsync: jest.fn(),
  data: undefined,
  error: null,
  isPending: false,
  isError: false,
  isSuccess: false,
  reset: jest.fn(),
}));

export const useWaitForTransactionReceipt = jest.fn(() => ({
  isLoading: false,
  isSuccess: false,
  data: undefined,
}));

export const useReconnect = jest.fn(() => ({
  reconnect: jest.fn(),
  reconnectAsync: jest.fn().mockResolvedValue([]),
  connectors: [],
}));

export const useChainId = jest.fn(() => 80002);
// Opaque config object: hooks pass it straight into (mocked) @wagmi/core actions.
export const useConfig = jest.fn(() => ({}));
export const useDisconnect = jest.fn(() => ({ disconnect: jest.fn() }));
export const useChains = jest.fn(() => []);
export const useSwitchChain = jest.fn(() => ({
  switchChain: jest.fn(),
  switchChainAsync: jest.fn().mockResolvedValue(undefined),
  chains: [],
  isPending: false,
  error: null,
  variables: undefined,
  reset: jest.fn(),
}));
export const useSignMessage = jest.fn(() => ({
  signMessage: jest.fn(),
  signMessageAsync: jest.fn(),
  data: undefined,
  error: null,
  isPending: false,
}));
export const usePublicClient = jest.fn(() => undefined);
export const useReadContracts = jest.fn(() => ({ data: undefined, isLoading: false }));
export const useReadContract = jest.fn(() => ({ data: undefined, isLoading: false }));
export const useWalletClient = jest.fn(() => ({
  data: undefined,
  isError: false,
  isLoading: false,
}));

// Provider
export const WagmiProvider = jest.fn(({ children }: { children: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children),
);
