import { ContractFunctionRevertedError, encodeErrorResult, parseAbi } from 'viem';
import {
  createWalletResponseWatchdog,
  findMintTransactionHash,
  probeHandoffMintState,
  type HandoffMintFacts,
  type WalletRecoveryClient,
  type WatchdogOutcome,
} from '../walletResponseRecovery';

const RECIPIENT = '0xAbC0000000000000000000000000000000000000' as `0x${string}`;
const OTHER_OWNER = `0x${'9'.repeat(40)}` as `0x${string}`;
const CONTRACT = `0x${'c'.repeat(40)}` as `0x${string}`;
const TOKEN_ID = BigInt('350000000139000000');
const MINT_HASH = `0x${'a'.repeat(64)}` as `0x${string}`;
/** 65-byte EIP-712 server signature — unique per payload. */
const MINT_SIGNATURE = `0x${'ab'.repeat(65)}` as `0x${string}`;
/** Calldata of OUR mint transaction: carries the signature bytes. */
const OUR_TX_INPUT = `0x1234${'ab'.repeat(65)}5678` as `0x${string}`;
/** Calldata of a concurrent tab's mint of the same location: different signature. */
const FOREIGN_TX_INPUT = `0x1234${'cd'.repeat(65)}5678` as `0x${string}`;
const ABI: readonly unknown[] = [];

const erc721ErrorAbi = parseAbi(['error ERC721NonexistentToken(uint256 tokenId)']);
const ownerAbsentError = () =>
  new ContractFunctionRevertedError({
    abi: erc721ErrorAbi,
    functionName: 'ownerOf',
    data: encodeErrorResult({
      abi: erc721ErrorAbi,
      errorName: 'ERC721NonexistentToken',
      args: [TOKEN_ID],
    }),
  });

const facts = (overrides: Partial<HandoffMintFacts> = {}): HandoffMintFacts => ({
  recipient: RECIPIENT,
  expectedNonce: BigInt(0),
  deadline: BigInt(1_000),
  tokenId: TOKEN_ID,
  signature: MINT_SIGNATURE,
  startBlock: BigInt(90),
  ...overrides,
});

interface ClientBehavior {
  safeBlock?: { number: bigint | null; timestamp: bigint } | Error;
  nonce?: bigint | Error;
  owner?: `0x${string}` | 'nonexistent' | Error;
  latestBlock?: bigint | Error;
  logsByRange?: (fromBlock: bigint, toBlock: bigint) => { transactionHash: `0x${string}` }[];
  logsError?: Error;
  txInput?: `0x${string}` | Error;
}

const makeClient = (behavior: ClientBehavior) => {
  const getBlock = jest.fn(async () => {
    if (behavior.safeBlock instanceof Error) throw behavior.safeBlock;
    return behavior.safeBlock ?? { number: BigInt(100), timestamp: BigInt(500) };
  });
  const getBlockNumber = jest.fn(async () => {
    if (behavior.latestBlock instanceof Error) throw behavior.latestBlock;
    return behavior.latestBlock ?? BigInt(100);
  });
  const readContract = jest.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === 'nonces') {
      if (behavior.nonce instanceof Error) throw behavior.nonce;
      return behavior.nonce ?? BigInt(0);
    }
    if (functionName === 'ownerOf') {
      if (behavior.owner instanceof Error) throw behavior.owner;
      if (behavior.owner === 'nonexistent' || behavior.owner === undefined) {
        throw ownerAbsentError();
      }
      return behavior.owner;
    }
    throw new Error(`unexpected read: ${functionName}`);
  });
  const getLogs = jest.fn(
    async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (behavior.logsError) throw behavior.logsError;
      return behavior.logsByRange?.(fromBlock, toBlock) ?? [];
    },
  );
  const getTransaction = jest.fn(async () => {
    if (behavior.txInput instanceof Error) throw behavior.txInput;
    return { input: behavior.txInput ?? OUR_TX_INPUT };
  });
  const client = {
    getBlock,
    getBlockNumber,
    readContract,
    getLogs,
    getTransaction,
  } as WalletRecoveryClient;
  return { client, getBlock, getBlockNumber, readContract, getLogs, getTransaction };
};

describe('probeHandoffMintState', () => {
  it("returns 'minted' when the deterministic tokenId is owned by the recipient", async () => {
    const { client } = makeClient({ owner: RECIPIENT.toLowerCase() as `0x${string}` });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('minted');
  });

  it("prefers 'minted' over 'expired' when both hold at the safe block", async () => {
    const { client } = makeClient({
      owner: RECIPIENT,
      safeBlock: { number: BigInt(100), timestamp: BigInt(2_000) },
    });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('minted');
  });

  it("returns 'superseded' when the location was taken by someone else", async () => {
    const { client } = makeClient({ owner: OTHER_OWNER });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('superseded');
  });

  it("returns 'superseded' when the recipient nonce advanced while the token stays unminted", async () => {
    const { client } = makeClient({ nonce: BigInt(1), owner: 'nonexistent' });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('superseded');
  });

  it("stays 'unknown' when the nonce advanced but the ownerOf read failed (our mint may have landed)", async () => {
    // Codex P1: an advanced nonce alone is ambiguous in the pre-hash window —
    // it may be the very mint we are recovering. Without a conclusive ownerOf
    // read this must NOT settle as superseded.
    const { client } = makeClient({ nonce: BigInt(1), owner: new Error('socket hangup') });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('unknown');
  });

  it("returns 'expired' only when the safe-block timestamp passed the deadline AND a contract fact proves no success", async () => {
    const { client } = makeClient({
      owner: 'nonexistent',
      safeBlock: { number: BigInt(100), timestamp: BigInt(2_000) },
    });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('expired');
  });

  it("stays 'unknown' when the deadline passed but both contract reads failed", async () => {
    const { client } = makeClient({
      nonce: new Error('rpc down'),
      owner: new Error('rpc down'),
      safeBlock: { number: BigInt(100), timestamp: BigInt(2_000) },
    });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('unknown');
  });

  it('stays \'unknown\' on an ownerOf transport error (never read as "not minted")', async () => {
    const { client } = makeClient({ owner: new Error('socket hangup') });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('unknown');
  });

  it("returns 'unchanged' while nothing has moved before the deadline", async () => {
    const { client } = makeClient({ owner: 'nonexistent' });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('unchanged');
  });

  it("returns 'unknown' when the safe block cannot be read", async () => {
    const { client } = makeClient({ safeBlock: new Error('no safe block') });
    await expect(probeHandoffMintState(client, CONTRACT, ABI, facts())).resolves.toBe('unknown');
  });
});

describe('findMintTransactionHash', () => {
  it('scans forward from the start block in ≤10-block chunks and returns the verified hash', async () => {
    const { client, getLogs } = makeClient({
      latestBlock: BigInt(100),
      logsByRange: (fromBlock, toBlock) =>
        fromBlock <= BigInt(85) && BigInt(85) <= toBlock ? [{ transactionHash: MINT_HASH }] : [],
    });

    await expect(findMintTransactionHash(client, CONTRACT, facts())).resolves.toEqual({
      kind: 'found',
      transactionHash: MINT_HASH,
    });

    for (const call of getLogs.mock.calls) {
      const { fromBlock, toBlock } = call[0] as { fromBlock: bigint; toBlock: bigint };
      expect(toBlock - fromBlock).toBeLessThanOrEqual(BigInt(9));
    }
    // Forward walk: the first chunk starts at startBlock 90 − margin 32 = 58.
    expect((getLogs.mock.calls[0][0] as { fromBlock: bigint }).fromBlock).toBe(BigInt(58));
  });

  it('covers start-block−margin through the head and stays inconclusive when absent', async () => {
    const { client, getLogs } = makeClient({ latestBlock: BigInt(100), logsByRange: () => [] });

    await expect(
      findMintTransactionHash(client, CONTRACT, facts({ startBlock: BigInt(90) })),
    ).resolves.toEqual({ kind: 'inconclusive' });

    const froms = getLogs.mock.calls.map((call) => (call[0] as { fromBlock: bigint }).fromBlock);
    const tos = getLogs.mock.calls.map((call) => (call[0] as { toBlock: bigint }).toBlock);
    expect(froms.reduce((min, v) => (v < min ? v : min))).toBe(BigInt(58));
    expect(tos.reduce((max, v) => (v > max ? v : max))).toBe(BigInt(100));
  });

  it('never scans past the bounded authorization window after a long suspension (Codex P1)', async () => {
    // Tab suspended for hours: head is far ahead of handoff, but the mint can
    // only exist inside the deadline-bounded window above the start block.
    const { client, getLogs } = makeClient({ latestBlock: BigInt(50_000), logsByRange: () => [] });

    await expect(
      findMintTransactionHash(client, CONTRACT, facts({ startBlock: BigInt(90) })),
    ).resolves.toEqual({ kind: 'inconclusive' });

    const highest = getLogs.mock.calls
      .map((call) => (call[0] as { toBlock: bigint }).toBlock)
      .reduce((max, v) => (v > max ? v : max));
    // 58 (start − margin) + 2048 (authorization window) = 2106, regardless of the head.
    expect(highest).toBe(BigInt(2106));
  });

  it("returns 'not-ours' when the token's mint transaction carries a different signature (Codex P2)", async () => {
    const { client } = makeClient({
      latestBlock: BigInt(100),
      logsByRange: (fromBlock, toBlock) =>
        fromBlock <= BigInt(85) && BigInt(85) <= toBlock ? [{ transactionHash: MINT_HASH }] : [],
      txInput: FOREIGN_TX_INPUT,
    });

    await expect(findMintTransactionHash(client, CONTRACT, facts())).resolves.toEqual({
      kind: 'not-ours',
    });
  });

  it('stays inconclusive on RPC failures so the caller retries on the next probe', async () => {
    const { client } = makeClient({ latestBlock: BigInt(100), logsError: new Error('range cap') });
    await expect(findMintTransactionHash(client, CONTRACT, facts())).resolves.toEqual({
      kind: 'inconclusive',
    });

    const txFail = makeClient({
      latestBlock: BigInt(100),
      logsByRange: (fromBlock, toBlock) =>
        fromBlock <= BigInt(85) && BigInt(85) <= toBlock ? [{ transactionHash: MINT_HASH }] : [],
      txInput: new Error('getTransaction down'),
    });
    await expect(findMintTransactionHash(txFail.client, CONTRACT, facts())).resolves.toEqual({
      kind: 'inconclusive',
    });
  });
});

describe('createWalletResponseWatchdog', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const trackOutcome = (outcome: Promise<WatchdogOutcome>) => {
    const tracked: { value: WatchdogOutcome | null } = { value: null };
    void outcome.then((value) => {
      tracked.value = value;
    });
    return tracked;
  };

  it('resolves minted with the log-recovered hash and fires onVerifying once', async () => {
    const { client } = makeClient({
      owner: RECIPIENT,
      latestBlock: BigInt(100),
      logsByRange: (fromBlock, toBlock) =>
        fromBlock <= BigInt(95) && BigInt(95) <= toBlock ? [{ transactionHash: MINT_HASH }] : [],
    });
    const onVerifying = jest.fn();
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      onVerifying,
      firstProbeDelayMs: 1_000,
      pollIntervalMs: 2_000,
    });
    const tracked = trackOutcome(watchdog.outcome);

    await jest.advanceTimersByTimeAsync(1_000);

    expect(tracked.value).toEqual({ kind: 'minted', transactionHash: MINT_HASH });
    expect(onVerifying).toHaveBeenCalledTimes(1);
    watchdog.cancel();
  });

  it("resolves lost/expired when the authorization provably can't mint anymore", async () => {
    const { client } = makeClient({
      owner: 'nonexistent',
      safeBlock: { number: BigInt(100), timestamp: BigInt(2_000) },
    });
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      firstProbeDelayMs: 1_000,
      pollIntervalMs: 2_000,
    });
    const tracked = trackOutcome(watchdog.outcome);

    await jest.advanceTimersByTimeAsync(1_000);

    expect(tracked.value).toEqual({ kind: 'lost', state: 'expired' });
    watchdog.cancel();
  });

  it("resolves lost/superseded when the location minted via a different payload's signature", async () => {
    const { client } = makeClient({
      owner: RECIPIENT,
      latestBlock: BigInt(100),
      logsByRange: (fromBlock, toBlock) =>
        fromBlock <= BigInt(95) && BigInt(95) <= toBlock ? [{ transactionHash: MINT_HASH }] : [],
      txInput: FOREIGN_TX_INPUT,
    });
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      firstProbeDelayMs: 1_000,
      pollIntervalMs: 2_000,
    });
    const tracked = trackOutcome(watchdog.outcome);

    await jest.advanceTimersByTimeAsync(1_000);

    expect(tracked.value).toEqual({ kind: 'lost', state: 'superseded' });
    watchdog.cancel();
  });

  it('keeps polling on unchanged/unknown states without settling', async () => {
    const { client, getBlock } = makeClient({ owner: 'nonexistent' });
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      firstProbeDelayMs: 1_000,
      pollIntervalMs: 2_000,
    });
    const tracked = trackOutcome(watchdog.outcome);

    await jest.advanceTimersByTimeAsync(1_000); // first probe
    await jest.advanceTimersByTimeAsync(2_000); // second probe
    await jest.advanceTimersByTimeAsync(2_000); // third probe

    expect(getBlock).toHaveBeenCalledTimes(3);
    expect(tracked.value).toBeNull();
    watchdog.cancel();
  });

  it('retries the hash scan on a later tick when the log is not yet locatable', async () => {
    let scanAttempt = 0;
    const { client } = makeClient({
      owner: RECIPIENT,
      latestBlock: BigInt(100),
      logsByRange: () => {
        scanAttempt += 1;
        // First forward walk (blocks 58→100 = 5 chunks) finds nothing;
        // the second walk's first chunk hits.
        return scanAttempt > 5 ? [{ transactionHash: MINT_HASH }] : [];
      },
    });
    const onVerifying = jest.fn();
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      onVerifying,
      firstProbeDelayMs: 1_000,
      pollIntervalMs: 2_000,
    });
    const tracked = trackOutcome(watchdog.outcome);

    await jest.advanceTimersByTimeAsync(1_000);
    expect(tracked.value).toBeNull();
    await jest.advanceTimersByTimeAsync(2_000);

    expect(tracked.value).toEqual({ kind: 'minted', transactionHash: MINT_HASH });
    expect(onVerifying).toHaveBeenCalledTimes(1);
    watchdog.cancel();
  });

  it('cancel() stops all probing and the outcome never settles', async () => {
    const { client, getBlock } = makeClient({ owner: RECIPIENT });
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      firstProbeDelayMs: 1_000,
      pollIntervalMs: 2_000,
    });
    const tracked = trackOutcome(watchdog.outcome);

    watchdog.cancel();
    await jest.advanceTimersByTimeAsync(10_000);

    expect(getBlock).not.toHaveBeenCalled();
    expect(tracked.value).toBeNull();
  });

  it('probes immediately when the tab becomes visible (return from the wallet app)', async () => {
    const { client, getBlock } = makeClient({ owner: 'nonexistent' });
    const watchdog = createWalletResponseWatchdog({
      client,
      contractAddress: CONTRACT,
      abi: ABI,
      facts: facts(),
      firstProbeDelayMs: 60_000,
      pollIntervalMs: 60_000,
    });

    document.dispatchEvent(new Event('visibilitychange'));
    await jest.advanceTimersByTimeAsync(0);

    expect(getBlock).toHaveBeenCalledTimes(1);
    watchdog.cancel();
  });
});
