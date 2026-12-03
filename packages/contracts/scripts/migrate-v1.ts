/**
 * Re-mints every token of an old GeoRelationalNFT (the SOURCE) into a freshly
 * deployed one (the TARGET), in the original mint order — Issue #426, V1 → V2.
 *
 * Why this works without any special contract function: `signedMint` /
 * `signedMintWithChain` accept any `to`, so with the target's `authorizedSigner`
 * key this script can mint each token straight to its current holder. Minting in
 * the source's order reproduces tokenIds (they are derived from coordinates),
 * tree ids and tree indexes (both are counters). The mint timestamp is NOT
 * carried over — a re-minted token is created "now".
 *
 * What is copied per token: coordinates, elevation, colorIndex, message, parent
 * (relay) and the four H3 strings. H3 is copied verbatim from the source's
 * `FumiMinted` logs rather than recomputed: the signature server computed it from
 * the un-rounded GPS float, so recomputing from the stored 6-decimal coordinates
 * can land in a neighbouring r12 cell.
 *
 * NOT copied (reported, never silently dropped):
 *  - `uniqueRefCount` can differ when a child changed hands since its mint
 *    (uniqueness is keyed by the minting address) → warning. The same cause keeps
 *    working after the cutover and is NOT reported then: the target remembers the
 *    child's CURRENT holder as "has relayed this parent", not the account that
 *    actually relayed. That holder's first own relay of the parent will not raise
 *    its uniqueRefCount, and the original relayer's next one will, once more.
 *  - post-mint external references (`setNodeReferring` to other contracts) need
 *    the token holder's own transaction → warning.
 *  - a transfer on the source AFTER the token was re-minted. The copy on the target
 *    stays with the holder it was minted to, and only that holder can move it. The
 *    final comparison reports each such token as "owner differs" and says who has
 *    to transfer what; the run then ends as a failure, because the target does not
 *    match the source until that is done.
 *
 * Safe to re-run: it first proves the target is an exact prefix of the source
 * (same tokenIds in the same order), mints only the remainder, and finishes with
 * a full field-by-field comparison. Run it once to seed, pause the source, then
 * run it again to pick up anything minted in between (normally: nothing).
 *
 * DRY-RUN BY DEFAULT. Nothing is sent unless MIGRATE_EXECUTE=1.
 *
 *   cd packages/contracts
 *   MIGRATE_SOURCE=0x…old MIGRATE_SOURCE_START_BLOCK=<old deploy block> \
 *   SEED_SIGNER_PRIVATE_KEY=0x… SEED_SENDER_PRIVATE_KEY=0x… \
 *   pnpm exec hardhat run scripts/migrate-v1.ts --network polygon          # dry run
 *   MIGRATE_EXECUTE=1 … pnpm exec hardhat run scripts/migrate-v1.ts --network polygon
 *
 * Env:
 *   MIGRATE_SOURCE               old GeoRelationalNFT address (required)
 *   MIGRATE_TARGET               new GeoRelationalNFT address (default: the
 *                                network's deployments/deployment-<network>-latest.json)
 *   MIGRATE_SOURCE_START_BLOCK   block to start scanning the source's FumiMinted
 *                                logs from (its deploy block; required)
 *   MIGRATE_LOG_CHUNK            blocks per eth_getLogs call (default 1800)
 *   MIGRATE_LOG_RPC_URL          RPC for the FumiMinted log scan only (default: the network's).
 *                                The scan needs multi-block eth_getLogs ranges, which a keyed RPC
 *                                that sends well may refuse (Alchemy Free: 10 blocks), while a
 *                                public RPC that allows them may rate-limit the ~500 sends.
 *   MIGRATE_LIMIT                mint at most this many tokens in this run (a positive integer)
 *   MIGRATE_EXECUTE              "1" to send transactions
 *   SEED_SIGNER_PRIVATE_KEY      key of the target's authorizedSigner (the
 *                                temporary seeding key — rotate it away afterwards)
 *   SEED_SENDER_PRIVATE_KEY      key that pays gas. Required on polygon / amoy so
 *                                the owner Ledger is never used for ~500 txs.
 */
import hre, { ethers } from 'hardhat';
import type { BaseContract, ContractRunner, ContractTransactionResponse, Signer } from 'ethers';
import {
  classifyRpcError,
  deployedNftAddress,
  revertData,
  shortError,
  withRetry,
  type Log,
} from './cutover-shared';

export type H3 = { h3r6: string; h3r8: string; h3r10: string; h3r12: string };

/** One token's migratable state, read identically from the source and the target. */
export type TokenState = {
  tokenId: bigint;
  owner: string;
  latitude: bigint;
  longitude: bigint;
  elevation: bigint;
  colorIndex: bigint;
  tree: bigint;
  generation: bigint;
  treeIndex: bigint;
  message: string;
  /** Self-contract parent (relay source), or null for a root token. */
  parentTokenId: bigint | null;
  refCount: bigint;
  uniqueRefCount: bigint;
  /** True when the token also references tokens of OTHER contracts (not migratable). */
  hasExternalRefs: boolean;
};

// The read/write surface this script needs. It is identical on V1 and V2.
const NFT_ABI: (string | object)[] = [
  'function totalSupply() view returns (uint256)',
  'function tokenByIndex(uint256) view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function decodeTokenId(uint256) view returns (tuple(uint256 quadrant, int256 latitude, int256 longitude, int256 elevation, uint256 colorIndex, uint256 tree, uint256 generation))',
  'function tokenTreeIndex(uint256) view returns (uint256)',
  'function textOf(uint256) view returns (string)',
  'function referringOf(address, uint256) view returns (address[], uint256[][])',
  'function refCountOf(uint256) view returns (uint256)',
  'function uniqueRefCountOf(uint256) view returns (uint256)',
  'function nonces(address) view returns (uint256)',
  'function authorizedSigner() view returns (address)',
  'function paused() view returns (bool)',
  'function signedMint(address to, int256 latitude, int256 longitude, int256 elevation, uint256 colorIndex, string message, tuple(string h3r6, string h3r8, string h3r10, string h3r12) h3, uint256 deadline, bytes signature) returns (uint256)',
  'function signedMintWithChain(address to, address[] refAddresses, uint256[] refTokenIds, int256 latitude, int256 longitude, int256 elevation, uint256 colorIndex, string message, tuple(string h3r6, string h3r8, string h3r10, string h3r12) h3, uint256 deadline, bytes signature) returns (uint256)',
  'event FumiMinted(uint256 indexed tokenId, address indexed to, address indexed from, string text, string h3r6, string h3r8, string h3r10, string h3r12)',
  // The contract's custom errors, from the compiled artifact, so a refused mint can be named
  // (EnforcedPause, InvalidSignature, ExpiredSignature …) instead of shown as raw hex.
  ...hre.artifacts
    .readArtifactSync('GeoRelationalNFT')
    .abi.filter((fragment: { type: string }) => fragment.type === 'error'),
];

const MINT_TYPES = {
  Mint: [
    { name: 'to', type: 'address' },
    { name: 'latitude', type: 'int256' },
    { name: 'longitude', type: 'int256' },
    { name: 'elevation', type: 'int256' },
    { name: 'colorIndex', type: 'uint256' },
    { name: 'message', type: 'string' },
    { name: 'h3r6', type: 'string' },
    { name: 'h3r8', type: 'string' },
    { name: 'h3r10', type: 'string' },
    { name: 'h3r12', type: 'string' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

const MINT_WITH_CHAIN_TYPES = {
  MintWithChain: [
    { name: 'to', type: 'address' },
    { name: 'refAddresses', type: 'address[]' },
    { name: 'refTokenIds', type: 'uint256[]' },
    ...MINT_TYPES.Mint.slice(1),
  ],
};

/** How long a seeding signature stays valid. Generous: a tx can sit in the mempool. */
const SIGNATURE_TTL_SECONDS = 3600n;
/** How long one mint may take to confirm before the run stops and says so. */
const MINT_CONFIRM_TIMEOUT_MS = 10 * 60_000;

// ethers' generic Contract is untyped; this script only uses the fragment above.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Nft = BaseContract & Record<string, any>;

export function nftAt(address: string, runner: ContractRunner): Nft {
  return new ethers.Contract(address, NFT_ABI, runner) as Nft;
}

/**
 * Reads every token's state in mint order (ERC721Enumerable index order; nothing is ever burned).
 *
 * The contract may be live (the first seeding run reads a source that is not paused yet), and
 * the read is hundreds of calls at `latest`. A mint that lands in the middle would leave a
 * parent's refCount one ahead of the children in the list. Pinning a block would need an
 * archive node, so instead the supply is compared before and after: if it moved, the read is
 * simply repeated.
 */
export async function readTokens(nft: Nft, log: Log = () => {}): Promise<TokenState[]> {
  for (let attempt = 1; ; attempt++) {
    const count = Number(await withRetry(() => nft.totalSupply(), { log }));
    const tokens = await readTokensOnce(nft, count, log);
    const after = Number(await withRetry(() => nft.totalSupply(), { log }));
    if (after === count) return tokens;
    if (attempt >= 3) {
      throw new Error(
        `[migrate] ${await nft.getAddress()} kept minting while it was being read ` +
          `(${count} → ${after} tokens). Pause it, or run again.`,
      );
    }
    log(`  supply changed during the read (${count} → ${after}); reading again…`);
  }
}

async function readTokensOnce(nft: Nft, count: number, log: Log): Promise<TokenState[]> {
  const self = (await nft.getAddress()).toLowerCase();
  const out: TokenState[] = [];
  // One token at a time, on purpose. Measured on production V1 (2026-11-12, a public RPC):
  // 94 ms per token like this — under a minute for all of them; eight at once ran into the
  // rate limit, every request backed off together, and the read took seven times as long.
  for (let i = 0; i < count; i++) {
    const tokenId: bigint = await withRetry(() => nft.tokenByIndex(i), { log });
    const [owner, decoded, treeIndex, message, referring, refCount, uniqueRefCount] =
      await withRetry(
        () =>
          Promise.all([
            nft.ownerOf(tokenId),
            nft.decodeTokenId(tokenId),
            nft.tokenTreeIndex(tokenId),
            nft.textOf(tokenId),
            nft.referringOf(self, tokenId),
            nft.refCountOf(tokenId),
            nft.uniqueRefCountOf(tokenId),
          ]),
        { log },
      );
    const [refAddresses, refTokenIds] = referring as [string[], bigint[][]];
    const selfIndex = refAddresses.findIndex((a) => a.toLowerCase() === self);
    let parentTokenId: bigint | null = null;
    if (selfIndex >= 0) {
      if (refTokenIds[selfIndex].length !== 1) {
        throw new Error(
          `[migrate] token ${tokenId} has ${refTokenIds[selfIndex].length} self-contract parents; expected exactly 1`,
        );
      }
      parentTokenId = refTokenIds[selfIndex][0];
    }
    out.push({
      tokenId,
      owner,
      latitude: decoded.latitude,
      longitude: decoded.longitude,
      elevation: decoded.elevation,
      colorIndex: decoded.colorIndex,
      tree: decoded.tree,
      generation: decoded.generation,
      treeIndex,
      message,
      parentTokenId,
      refCount,
      uniqueRefCount,
      hasExternalRefs: refAddresses.some((a) => a.toLowerCase() !== self),
    });
    if ((i + 1) % 100 === 0) log(`  read ${i + 1}/${count}`);
  }
  return out;
}

/** The H3 strings each token was minted with, taken from the contract's FumiMinted logs. */
export async function readH3FromLogs(
  nft: Nft,
  fromBlock: number,
  toBlock: number,
  chunk: number,
  log: Log = () => {},
): Promise<Map<bigint, H3>> {
  const h3 = new Map<bigint, H3>();
  const filter = nft.filters.FumiMinted();
  let scanned = 0;
  for (let from = fromBlock; from <= toBlock; from += chunk) {
    const to = Math.min(from + chunk - 1, toBlock);
    const events = await withRetry(() => nft.queryFilter(filter, from, to), { log });
    for (const ev of events) {
      const a = (ev as unknown as { args: Record<string, unknown> }).args;
      h3.set(a.tokenId as bigint, {
        h3r6: a.h3r6 as string,
        h3r8: a.h3r8 as string,
        h3r10: a.h3r10 as string,
        h3r12: a.h3r12 as string,
      });
    }
    if (++scanned % 200 === 0) log(`  logs: block ${to}/${toBlock} (${h3.size} FumiMinted so far)`);
  }
  return h3;
}

/**
 * Field-by-field comparison of the target with the first `target.length` source
 * tokens (the target may be a partial prefix while a migration is in progress).
 *
 * - `errors`: the target cannot be (or become) a faithful copy — wrong order,
 *   wrong tree / index / parent / data. Blocks any further minting.
 * - `ownerDiffs`: a token is held by a different address than on the source
 *   (it changed hands on one side after being re-minted). The script cannot
 *   move other people's tokens, so this does not block minting the rest, but
 *   the migration is not reported as a match.
 * - `warnings`: documented, unavoidable differences. The "references to other
 *   contracts are not migrated" warning is given for every source token that has
 *   them, minted on the target yet or not — so a dry run against an empty target
 *   already lists them — and stops once the target's copy has such references too
 *   (its holder re-added them).
 *
 * `refCount` is compared with the number of children INSIDE the compared prefix,
 * not with the source's stored value: on a partial target, later children do not
 * exist yet. For a complete target the two are the same number.
 */
export function compareStates(
  source: TokenState[],
  target: TokenState[],
): { errors: string[]; ownerDiffs: string[]; warnings: string[] } {
  const errors: string[] = [];
  const ownerDiffs: string[] = [];
  const warnings: string[] = [];
  if (target.length > source.length) {
    errors.push(`target has ${target.length} tokens, more than the source's ${source.length}`);
  }
  const n = Math.min(source.length, target.length);
  const complete = target.length === source.length;

  const childrenInPrefix = new Map<bigint, bigint>();
  for (let i = 0; i < n; i++) {
    const parent = source[i].parentTokenId;
    if (parent !== null) childrenInPrefix.set(parent, (childrenInPrefix.get(parent) ?? 0n) + 1n);
  }

  const fields = [
    'tokenId',
    'latitude',
    'longitude',
    'elevation',
    'colorIndex',
    'tree',
    'generation',
    'treeIndex',
    'message',
    'parentTokenId',
  ] as const;
  for (let i = 0; i < n; i++) {
    const s = source[i];
    const t = target[i];
    for (const f of fields) {
      if (s[f] !== t[f]) {
        errors.push(`#${i} token ${s.tokenId}: ${f} differs (source ${s[f]}, target ${t[f]})`);
      }
    }
    const expectedRefCount = childrenInPrefix.get(s.tokenId) ?? 0n;
    if (t.refCount !== expectedRefCount) {
      errors.push(
        `#${i} token ${s.tokenId}: refCount is ${t.refCount}, expected ${expectedRefCount} ` +
          `(children among the first ${n} tokens)`,
      );
    }
    if (complete && s.refCount !== expectedRefCount) {
      errors.push(
        `#${i} token ${s.tokenId}: source refCount ${s.refCount} does not equal its number of children ${expectedRefCount}`,
      );
    }
    if (s.owner.toLowerCase() !== t.owner.toLowerCase()) {
      // Not something this script can repair, nor tell apart: two snapshots do not say on
      // which contract the token moved. Both cases are spelled out; the explorer decides.
      ownerDiffs.push(
        `#${i} token ${s.tokenId}: owner differs (source ${s.owner}, target ${t.owner}). It ` +
          'changed hands on one of the two contracts after it was re-minted — look at its ' +
          `transfers on the explorer. If it moved on the SOURCE: on the target, ${t.owner} has ` +
          `to transfer token ${s.tokenId} to ${s.owner}. If it moved on the TARGET: it is where ` +
          'its holder put it, and nothing has to be done.',
      );
    }
    if (complete && s.uniqueRefCount !== t.uniqueRefCount) {
      warnings.push(
        `#${i} token ${s.tokenId}: uniqueRefCount ${s.uniqueRefCount} → ${t.uniqueRefCount} ` +
          '(a child changed hands after its mint; uniqueness is keyed by the minting address)',
      );
    }
  }
  source.forEach((s, i) => {
    // Once the holder has re-added them on the target, there is nothing left to say.
    if (s.hasExternalRefs && !target[i]?.hasExternalRefs) {
      warnings.push(
        `#${i} token ${s.tokenId}: has references to other contracts, which are not migrated ` +
          '(its holder must re-add them with setNodeReferring)',
      );
    }
  });
  return { errors, ownerDiffs, warnings };
}

export type MigrateOptions = {
  source: Nft;
  /** Target contract connected to the wallet that pays gas. */
  target: Nft;
  /** The target's authorizedSigner key. */
  seedSigner: Signer;
  /**
   * The H3 strings of the source's tokens, or a function that loads them. The function
   * is only called when something is left to mint, and after the source has been read
   * (so every token in the list already has its log).
   */
  h3ByTokenId: Map<bigint, H3> | (() => Promise<Map<bigint, H3>>);
  execute: boolean;
  /** Mint at most this many tokens in this run. A positive integer. */
  limit?: number;
  log?: Log;
};

export type MigrateResult = {
  sourceCount: number;
  targetCountBefore: number;
  minted: number;
  remaining: number;
  /** Structural differences + owner differences. Empty ⇔ the target matches the source. */
  errors: string[];
  warnings: string[];
};

const RECEIVER = new ethers.Interface([
  'function onERC721Received(address operator, address from, uint256 tokenId, bytes data) returns (bytes4)',
]);
const ERC721_RECEIVED_MAGIC = '0x150b7a02';

/**
 * Holders that cannot be minted to: contracts (or delegated accounts) that do not answer
 * ERC-721's `onERC721Received`, e.g. because the token reached them through a plain
 * `transferFrom`. `_safeMint` reverts for them, and since tokens can only be re-minted in
 * order, the migration would stop at that token with the target half filled. Found here,
 * before anything is sent, by asking each such holder the same question the mint will ask.
 */
export async function findUnreceivableHolders(
  target: Nft,
  tokens: TokenState[],
  log: Log = () => {},
): Promise<string[]> {
  const provider = target.runner!.provider!;
  const targetAddress = await target.getAddress();
  const operator = await (target.runner as Signer).getAddress();
  const byHolder = new Map<string, TokenState[]>();
  for (const t of tokens) {
    const key = t.owner.toLowerCase();
    byHolder.set(key, [...(byHolder.get(key) ?? []), t]);
  }
  const problems: string[] = [];
  for (const held of byHolder.values()) {
    const holder = held[0].owner;
    const code = await withRetry(() => provider.getCode(holder), { log });
    if (code === '0x') continue; // a plain account receives anything
    let accepted = false;
    try {
      const answer = await withRetry(
        () =>
          provider.call({
            to: holder,
            from: targetAddress,
            data: RECEIVER.encodeFunctionData('onERC721Received', [
              operator,
              ethers.ZeroAddress,
              held[0].tokenId,
              '0x',
            ]),
          }),
        { log },
      );
      accepted = answer.startsWith(ERC721_RECEIVED_MAGIC);
    } catch (e) {
      // Only the holder's own failure (a revert) means "cannot receive". An RPC that keeps
      // failing, or a node that refuses the request, says nothing about the holder.
      if (classifyRpcError(e) !== 'contract') throw e;
    }
    if (!accepted) {
      problems.push(
        `holder ${holder} is a contract that does not accept ERC-721 tokens (onERC721Received): ` +
          `${held.length} token(s) cannot be re-minted to it, first ${held[0].tokenId}`,
      );
    }
  }
  return problems;
}

/** Waits until the node this script talks to has seen `expected` tokens on the target. */
async function waitForSupply(target: Nft, expected: number, log: Log): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const supply = Number(await withRetry(() => target.totalSupply(), { log }));
    if (supply >= expected) return;
    if (attempt >= 20) {
      throw new Error(
        `[migrate] the RPC node still reports ${supply} tokens on the target after the mint of ` +
          `token #${expected} was confirmed. Run again to continue.`,
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/**
 * Why a mint could not be sent, with the contract's own reason by name when there is one.
 * ethers decodes custom errors for calls, not for sends, so a refused estimateGas arrives as
 * "execution reverted (unknown custom error)" with the selector in hex.
 */
export function sendFailureReason(target: Nft, e: unknown): string {
  const data = revertData(e);
  const revert = data ? target.interface.parseError(data) : null;
  if (!revert) return shortError(e);
  const args = revert.args.length > 0 ? `(${revert.args.join(', ')})` : '()';
  return `the contract refused it with ${revert.name}${args}`;
}

/**
 * Brings the target up to the source. Throws (before sending anything) when the
 * target is not an exact prefix of the source, when the signer is not the
 * target's authorizedSigner, when a holder cannot receive its token, or when a
 * token's H3 strings are unknown.
 */
export async function migrate(opts: MigrateOptions): Promise<MigrateResult> {
  const { source, target, seedSigner, execute } = opts;
  const log = opts.log ?? (() => {});
  if (opts.limit !== undefined && !(Number.isInteger(opts.limit) && opts.limit >= 1)) {
    // NaN would mint nothing and report success; a negative value would mint "all but the last n".
    throw new Error(`[migrate] limit must be a positive integer (got ${opts.limit})`);
  }
  const targetAddress = await target.getAddress();
  const provider = target.runner?.provider;
  if (!provider) throw new Error('[migrate] target contract has no provider');
  const chainId = (await provider.getNetwork()).chainId;

  if (targetAddress.toLowerCase() === (await source.getAddress()).toLowerCase()) {
    throw new Error('[migrate] source and target are the same contract');
  }
  const signerAddress = await seedSigner.getAddress();
  const authorized: string = await target.authorizedSigner();
  if (authorized.toLowerCase() !== signerAddress.toLowerCase()) {
    throw new Error(
      `[migrate] SEED_SIGNER (${signerAddress}) is not the target's authorizedSigner (${authorized}). ` +
        'Deploy the target with INITIAL_AUTHORIZED_SIGNER set to the seeding key.',
    );
  }

  log('Reading source…');
  const sourceTokens = await readTokens(source, log);
  log('Reading target…');
  const targetBefore = await readTokens(target, log);

  // The target must be an exact prefix of the source — otherwise tree ids / tree
  // indexes (plain counters) can no longer line up and continuing would bake that in.
  const prefix = compareStates(sourceTokens, targetBefore);
  if (prefix.errors.length > 0) {
    throw new Error(
      '[migrate] the target is not an exact prefix of the source — refusing to continue:\n  ' +
        prefix.errors.slice(0, 20).join('\n  '),
    );
  }

  const pending = sourceTokens.slice(targetBefore.length);
  const batch = opts.limit === undefined ? pending : pending.slice(0, opts.limit);

  // Checked for everything still to mint, not just this run's batch: a holder that cannot
  // receive would stop the migration at its token, however the runs are split.
  const blockers = await findUnreceivableHolders(target, pending, log);
  // A run that would send stops here — before the log scan, which is thousands of requests
  // for a run already known to go nowhere. (A dry run goes on: it lists everything it finds.)
  if (execute && blockers.length > 0) {
    throw new Error(
      '[migrate] some holders cannot receive their token — nothing was sent:\n  ' +
        blockers.join('\n  '),
    );
  }

  // Only now, and only when something is left to mint: the scan is thousands of requests.
  const h3ByTokenId =
    pending.length === 0
      ? new Map<bigint, H3>()
      : typeof opts.h3ByTokenId === 'function'
        ? await opts.h3ByTokenId()
        : opts.h3ByTokenId;
  for (const t of batch) {
    if (!h3ByTokenId.has(t.tokenId)) {
      throw new Error(
        `[migrate] no FumiMinted log found for token ${t.tokenId} — is MIGRATE_SOURCE_START_BLOCK at or before the source's deploy block?`,
      );
    }
  }

  log(
    `Source ${sourceTokens.length} tokens, target ${targetBefore.length}; ` +
      `${pending.length} to mint${batch.length !== pending.length ? ` (this run: ${batch.length})` : ''}.`,
  );
  if (!execute) {
    log('DRY RUN — nothing sent. Set MIGRATE_EXECUTE=1 to mint.');
    return {
      sourceCount: sourceTokens.length,
      targetCountBefore: targetBefore.length,
      minted: 0,
      remaining: pending.length,
      errors: [...prefix.ownerDiffs, ...blockers],
      warnings: prefix.warnings,
    };
  }

  const domain = { name: 'NOROSI', version: '3', chainId, verifyingContract: targetAddress };
  let minted = 0;
  // Mint nonces are read once per holder and counted here. Re-reading after every mint
  // would trust the node to have caught up with the transaction that was just confirmed;
  // a lagging node hands back the old nonce and the next signature is rejected.
  const mintNonces = new Map<string, bigint>();
  for (const t of batch) {
    const h3 = h3ByTokenId.get(t.tokenId)!;
    const holderKey = t.owner.toLowerCase();
    const nonce: bigint =
      mintNonces.get(holderKey) ?? (await withRetry(() => target.nonces(t.owner), { log }));
    const latest = await withRetry(() => provider.getBlock('latest'), { log });
    if (!latest) throw new Error('[migrate] the RPC node returned no latest block. Run again.');
    const deadline = BigInt(latest.timestamp) + SIGNATURE_TTL_SECONDS;
    const common = {
      to: t.owner,
      latitude: t.latitude,
      longitude: t.longitude,
      elevation: t.elevation,
      colorIndex: t.colorIndex,
      message: t.message,
      ...h3,
      nonce,
      deadline,
    };
    const h3Tuple = [h3.h3r6, h3.h3r8, h3.h3r10, h3.h3r12];

    const sendMint = async (): Promise<ContractTransactionResponse> => {
      if (t.parentTokenId === null) {
        const signature = await seedSigner.signTypedData(domain, MINT_TYPES, common);
        return target.signedMint(
          t.owner,
          t.latitude,
          t.longitude,
          t.elevation,
          t.colorIndex,
          t.message,
          h3Tuple,
          deadline,
          signature,
        );
      } else {
        const refAddresses = [targetAddress];
        const refTokenIds = [t.parentTokenId];
        const signature = await seedSigner.signTypedData(domain, MINT_WITH_CHAIN_TYPES, {
          ...common,
          refAddresses,
          refTokenIds,
        });
        return target.signedMintWithChain(
          t.owner,
          refAddresses,
          refTokenIds,
          t.latitude,
          t.longitude,
          t.elevation,
          t.colorIndex,
          t.message,
          h3Tuple,
          deadline,
          signature,
        );
      }
    };
    let tx: ContractTransactionResponse;
    try {
      tx = await sendMint();
    } catch (e) {
      // estimateGas runs the mint first, so a mint the contract refuses fails here, unsent —
      // as does a gas wallet that ran dry. Name the token: the raw error does not.
      throw new Error(
        `[migrate] the mint of token ${t.tokenId} could not be sent: ${sendFailureReason(target, e)}. ` +
          `${targetBefore.length + minted} of ${sourceTokens.length} tokens are on the target. ` +
          'Fix the cause and run again — the script reads the target first and continues from ' +
          'what it holds.',
      );
    }
    try {
      // With a time limit: a transaction that is dropped (underpriced, reorged out) would
      // otherwise be waited for forever, without a word.
      await tx.wait(1, MINT_CONFIRM_TIMEOUT_MS);
    } catch (e) {
      // ethers throws from wait() for a transaction that was mined and reverted
      // (CALL_EXCEPTION, with the receipt) — that one IS confirmed, and failed.
      if ((e as { code?: string }).code === 'CALL_EXCEPTION') {
        throw new Error(
          `[migrate] mint of token ${t.tokenId} reverted on-chain (tx ${tx.hash}): this ` +
            'transaction minted nothing. If an earlier run stopped at "was not confirmed" for ' +
            'the same token, that transaction may have been mined since — then the token is ' +
            'there, and running again continues after it. Otherwise find the reason on the ' +
            'explorer (an expired or stale signature, a holder that cannot receive) first.',
        );
      }
      throw new Error(
        `[migrate] mint of token ${t.tokenId} (tx ${tx.hash}) was not confirmed: ${shortError(e)}. ` +
          'Look the transaction up on the explorer. While it is still pending, do not run again: ' +
          'a new run signs this token once more and sends it behind this transaction, and the ' +
          'second copy reverts once this one is mined. When it has been mined or dropped (or ' +
          'replaced with a higher fee), run again — the script continues from what the target holds.',
      );
    }
    minted++;
    mintNonces.set(holderKey, nonce + 1n);
    // The next mint may relay this one, and the final comparison reads everything back.
    await waitForSupply(target, targetBefore.length + minted, log);
    if (minted % 25 === 0 || minted === batch.length) {
      log(`  minted ${targetBefore.length + minted}/${sourceTokens.length} (last tx ${tx.hash})`);
    }
  }

  if (minted === 0) {
    // Nothing was sent, so both lists are as they were read moments ago and already
    // compared: the second run after pause() costs one read of each contract, not two.
    return {
      sourceCount: sourceTokens.length,
      targetCountBefore: targetBefore.length,
      minted,
      remaining: pending.length,
      errors: prefix.ownerDiffs,
      warnings: prefix.warnings,
    };
  }

  log('Verifying target against source…');
  // Against the source as it is NOW, not as it was before minting: the mints took a while,
  // and a source that is not paused yet may have minted or moved tokens in the meantime.
  const sourceAfter = await readTokens(source, log);
  const targetAfter = await readTokens(target, log);
  const result = compareStates(sourceAfter, targetAfter);
  return {
    sourceCount: sourceAfter.length,
    targetCountBefore: targetBefore.length,
    minted,
    remaining: sourceAfter.length - targetAfter.length,
    errors: [...result.errors, ...result.ownerDiffs],
    warnings: result.warnings,
  };
}

/**
 * The signer that pays for the mints on a real network. NonceManager counts the gas payer's
 * transaction nonce locally, for the same reason the mint nonces are counted locally:
 * hundreds of transactions in a row must not depend on every node having seen the previous one.
 */
export function gasPayerFromKey(privateKey: string): Signer {
  return new ethers.NonceManager(new ethers.Wallet(privateKey, ethers.provider));
}

function requireEnv(name: string): string {
  const v = (process.env[name] ?? '').trim();
  if (!v) throw new Error(`[migrate] ${name} is required`);
  return v;
}

async function main() {
  const networkName = hre.network.name;
  const isLocal = networkName === 'hardhat' || networkName === 'localhost';
  const log: Log = (line) => console.log(line);

  const sourceAddress = ethers.getAddress(requireEnv('MIGRATE_SOURCE'));
  let targetAddress = (process.env.MIGRATE_TARGET ?? '').trim();
  if (!targetAddress) targetAddress = deployedNftAddress(networkName);
  targetAddress = ethers.getAddress(targetAddress);
  const startBlock = Number(requireEnv('MIGRATE_SOURCE_START_BLOCK'));
  const chunk = Number(process.env.MIGRATE_LOG_CHUNK ?? '1800');
  const limitRaw = (process.env.MIGRATE_LIMIT ?? '').trim();
  const limit = limitRaw ? Number(limitRaw) : undefined;
  const execute = process.env.MIGRATE_EXECUTE === '1';
  if (!Number.isInteger(startBlock) || startBlock < 0 || !Number.isInteger(chunk) || chunk < 1) {
    throw new Error('[migrate] MIGRATE_SOURCE_START_BLOCK / MIGRATE_LOG_CHUNK must be integers');
  }
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) {
    throw new Error(`[migrate] MIGRATE_LIMIT must be a positive integer (got "${limitRaw}")`);
  }

  const seedSigner = new ethers.Wallet(requireEnv('SEED_SIGNER_PRIVATE_KEY'));
  const senderKey = (process.env.SEED_SENDER_PRIVATE_KEY ?? '').trim();
  if (!senderKey && !isLocal) {
    throw new Error(
      '[migrate] SEED_SENDER_PRIVATE_KEY is required on a real network: the default hardhat signer ' +
        'there is the deployer (possibly the owner Ledger), which must not sign hundreds of mints.',
    );
  }
  const sender: Signer = senderKey ? gasPayerFromKey(senderKey) : (await ethers.getSigners())[0];

  const source = nftAt(sourceAddress, ethers.provider);
  const target = nftAt(targetAddress, sender);

  console.log('\n' + '='.repeat(70));
  console.log(`Re-mint ${sourceAddress} → ${targetAddress} on ${networkName}`);
  console.log('='.repeat(70));
  console.log('  Gas payer:     ', await sender.getAddress());
  console.log('  Seeding signer:', seedSigner.address);
  console.log('  Source paused: ', await source.paused());
  console.log('  Mode:          ', execute ? 'EXECUTE' : 'dry run');

  // Only the log scan moves to MIGRATE_LOG_RPC_URL; the reads, the mints and their receipts
  // stay on the network's RPC.
  const logRpcUrl = (process.env.MIGRATE_LOG_RPC_URL ?? '').trim();
  let logSource = source;
  if (logRpcUrl) {
    const logProvider = new ethers.JsonRpcProvider(logRpcUrl, undefined, { batchMaxCount: 1 });
    const [logChain, chain] = await Promise.all([
      logProvider.getNetwork(),
      ethers.provider.getNetwork(),
    ]);
    if (logChain.chainId !== chain.chainId) {
      throw new Error(
        `[migrate] MIGRATE_LOG_RPC_URL is chain ${logChain.chainId}, the network is ${chain.chainId}`,
      );
    }
    logSource = nftAt(sourceAddress, logProvider);
    console.log('  Log scan via:  ', new URL(logRpcUrl).host);
  }

  // Called by migrate() only if something is left to mint, and after it has read the
  // source — so the scan ends at a block that already contains every token it listed.
  const h3ByTokenId = async () => {
    const head = await ethers.provider.getBlockNumber();
    log(`Scanning FumiMinted logs ${startBlock}..${head} in chunks of ${chunk}…`);
    return readH3FromLogs(logSource, startBlock, head, chunk, log);
  };

  const result = await migrate({ source, target, seedSigner, h3ByTokenId, execute, limit, log });

  for (const w of result.warnings) console.log('  ⚠️ ', w);
  console.log(
    `\nSource ${result.sourceCount} | target before ${result.targetCountBefore} | ` +
      `minted ${result.minted} | remaining ${result.remaining}`,
  );
  if (result.errors.length > 0) {
    for (const e of result.errors) console.error('  ❌', e);
    // Not always a data difference: a dry run lists holders that cannot receive here too.
    throw new Error(`[migrate] ${result.errors.length} problem(s), listed above`);
  }
  if (execute && result.remaining === 0) {
    console.log('✅ Target matches source, token for token.');
  } else if (execute) {
    console.log(`Not finished: ${result.remaining} token(s) still to mint. Run again.`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
