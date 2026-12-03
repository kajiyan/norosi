'use client';

import { useEffect, useRef, useState } from 'react';
import { useReadContracts } from 'wagmi';
import { NOROSI_ABI } from '@/contracts';
import { logger } from '@/lib/logger';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';

const POLL_INTERVAL_MS = 5_000;
// ponytail: fixed 5-minute cap — every poll is a billed Graph gateway query and a
// stalled indexer would otherwise be polled for as long as the tab stays open.
// After it the page says so and asks for a reload; add backoff if indexing lag grows.
const POLL_LIMIT_MS = 5 * 60_000;
// A "nonexistent" answer seconds after a receipt can come from an RPC node still a
// block behind: re-read it for this long (from the first subgraph miss) before trusting
// it. A genuinely bad id costs at most 1 + 6 reads while its tab stays open.
const RECHECK_WINDOW_MS = 30_000;
// Not-found shows after this even if the RPC hangs (transport retries alone can take
// a minute); a late "exists" answer still switches to the indexing view.
const CHECK_TIMEOUT_MS = 8_000;

interface UseTokenIndexingOptions {
  /** The subgraph has answered and has no such token. */
  notFound: boolean;
  /** The subgraph has the token (polling stops). */
  hasToken: boolean;
  /**
   * Minted in this session (the optimistic token is in the map store). A "nonexistent"
   * answer is then a lagging node, so the page keeps its loading state through the
   * re-check window instead of flashing not-found first.
   */
  justMinted?: boolean;
  refetch: () => Promise<void>;
  refetchActivity: () => Promise<void>;
}

/**
 * Tells "minted but not indexed yet" apart from "no such token" on the item page
 * (Figma 222159:4751): when the subgraph has nothing, ask the chain. A token that
 * exists on chain is `indexing`, and the subgraph is polled until it arrives.
 * Any failed read — nonexistent token or RPC trouble — keeps today's not-found page.
 */
export function useTokenIndexing(
  reference: ActiveNftReference,
  { notFound, hasToken, justMinted = false, refetch, refetchActivity }: UseTokenIndexingOptions,
) {
  const contract = {
    address: reference.contractAddress,
    abi: NOROSI_ABI,
    args: [BigInt(reference.tokenId)],
    chainId: reference.chainId,
  } as const;
  // Both clocks (re-check window, hang timeout) start at the first subgraph miss, not
  // at mount: a slow gateway must not eat into them.
  const missedAt = useRef<number | null>(null);
  const [checkTimedOut, setCheckTimedOut] = useState(false);
  const [recheckOver, setRecheckOver] = useState(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    if (!notFound || missedAt.current !== null) return;
    missedAt.current = Date.now();
    timersRef.current = [
      setTimeout(() => setCheckTimedOut(true), CHECK_TIMEOUT_MS),
      setTimeout(() => setRecheckOver(true), RECHECK_WINDOW_MS),
    ];
  }, [notFound]);
  useEffect(() => () => timersRef.current.forEach(clearTimeout), []);

  const { data, isLoading } = useReadContracts({
    allowFailure: true,
    contracts: [
      { ...contract, functionName: 'ownerOf' },
      { ...contract, functionName: 'tokenTreeIndex' },
    ],
    query: {
      enabled: notFound,
      // The http transport already retries; TanStack retries would only add minutes.
      retry: false,
      // Each subgraph poll flips `notFound` off and on (Apollo loading). staleTime
      // Infinity keeps the chain's answer instead of re-reading it on every re-enable —
      // extra RPC load, and one failed re-read would drop a real token to not-found.
      staleTime: Infinity,
      // …except a failed read (allowFailure reports a revert as data, not an error),
      // which is re-checked for a short while — see RECHECK_WINDOW_MS.
      refetchInterval: (query) =>
        query.state.data?.[0]?.status === 'failure' &&
        missedAt.current !== null &&
        Date.now() - missedAt.current < RECHECK_WINDOW_MS
          ? POLL_INTERVAL_MS
          : false,
    },
  });

  const [owner, treeIndexResult] = data ?? [];
  // A just-minted token answering "nonexistent" is a lagging node until the re-check
  // window closes: keep the loading state rather than show not-found first.
  const holding = justMinted && owner?.status === 'failure' && !recheckOver;
  const indexing = owner?.status === 'success' && !hasToken;
  const treeIndex =
    treeIndexResult?.status === 'success' ? String(treeIndexResult.result) : undefined;

  // refetch functions are recreated every render; keep the interval stable.
  const refetchRef = useRef(refetch);
  const refetchActivityRef = useRef(refetchActivity);
  useEffect(() => {
    refetchRef.current = refetch;
    refetchActivityRef.current = refetchActivity;
  });

  const wasIndexingRef = useRef(false);
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!indexing) return;
    wasIndexingRef.current = true;
    const startedAt = Date.now();
    const id = setInterval(() => {
      if (Date.now() - startedAt > POLL_LIMIT_MS) {
        clearInterval(id);
        setStalled(true);
        return;
      }
      // A failed poll (gateway/network) is transient — the next tick retries.
      refetchRef.current().catch((error) => logger.warn('INDEXING', 'subgraph poll failed', error));
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [indexing]);

  // The activity query came back empty too — fetch it once the token lands.
  useEffect(() => {
    if (hasToken && wasIndexingRef.current) {
      wasIndexingRef.current = false;
      refetchActivityRef
        .current()
        .catch((error) => logger.warn('INDEXING', 'activity refetch failed', error));
    }
  }, [hasToken]);

  return {
    indexing,
    stalled,
    checking: notFound && ((isLoading && !checkTimedOut) || holding),
    treeIndex,
  };
}
