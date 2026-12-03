import { renderHook, act, waitFor } from '@testing-library/react';
import { useMetaMaskNftImport } from '../useMetaMaskNftImport';
import { isMobileDevice, isIPadDesktopUa } from '@/lib/platform/isMobileDevice';
import { logger } from '@/lib/logger';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';

/* eslint-disable no-var */
var mockAddToast: jest.Mock;
/* eslint-enable no-var */
jest.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));
jest.mock('@/lib/platform/isMobileDevice', () => ({
  isMobileDevice: jest.fn(() => false),
  isIPadDesktopUa: jest.fn(() => false),
}));
jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const REF: ActiveNftReference = {
  chainId: 80002,
  hexChainId: '0x13882',
  chainSlug: 'amoy',
  chainLabel: 'Polygon Amoy',
  contractAddress: '0xE6039D476D85098A61Fc7aB60aB78439852C5B83',
  tokenId: '356789000139770000',
};
const REF_B: ActiveNftReference = { ...REF, tokenId: '123' };

type RequestArgs = { method: string; params?: unknown };
const makeProvider = (impl: (args: RequestArgs) => Promise<unknown>) => ({
  request: jest.fn(impl),
});

/** Happy-path provider: already on the target chain; watchAsset resolves `watchResult`. */
const happyProvider = (chainHex = '0x13882', watchResult: unknown = true) =>
  makeProvider(async ({ method }) => {
    if (method === 'eth_chainId') return chainHex;
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'wallet_watchAsset') return watchResult;
    throw new Error(`unexpected method ${method}`);
  });

const detailOf = (rdns: string, provider: unknown, uuid = `uuid-${rdns}`) => ({
  info: { uuid, name: 'Wallet', icon: 'data:image/png;base64,', rdns },
  provider,
});

const announce = (detail: unknown) =>
  act(() => {
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
  });

/** EIP-6963 round trip: reply to the hook's requestProvider dispatch with `details`. */
const responderCleanups: Array<() => void> = [];
const respondToRequestWith = (...details: unknown[]) => {
  const handler = () => {
    for (const detail of details) {
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    }
  };
  window.addEventListener('eip6963:requestProvider', handler);
  responderCleanups.push(() => window.removeEventListener('eip6963:requestProvider', handler));
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const renderImport = (reference: ActiveNftReference | null = REF) =>
  renderHook(({ reference: ref }) => useMetaMaskNftImport(ref), {
    initialProps: { reference },
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockAddToast = jest.fn();
  (isMobileDevice as jest.Mock).mockReturnValue(false);
  (isIPadDesktopUa as jest.Mock).mockReturnValue(false);
});

afterEach(() => {
  while (responderCleanups.length) responderCleanups.pop()!();
});

describe('useMetaMaskNftImport: detection', () => {
  it('becomes available on desktop when io.metamask is announced', async () => {
    respondToRequestWith(detailOf('io.metamask', happyProvider()));
    const { result } = renderImport();
    await waitFor(() => expect(result.current.isAvailable).toBe(true));
  });

  it('stays unavailable on mobile even when io.metamask announces (in-app browser)', () => {
    (isMobileDevice as jest.Mock).mockReturnValue(true);
    respondToRequestWith(detailOf('io.metamask', happyProvider()));
    const { result } = renderImport();
    announce(detailOf('io.metamask', happyProvider()));
    expect(result.current.isAvailable).toBe(false);
  });

  it('stays unavailable on iPadOS with a desktop UA', () => {
    (isIPadDesktopUa as jest.Mock).mockReturnValue(true);
    respondToRequestWith(detailOf('io.metamask', happyProvider()));
    const { result } = renderImport();
    expect(result.current.isAvailable).toBe(false);
  });

  it('ignores non-MetaMask rdns (io.rabby)', () => {
    respondToRequestWith(detailOf('io.rabby', happyProvider()));
    const { result } = renderImport();
    expect(result.current.isAvailable).toBe(false);
  });

  it('stays unavailable without a verified reference', async () => {
    respondToRequestWith(detailOf('io.metamask', happyProvider()));
    const { result } = renderImport(null);
    expect(result.current.isAvailable).toBe(false);
  });

  it('ignores malformed announce details without crashing', () => {
    const { result } = renderImport();
    const provider = happyProvider();
    announce(null);
    announce('io.metamask');
    announce({});
    announce({ info: null, provider });
    announce({ info: { uuid: 'u1' }, provider }); // rdns missing
    announce({ info: { uuid: 'u2', rdns: 42 }, provider }); // rdns non-string
    announce({ info: { rdns: 'io.metamask' }, provider }); // uuid missing
    announce({ info: { uuid: '', rdns: 'io.metamask' }, provider }); // uuid empty
    announce({ info: { uuid: 42, rdns: 'io.metamask' }, provider }); // uuid non-string
    announce({ info: { uuid: 'u3', rdns: 'io.metamask' }, provider: null });
    announce({ info: { uuid: 'u4', rdns: 'io.metamask' }, provider: { request: 'nope' } });
    expect(result.current.isAvailable).toBe(false);
  });

  it('keeps the FIRST provider when the same uuid re-announces', async () => {
    const first = happyProvider();
    const second = happyProvider();
    respondToRequestWith(detailOf('io.metamask', first, 'same-uuid'));
    const { result } = renderImport();
    announce(detailOf('io.metamask', second, 'same-uuid'));
    await act(async () => {
      await result.current.addNft();
    });
    expect(first.request).toHaveBeenCalled();
    expect(second.request).not.toHaveBeenCalled();
  });

  it('flips available on a late announce (no requestProvider responder)', () => {
    const { result } = renderImport();
    expect(result.current.isAvailable).toBe(false);
    announce(detailOf('io.metamask', happyProvider()));
    expect(result.current.isAvailable).toBe(true);
  });

  it.each([
    ['flask first, stable second', ['io.metamask.flask', 'io.metamask']],
    ['stable first, flask second', ['io.metamask', 'io.metamask.flask']],
  ])('prefers stable io.metamask over Flask (%s)', async (_label, order) => {
    const providers: Record<string, ReturnType<typeof happyProvider>> = {
      'io.metamask': happyProvider(),
      'io.metamask.flask': happyProvider(),
    };
    respondToRequestWith(...order.map((rdns) => detailOf(rdns, providers[rdns])));
    const { result } = renderImport();
    await act(async () => {
      await result.current.addNft();
    });
    expect(providers['io.metamask'].request).toHaveBeenCalled();
    expect(providers['io.metamask.flask'].request).not.toHaveBeenCalled();
  });

  it('removes the announce listener on unmount', () => {
    const removeSpy = jest.spyOn(window, 'removeEventListener');
    const { unmount } = renderImport();
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('eip6963:announceProvider', expect.any(Function));
    removeSpy.mockRestore();
  });
});

describe('useMetaMaskNftImport: addNft flow', () => {
  const setup = (provider: { request: jest.Mock }, reference: ActiveNftReference | null = REF) => {
    respondToRequestWith(detailOf('io.metamask', provider));
    return renderImport(reference);
  };

  it('skips the switch when already on the target chain and watches with OBJECT params', async () => {
    const provider = happyProvider('0x13882', true);
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    const methods = provider.request.mock.calls.map(([args]: [RequestArgs]) => args.method);
    expect(methods).toEqual(['eth_chainId', 'wallet_watchAsset']);
    expect(provider.request).toHaveBeenCalledWith({
      method: 'wallet_watchAsset',
      // params is an OBJECT (not array) and tokenId is the canonical decimal
      // string, passed through untouched.
      params: {
        type: 'ERC721',
        options: { address: REF.contractAddress, tokenId: REF.tokenId },
      },
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'success',
      message: 'NFT added to MetaMask.',
    });
  });

  it('switches (ARRAY params) then re-checks the chain before watching', async () => {
    let chainHex = '0x89';
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return chainHex;
      if (method === 'wallet_switchEthereumChain') {
        chainHex = '0x13882'; // the wallet actually switches
        return null;
      }
      if (method === 'wallet_watchAsset') return true;
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    const methods = provider.request.mock.calls.map(([args]: [RequestArgs]) => args.method);
    expect(methods).toEqual([
      'eth_chainId',
      'wallet_switchEthereumChain',
      'eth_chainId',
      'wallet_watchAsset',
    ]);
    expect(provider.request).toHaveBeenNthCalledWith(2, {
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0x13882' }],
    });
  });

  it('aborts with a warning when the re-check still reports the wrong chain', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x89'; // never reaches the target
      if (method === 'wallet_switchEthereumChain') return null;
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'warning',
      message: expect.stringContaining('network switch has not completed'),
    });
    const methods = provider.request.mock.calls.map(([args]: [RequestArgs]) => args.method);
    expect(methods).not.toContain('wallet_watchAsset');
  });

  it.each([
    ['non-string', 42],
    ['non-hex string', 'garbage'],
  ])('aborts to the manual fallback on a malformed initial eth_chainId (%s)', async (_l, raw) => {
    const provider = makeProvider(async () => raw);
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'error',
      message: expect.stringContaining('import it manually'),
    });
    expect(provider.request).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('METAMASK_IMPORT', 'chainId', {
      malformedChainId: true,
    });
  });

  it('treats a malformed re-check value as an incomplete switch (warning, no watchAsset)', async () => {
    let firstRead = true;
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') {
        if (firstRead) {
          firstRead = false;
          return '0x89';
        }
        return 'garbage';
      }
      if (method === 'wallet_switchEthereumChain') return null;
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'warning',
      message: expect.stringContaining('network switch has not completed'),
    });
    const methods = provider.request.mock.calls.map(([args]: [RequestArgs]) => args.method);
    expect(methods).not.toContain('wallet_watchAsset');
  });

  it('is silent on user rejection (4001) of the switch — and does not watch', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x89';
      if (method === 'wallet_switchEthereumChain') throw { code: 4001, message: 'User rejected' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).not.toHaveBeenCalled();
    const methods = provider.request.mock.calls.map(([args]: [RequestArgs]) => args.method);
    expect(methods).not.toContain('wallet_watchAsset');
  });

  it('is silent on user rejection (4001) of watchAsset', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') throw { code: 4001, message: 'User rejected' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('4902 on switch → add-network guidance naming the chain', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x89';
      if (method === 'wallet_switchEthereumChain') throw { code: 4902, message: 'Unrecognized' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'warning',
      message: expect.stringContaining('Polygon Amoy'),
    });
  });

  it('-32002 on switch → pending-request info toast', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x89';
      if (method === 'wallet_switchEthereumChain') throw { code: -32002, message: 'pending' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'info',
      message: expect.stringContaining('already showing a request'),
    });
  });

  it('-32000 "not owned" on watchAsset (case-insensitive) → account-switch guidance', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset')
        throw { code: -32000, message: 'Suggested NFT is NOT OWNED by the selected account' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'warning',
      message: expect.stringContaining('owned by its selected account'),
    });
  });

  it('-32002 on watchAsset → ownership-verification warning (NOT the pending toast)', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') throw { code: -32002, message: 'Unable to verify' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'warning',
      message: expect.stringContaining('could not verify ownership'),
    });
  });

  it('watchAsset resolving false → NO toast (declined, not success)', async () => {
    const provider = happyProvider('0x13882', false);
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('unknown error code → manual-fallback toast + operation/code-only log', async () => {
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') throw { code: -32602, message: 'Invalid params' };
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    await act(async () => {
      await result.current.addNft();
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'error',
      message: expect.stringContaining('import it manually'),
    });
    expect(logger.warn).toHaveBeenCalledWith('METAMASK_IMPORT', 'watchAsset', { code: -32602 });
  });

  it('single-flight: a second addNft during flight is a no-op; isAdding tracks the run', async () => {
    const gate = deferred<unknown>();
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') return gate.promise;
      throw new Error(`unexpected ${method}`);
    });
    const { result } = setup(provider);
    let run: Promise<void> | undefined;
    act(() => {
      run = result.current.addNft();
    });
    expect(result.current.isAdding).toBe(true);
    await act(async () => {
      await result.current.addNft(); // in-flight → no-op
    });
    expect(
      provider.request.mock.calls.filter(([a]: [RequestArgs]) => a.method === 'eth_chainId'),
    ).toHaveLength(1);
    await act(async () => {
      gate.resolve(true);
      await run;
    });
    expect(result.current.isAdding).toBe(false);
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'success',
      message: 'NFT added to MetaMask.',
    });
  });
});

describe('useMetaMaskNftImport: stale runs (reference change / unmount)', () => {
  const setup = (provider: { request: jest.Mock }) => {
    respondToRequestWith(detailOf('io.metamask', provider));
    return renderImport(REF);
  };

  it('reference swap while eth_chainId is pending → no switch, no watchAsset, no toast', async () => {
    const gate = deferred<unknown>();
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return gate.promise;
      return true;
    });
    const { result, rerender } = setup(provider);
    let run: Promise<void> | undefined;
    act(() => {
      run = result.current.addNft();
    });
    rerender({ reference: REF_B }); // advances the epoch
    // Flight is released AT SWAP TIME — before the old promise settles.
    expect(result.current.isAdding).toBe(false);
    await act(async () => {
      gate.resolve('0x89'); // would otherwise trigger a switch
      await run;
    });
    expect(provider.request).toHaveBeenCalledTimes(1);
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(result.current.isAdding).toBe(false); // loading must not stick
  });

  it('reference swap while the switch is pending → no watchAsset', async () => {
    const gate = deferred<unknown>();
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x89';
      if (method === 'wallet_switchEthereumChain') return gate.promise;
      return true;
    });
    const { result, rerender } = setup(provider);
    let run: Promise<void> | undefined;
    act(() => {
      run = result.current.addNft();
    });
    // Let the flow actually reach the pending switch before swapping.
    await waitFor(() => expect(provider.request).toHaveBeenCalledTimes(2));
    rerender({ reference: REF_B });
    expect(result.current.isAdding).toBe(false); // released at swap time
    await act(async () => {
      gate.resolve(null);
      await run;
    });
    // No re-check, no watchAsset after the swap.
    const methods = provider.request.mock.calls.map(([a]: [RequestArgs]) => a.method);
    expect(methods).toEqual(['eth_chainId', 'wallet_switchEthereumChain']);
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(result.current.isAdding).toBe(false);
  });

  it('reference swap while watchAsset is pending → no completion toast', async () => {
    const gate = deferred<unknown>();
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') return gate.promise;
      throw new Error(`unexpected ${method}`);
    });
    const { result, rerender } = setup(provider);
    let run: Promise<void> | undefined;
    act(() => {
      run = result.current.addNft();
    });
    // Let the flow actually reach the pending watchAsset before swapping.
    await waitFor(() => expect(provider.request).toHaveBeenCalledTimes(2));
    rerender({ reference: REF_B });
    expect(result.current.isAdding).toBe(false); // released at swap time
    await act(async () => {
      gate.resolve(true);
      await run;
    });
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(result.current.isAdding).toBe(false);
  });

  it('the NEW reference can be imported even though the old popup never settles', async () => {
    // Codex review (PR #329): an ignored MetaMask popup keeps the old promise
    // pending forever — the swap must still free the flight for the new token.
    const oldGate = deferred<unknown>(); // deliberately never resolved
    let watchCount = 0;
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') {
        watchCount += 1;
        return watchCount === 1 ? oldGate.promise : true; // old hangs, new succeeds
      }
      throw new Error(`unexpected ${method}`);
    });
    const { result, rerender } = setup(provider);
    act(() => {
      void result.current.addNft();
    });
    await waitFor(() => expect(provider.request).toHaveBeenCalledTimes(2)); // old at watchAsset
    rerender({ reference: REF_B });
    expect(result.current.isAdding).toBe(false); // button usable again
    await act(async () => {
      await result.current.addNft(); // new run for REF_B — not blocked by the stale lock
    });
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'success',
      message: 'NFT added to MetaMask.',
    });
    const watchCalls = provider.request.mock.calls.filter(
      ([a]: [RequestArgs]) => a.method === 'wallet_watchAsset',
    );
    expect(watchCalls).toHaveLength(2);
    expect(
      (watchCalls[1][0] as { params: { options: { tokenId: string } } }).params.options.tokenId,
    ).toBe(REF_B.tokenId);
  });

  it('an old run settling late does not clobber a newer in-flight run', async () => {
    const oldGate = deferred<unknown>();
    const newGate = deferred<unknown>();
    let watchCount = 0;
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') {
        watchCount += 1;
        return watchCount === 1 ? oldGate.promise : newGate.promise;
      }
      throw new Error(`unexpected ${method}`);
    });
    const { result, rerender } = setup(provider);
    let oldRun: Promise<void> | undefined;
    act(() => {
      oldRun = result.current.addNft();
    });
    await waitFor(() => expect(provider.request).toHaveBeenCalledTimes(2));
    rerender({ reference: REF_B });
    let newRun: Promise<void> | undefined;
    act(() => {
      newRun = result.current.addNft();
    });
    await waitFor(() => expect(provider.request).toHaveBeenCalledTimes(4));
    expect(result.current.isAdding).toBe(true); // new run in flight
    await act(async () => {
      oldGate.resolve(true);
      await oldRun;
    });
    // The stale run's finally is epoch-guarded: no toast, and the NEW run's
    // lock/loading stay intact.
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(result.current.isAdding).toBe(true);
    await act(async () => {
      newGate.resolve(true);
      await newRun;
    });
    expect(result.current.isAdding).toBe(false);
    expect(mockAddToast).toHaveBeenCalledTimes(1);
    expect(mockAddToast).toHaveBeenCalledWith({
      type: 'success',
      message: 'NFT added to MetaMask.',
    });
  });

  it('unmount while watchAsset is pending → no toast, no setState', async () => {
    const gate = deferred<unknown>();
    const provider = makeProvider(async ({ method }) => {
      if (method === 'eth_chainId') return '0x13882';
      if (method === 'wallet_watchAsset') return gate.promise;
      throw new Error(`unexpected ${method}`);
    });
    const { result, unmount } = setup(provider);
    let run: Promise<void> | undefined;
    act(() => {
      run = result.current.addNft();
    });
    await waitFor(() => expect(provider.request).toHaveBeenCalledTimes(2));
    unmount();
    await act(async () => {
      gate.resolve(true);
      await run;
    });
    expect(mockAddToast).not.toHaveBeenCalled();
  });
});
