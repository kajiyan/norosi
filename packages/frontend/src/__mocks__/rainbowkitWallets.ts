// Shared mock for @rainbow-me/rainbowkit/wallets. Returns descriptor objects
// matching the connector IDs that getDefaultConfig assigns at runtime, so any
// test that introspects config.wallets[i].wallets[j].id can read a stable value.
//
// rainbowWallet is intentionally exported so absence-assertions in
// src/lib/__tests__/wagmi.test.ts read as explicit deny-list semantics.
export const safeWallet = { id: 'safe' };
export const baseAccount = { id: 'baseAccount' };
export const metaMaskWallet = { id: 'metaMask' };
export const walletConnectWallet = { id: 'walletConnect' };
export const rainbowWallet = { id: 'rainbow' };
export const coinbaseWallet = { id: 'coinbaseWalletSDK' };
export const injectedWallet = { id: 'injected' };
