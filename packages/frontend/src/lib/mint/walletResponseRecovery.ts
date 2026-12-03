import { ContractFunctionRevertedError, zeroAddress } from 'viem';
import { logger } from '@/lib/logger';

/**
 * Wallet response-loss recovery for signed mints (Issue #349).
 *
 * On mobile, the MetaMask SDK can broadcast a transaction that mines
 * successfully while the tx-hash response never returns to the browser
 * (MetaMask/metamask-sdk#979): `writeContractAsync` then stays pending
 * forever and every hash-keyed watcher in useMintingLogic stays dark.
 *
 * This module answers, from chain state alone, the only two questions that
 * can settle that window:
 *   1. "Did the signed mint land?"        → ownerOf(deterministic tokenId)
 *   2. "Can it never land anymore?"       → deadline expired / nonce consumed
 *      (both proven at a SAFE block, mirroring the #340 discipline:
 *      latest-head reads can vanish in a reorg and must not release a lock)
 *
 * It never re-sends anything. The watchdog resolves ONLY on definitive
 * outcomes; everything else keeps polling until cancelled.
 */

/** Facts frozen at wallet handoff. Deliberately hash-free: the hash is what we lost. */
export interface HandoffMintFacts {
  recipient: `0x${string}`;
  /** nonces(recipient) the server signed against. */
  expectedNonce: bigint;
  /** Unix-seconds signature deadline (contract reverts when block.timestamp > deadline). */
  deadline: bigint;
  /** Deterministic tokenId encoded from the scaled coordinates. */
  tokenId: bigint;
  /**
   * The 65-byte EIP-712 server signature of THIS payload. Unique per request,
   * so its byte sequence inside a transaction's calldata proves the recovered
   * transaction carries exactly this signed mint (not a concurrent mint of the
   * same location from another tab).
   */
  signature: `0x${string}`;
  /**
   * Chain head captured just before handoff. REQUIRED: it is the only
   * suspension-immune anchor for the log scan. When the capture fails
   * (vanishingly rare — the same transport just served the pre-mint reads),
   * the caller must not create a watchdog at all (status-quo behavior)
   * rather than scan relative to a moving head (Codex P1).
   */
  startBlock: bigint;
}

export type HandoffProbeState = 'unchanged' | 'minted' | 'expired' | 'superseded' | 'unknown';

export type WatchdogOutcome =
  | { kind: 'minted'; transactionHash: `0x${string}` }
  | { kind: 'lost'; state: 'expired' | 'superseded' };

/**
 * Structural subset of viem's PublicClient used by this module. Kept narrow so
 * unit tests can pass plain object mocks (same style as the existing
 * useMintingLogic test harness).
 */
export interface WalletRecoveryClient {
  getBlock(args: { blockTag: 'safe' }): Promise<{ number: bigint | null; timestamp: bigint }>;
  getBlockNumber(): Promise<bigint>;
  readContract(args: {
    address: `0x${string}`;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
    blockNumber: bigint;
  }): Promise<unknown>;
  getLogs(args: {
    address: `0x${string}`;
    event: typeof ERC721_TRANSFER_EVENT;
    args: { from: `0x${string}`; to: `0x${string}`; tokenId: bigint };
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<readonly { transactionHash: `0x${string}` | null }[]>;
  getTransaction(args: { hash: `0x${string}` }): Promise<{ input: `0x${string}` }>;
}

/** First probe waits out the normal fast path (wallet responses usually settle in seconds). */
const FIRST_PROBE_DELAY_MS = 15_000;
/** Steady-state probe cadence while the wallet response is missing (3 RPC reads per probe). */
const POLL_INTERVAL_MS = 20_000;
/** Alchemy caps eth_getLogs at a 10-block range on the free tier — chunk to the floor. */
const LOG_SCAN_CHUNK_BLOCKS = BigInt(10);
/** Blocks re-scanned below the recorded start block (clock skew / capture lag). */
const START_BLOCK_MARGIN = BigInt(32);
/**
 * Forward-scan bound above the recorded start block. The mint can only mine
 * while `block.timestamp <= deadline` (signature TTL ≤ 3600s; ~2s Amoy
 * blocks), so 2048 blocks past handoff covers every block that could contain
 * it — no matter how long the tab was suspended afterwards (Codex P1: the
 * scan window must not grow with wall-clock suspension time).
 */
const AUTHORIZATION_WINDOW_BLOCKS = BigInt(2048);

const ERC721_TRANSFER_EVENT = {
  type: 'event',
  name: 'Transfer',
  inputs: [
    { name: 'from', type: 'address', indexed: true },
    { name: 'to', type: 'address', indexed: true },
    { name: 'tokenId', type: 'uint256', indexed: true },
  ],
} as const;

// Local copy of useMintingLogic's cause-chain walker (kept private there; the
// #340 paths stay untouched by #349 on purpose).
function findContractRevertedError(error: unknown): ContractFunctionRevertedError | null {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    if (current instanceof ContractFunctionRevertedError) return current;
    seen.add(current);
    current =
      typeof current === 'object' && current !== null
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return null;
}

/**
 * Probe the two contract facts bound by the signed mint at one SAFE block.
 *
 * Mirrors useMintingLogic's inspectSubmittedMintState with one pre-hash
 * distinction it cannot make: `ownerOf(tokenId) === recipient` is proof the
 * user's mint of this location LANDED ('minted'), not merely that the frozen
 * authorization is stale ('superseded'). Read failures stay 'unknown' — a
 * transport error must never be read as "not minted".
 */
export async function probeHandoffMintState(
  client: WalletRecoveryClient,
  contractAddress: `0x${string}`,
  abi: readonly unknown[],
  facts: HandoffMintFacts,
): Promise<HandoffProbeState> {
  try {
    const block = await client.getBlock({ blockTag: 'safe' });
    const blockNumber = block.number;
    if (blockNumber === null) return 'unknown';

    const authorizationExpired = block.timestamp > facts.deadline;

    const [nonceResult, ownerResult] = await Promise.allSettled([
      client.readContract({
        address: contractAddress,
        abi,
        functionName: 'nonces',
        args: [facts.recipient],
        blockNumber,
      }) as Promise<bigint>,
      (async (): Promise<`0x${string}` | null> => {
        try {
          return (await client.readContract({
            address: contractAddress,
            abi,
            functionName: 'ownerOf',
            args: [facts.tokenId],
            blockNumber,
          })) as `0x${string}`;
        } catch (error) {
          // ownerOf has one expected negative result: the ERC-721 token does
          // not exist. Transport/configuration errors remain inconclusive.
          const revert = findContractRevertedError(error);
          if (revert?.data?.errorName === 'ERC721NonexistentToken') return null;
          throw error;
        }
      })(),
    ]);

    if (
      ownerResult.status === 'fulfilled' &&
      ownerResult.value !== null &&
      ownerResult.value.toLowerCase() === facts.recipient.toLowerCase()
    ) {
      return 'minted';
    }

    // Declaring the authorization dead REQUIRES a conclusive ownerOf read:
    // an advanced nonce alone is ambiguous in the pre-hash window — it may
    // mean the very mint we are trying to recover LANDED (Codex P1). Only
    // "token owned by someone else" or "nonce consumed while the token is
    // provably nonexistent" rule out our success.
    //
    // Accepted limitation: if OUR mint landed and the recipient transferred
    // the token away from another device before the first safe-block probe,
    // the owner mismatch reads as 'superseded'. The failure mode is a wrong
    // message only — a retry is blocked by the pre-mint token-exists check,
    // so no duplicate mint or fund loss is possible. Distinguishing it would
    // need extra scan states for a doubly-contrived window; deliberately not
    // implemented (fail-safe direction, minimal surface).
    if (
      ownerResult.status === 'fulfilled' &&
      (ownerResult.value !== null ||
        (nonceResult.status === 'fulfilled' && nonceResult.value > facts.expectedNonce))
    ) {
      return 'superseded';
    }

    const nonceProvesNoSuccess =
      nonceResult.status === 'fulfilled' && nonceResult.value === facts.expectedNonce;
    const tokenProvesNoSuccess = ownerResult.status === 'fulfilled' && ownerResult.value === null;

    // A past deadline only proves that a still-unmined authorization cannot
    // succeed in the future. Pair it with at least one safe-block contract
    // fact that would necessarily have changed on a successful mint.
    if (authorizationExpired && (nonceProvesNoSuccess || tokenProvesNoSuccess)) {
      return 'expired';
    }

    if (
      nonceResult.status !== 'fulfilled' ||
      ownerResult.status !== 'fulfilled' ||
      nonceResult.value < facts.expectedNonce
    ) {
      return 'unknown';
    }

    return 'unchanged';
  } catch {
    return 'unknown';
  }
}

export type MintHashScanResult =
  | { kind: 'found'; transactionHash: `0x${string}` }
  /** The token's one mint transaction exists but does NOT carry this payload's signature. */
  | { kind: 'not-ours' }
  /** Not located yet (RPC failure / log lag) — retry on the next watchdog tick. */
  | { kind: 'inconclusive' };

/**
 * Prove the candidate transaction carries exactly OUR signed payload: the
 * 65-byte server signature is unique per request, so its byte sequence inside
 * the calldata is decisive (Codex P2 — a concurrent mint of the same location
 * from another tab must not be adopted as this attempt's success).
 */
async function verifyTransactionCarriesSignature(
  client: WalletRecoveryClient,
  transactionHash: `0x${string}`,
  signature: `0x${string}`,
): Promise<'ours' | 'not-ours'> {
  const needle = signature.toLowerCase().replace(/^0x/, '');
  // Defensive: never let malformed facts block a recovery that ownerOf proved.
  if (needle.length === 0) return 'ours';
  const transaction = await client.getTransaction({ hash: transactionHash });
  return transaction.input.toLowerCase().includes(needle) ? 'ours' : 'not-ours';
}

/**
 * Recover the mint transaction hash from the ERC-721 Transfer log
 * (from = 0x0, to = recipient, tokenId — all indexed, so filtering is exact),
 * then verify the transaction carries this payload's signature.
 *
 * Scans in ≤10-block chunks (Alchemy free-tier eth_getLogs range cap),
 * FORWARD from the recorded start block across the bounded authorization
 * window: the mint cannot mine after the deadline, so the window never grows
 * with suspension time and the hit is near the window start.
 */
export async function findMintTransactionHash(
  client: WalletRecoveryClient,
  contractAddress: `0x${string}`,
  facts: HandoffMintFacts,
): Promise<MintHashScanResult> {
  try {
    const latest = await client.getBlockNumber();
    const zero = BigInt(0);
    const one = BigInt(1);

    const lowerBound =
      facts.startBlock > START_BLOCK_MARGIN ? facts.startBlock - START_BLOCK_MARGIN : zero;
    const windowEnd = lowerBound + AUTHORIZATION_WINDOW_BLOCKS;
    const upperBound = windowEnd < latest ? windowEnd : latest;
    let fromBlock = lowerBound;
    while (fromBlock <= upperBound) {
      const chunkEnd = fromBlock + (LOG_SCAN_CHUNK_BLOCKS - one);
      const toBlock = chunkEnd < upperBound ? chunkEnd : upperBound;
      const logs = await client.getLogs({
        address: contractAddress,
        event: ERC721_TRANSFER_EVENT,
        args: { from: zeroAddress, to: facts.recipient, tokenId: facts.tokenId },
        fromBlock,
        toBlock,
      });
      const hash = logs.find((log) => log.transactionHash !== null)?.transactionHash;
      if (hash) {
        // A token mints exactly once, so this log is THE mint. Either it is
        // ours (recover it) or our payload can never mint anymore.
        const verdict = await verifyTransactionCarriesSignature(client, hash, facts.signature);
        return verdict === 'ours' ? { kind: 'found', transactionHash: hash } : { kind: 'not-ours' };
      }
      fromBlock = toBlock + one;
    }
    return { kind: 'inconclusive' };
  } catch (error) {
    logger.warn('Mint', 'Mint log scan failed; will retry on the next probe', error);
    return { kind: 'inconclusive' };
  }
}

export interface WalletResponseWatchdog {
  /** Settles ONLY on a definitive outcome. Never rejects. Never settles after cancel(). */
  outcome: Promise<WatchdogOutcome>;
  cancel(): void;
}

interface CreateWatchdogParams {
  client: WalletRecoveryClient;
  contractAddress: `0x${string}`;
  abi: readonly unknown[];
  facts: HandoffMintFacts;
  /** Fired once, when the probe first proves the mint landed (hash scan may still be running). */
  onVerifying?: () => void;
  firstProbeDelayMs?: number;
  pollIntervalMs?: number;
}

/**
 * Poll chain state while a wallet write hangs, and settle only on proof.
 *
 * - 'minted'  → resolves with the Transfer-log transaction hash so the caller
 *   can rejoin the existing hash-keyed receipt/confirmation pipeline unchanged.
 * - 'expired' / 'superseded' → resolves 'lost' so the caller can fail visibly
 *   and re-enable an EXPLICIT retry. Nothing is ever auto-resent.
 * - A visibilitychange→visible transition triggers an immediate probe: that is
 *   the moment the user returns from the wallet app, and background-tab timer
 *   throttling (≥1s hidden, ≥60s after 5 min) would otherwise leave them
 *   staring at a spinner.
 */
export function createWalletResponseWatchdog(params: CreateWatchdogParams): WalletResponseWatchdog {
  const {
    client,
    contractAddress,
    abi,
    facts,
    onVerifying,
    firstProbeDelayMs = FIRST_PROBE_DELAY_MS,
    pollIntervalMs = POLL_INTERVAL_MS,
  } = params;

  let cancelled = false;
  let settled = false;
  let ticking = false;
  let verifyingNotified = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolveOutcome: (outcome: WatchdogOutcome) => void = () => {};
  const outcome = new Promise<WatchdogOutcome>((resolve) => {
    resolveOutcome = resolve;
  });

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };

  const settle = (result: WatchdogOutcome) => {
    if (cancelled || settled) return;
    settled = true;
    cleanup();
    resolveOutcome(result);
  };

  const schedule = (delayMs: number) => {
    if (cancelled || settled) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, delayMs);
  };

  const tick = async (): Promise<void> => {
    if (cancelled || settled || ticking) return;
    ticking = true;
    try {
      const state = await probeHandoffMintState(client, contractAddress, abi, facts);
      if (cancelled || settled) return;
      if (state === 'minted') {
        if (!verifyingNotified) {
          verifyingNotified = true;
          logger.warn('Mint', 'Wallet response missing but mint found on-chain; recovering', {
            tokenId: facts.tokenId.toString(),
          });
          try {
            onVerifying?.();
          } catch {
            /* UI callback must not break reconciliation */
          }
        }
        const scan = await findMintTransactionHash(client, contractAddress, facts);
        if (cancelled || settled) return;
        if (scan.kind === 'found') {
          settle({ kind: 'minted', transactionHash: scan.transactionHash });
          return;
        }
        if (scan.kind === 'not-ours') {
          // The location minted for the recipient, but via a DIFFERENT signed
          // payload (concurrent tab). This attempt's authorization is dead.
          settle({ kind: 'lost', state: 'superseded' });
          return;
        }
        // inconclusive: log not located yet (RPC hiccup / lag) — retry next tick.
      } else if (state === 'expired' || state === 'superseded') {
        settle({ kind: 'lost', state });
        return;
      }
      // 'unchanged' / 'unknown' → keep waiting for the wallet or new evidence.
    } catch {
      // probeHandoffMintState already degrades to 'unknown'; this is belt-and-braces.
    } finally {
      ticking = false;
    }
    schedule(pollIntervalMs);
  };

  const onVisibilityChange = () => {
    if (cancelled || settled) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void tick();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  schedule(firstProbeDelayMs);

  return {
    outcome,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cleanup();
    },
  };
}
