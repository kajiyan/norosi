// Semantics mirror the REAL @wagmi/core under this app's single-chain config:
//
// - getChainId(config) returns config.state.chainId — the APP-level chain. All
//   of its mutation paths (init = chains[0].id, persist/hydrate clamping,
//   syncConnectedChain's configured-chains guard) are clamped to the configured
//   chains, and each deploy stage ships exactly ONE chain, so this is a
//   CONSTANT equal to the deploy target. It is NOT the wallet's chain — never
//   re-mock it as one (that hid the #328 tautology bug).
// - The wallet's actual chain lives on the CONNECTION: getAccount(config).chainId,
//   which tracks the connector's change events even for unconfigured chains.
export const getChainId = jest.fn(() => 80002);

export const getAccount = jest.fn(() => ({
  isConnected: false,
  address: undefined,
  connector: undefined,
  chain: undefined,
  chainId: undefined,
  status: 'disconnected' as const,
}));

export const watchAccount = jest.fn(() => jest.fn());
