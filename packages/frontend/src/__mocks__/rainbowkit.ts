const React = require('react');

export const getDefaultConfig = jest.fn((config: unknown) => config);

export const RainbowKitProvider = jest.fn(({ children }: { children: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children),
);

export const ConnectButton = jest.fn(() => null);

export const useAccountModal = jest.fn(() => ({ openAccountModal: jest.fn() }));
export const useChainModal = jest.fn(() => ({ openChainModal: jest.fn() }));
export const useConnectModal = jest.fn(() => ({ openConnectModal: jest.fn() }));
