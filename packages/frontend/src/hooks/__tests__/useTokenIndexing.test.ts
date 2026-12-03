import { act, renderHook } from '@testing-library/react';
import { useReadContracts } from 'wagmi';
import { useTokenIndexing } from '../useTokenIndexing';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';

const mockUseReadContracts = useReadContracts as jest.Mock;

const REFERENCE: ActiveNftReference = {
  chainId: 80002,
  hexChainId: '0x13882',
  chainSlug: 'amoy',
  chainLabel: 'Polygon Amoy',
  contractAddress: '0xE6039D476D85098A61Fc7aB60aB78439852C5B83',
  tokenId: '100000356789001397891',
};

const MINTED = {
  data: [
    { status: 'success', result: '0xowner' },
    { status: 'success', result: BigInt(3) },
  ],
  isLoading: false,
};

type Props = { notFound: boolean; hasToken: boolean; justMinted?: boolean };
function setup(options: Props) {
  const refetch = jest.fn().mockResolvedValue(undefined);
  const refetchActivity = jest.fn().mockResolvedValue(undefined);
  const hook = renderHook(
    (props: Props) => useTokenIndexing(REFERENCE, { ...props, refetch, refetchActivity }),
    { initialProps: options },
  );
  return { ...hook, refetch, refetchActivity };
}

describe('useTokenIndexing', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockUseReadContracts.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it('asks the chain only after a subgraph miss', () => {
    mockUseReadContracts.mockReturnValue({ data: undefined, isLoading: false });
    setup({ notFound: false, hasToken: true });
    expect(mockUseReadContracts).toHaveBeenLastCalledWith(
      // staleTime Infinity: the per-poll notFound flip must not re-read the chain.
      expect.objectContaining({
        query: expect.objectContaining({ enabled: false, retry: false, staleTime: Infinity }),
      }),
    );
  });

  it('re-reads a "nonexistent" answer for 30s after the subgraph miss, then trusts it', () => {
    mockUseReadContracts.mockReturnValue({ data: undefined, isLoading: false });
    setup({ notFound: true, hasToken: false });
    const { refetchInterval } = mockUseReadContracts.mock.calls.at(-1)[0].query;
    const failed = { state: { data: [{ status: 'failure' }, { status: 'failure' }] } };
    const exists = { state: { data: [{ status: 'success' }, { status: 'success' }] } };
    expect(refetchInterval(failed)).toBe(5_000);
    expect(refetchInterval(exists)).toBe(false);
    jest.advanceTimersByTime(31_000);
    expect(refetchInterval(failed)).toBe(false);
  });

  it('holds the loading state for a just-minted token through a "nonexistent" answer', () => {
    const failed = {
      data: [
        { status: 'failure', error: new Error('ERC721NonexistentToken') },
        { status: 'failure', error: new Error('ERC721NonexistentToken') },
      ],
      isLoading: false,
    };
    mockUseReadContracts.mockReturnValue(failed);
    const { result } = setup({ notFound: true, hasToken: false, justMinted: true });
    expect(result.current).toMatchObject({ checking: true, indexing: false });
    // …until the re-check window closes.
    act(() => jest.advanceTimersByTime(30_000));
    expect(result.current.checking).toBe(false);

    // A token this session did not mint shows not-found at once.
    const other = setup({ notFound: true, hasToken: false });
    expect(other.result.current.checking).toBe(false);
  });

  it('stops waiting on a hanging RPC after 8s; a late answer still counts', () => {
    mockUseReadContracts.mockReturnValue({ data: undefined, isLoading: true });
    const { result, rerender } = setup({ notFound: true, hasToken: false });
    expect(result.current.checking).toBe(true);
    act(() => jest.advanceTimersByTime(8_000));
    expect(result.current).toMatchObject({ checking: false, indexing: false });

    mockUseReadContracts.mockReturnValue(MINTED);
    rerender({ notFound: true, hasToken: false });
    expect(result.current.indexing).toBe(true);
  });

  it('is "checking" while the on-chain read is in flight', () => {
    mockUseReadContracts.mockReturnValue({ data: undefined, isLoading: true });
    const { result } = setup({ notFound: true, hasToken: false });
    expect(result.current).toEqual({
      indexing: false,
      stalled: false,
      checking: true,
      treeIndex: undefined,
    });
  });

  it('keeps not-found when ownerOf fails (nonexistent token or RPC trouble)', () => {
    mockUseReadContracts.mockReturnValue({
      data: [
        { status: 'failure', error: new Error('ERC721NonexistentToken') },
        { status: 'success', result: BigInt(0) },
      ],
      isLoading: false,
    });
    const { result, refetch } = setup({ notFound: true, hasToken: false });
    expect(result.current.indexing).toBe(false);
    jest.advanceTimersByTime(30_000);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('polls the subgraph every 5s for a minted token, stops at 5 minutes', () => {
    mockUseReadContracts.mockReturnValue(MINTED);
    const { result, refetch } = setup({ notFound: true, hasToken: false });
    expect(result.current).toMatchObject({ indexing: true, treeIndex: '3' });

    jest.advanceTimersByTime(15_000);
    expect(refetch).toHaveBeenCalledTimes(3);

    expect(result.current.stalled).toBe(false);
    act(() => jest.advanceTimersByTime(10 * 60_000));
    expect(refetch).toHaveBeenCalledTimes(60);
    // The page stops claiming it is still checking.
    expect(result.current.stalled).toBe(true);
  });

  it('keeps polling after a failed subgraph request', async () => {
    mockUseReadContracts.mockReturnValue(MINTED);
    const { refetch } = setup({ notFound: true, hasToken: false });
    refetch.mockRejectedValueOnce(new Error('gateway down'));

    await act(async () => jest.advanceTimersByTime(5_000));
    await act(async () => jest.advanceTimersByTime(5_000));
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('stays indexing while a refetch is in flight, then fetches activity once the token lands', () => {
    mockUseReadContracts.mockReturnValue(MINTED);
    const { result, rerender, refetch, refetchActivity } = setup({
      notFound: true,
      hasToken: false,
    });

    // Apollo refetch → loading → notFound flips false; the chain answer is kept.
    rerender({ notFound: false, hasToken: false });
    expect(result.current.indexing).toBe(true);

    rerender({ notFound: false, hasToken: true });
    expect(result.current.indexing).toBe(false);
    expect(refetchActivity).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(30_000);
    expect(refetch).not.toHaveBeenCalled();
  });
});
