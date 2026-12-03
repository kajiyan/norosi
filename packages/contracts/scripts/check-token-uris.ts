/**
 * Fetches every token's tokenURI (and the contractURI) and checks that each one
 * is something a marketplace can actually show — Issue #426:
 *  - a base64 JSON data URI with the expected fields and the right external_url;
 *  - an image that is a base64 SVG, valid UTF-8 and well-formed XML;
 *  - base64 that a BROWSER can decode, at every level, including data URLs embedded
 *    in the SVG (the V1 font was well-formed XML around base64 no browser could read);
 *  - an SVG that refers to nothing outside itself.
 *
 * What it cannot judge is the picture: a renderer that draws the wrong thing, or
 * leaves something out, still passes. Look at the images before `lockRenderer()`.
 *
 * Two uses:
 *  1. After a deploy / re-mint: prove every live token renders.
 *  2. BEFORE `setRenderer` / `lockRenderer`: set CHECK_CANDIDATE_RENDERER to a
 *     deployed-but-not-yet-active renderer. Each token's raw state
 *     (`tokenView`) is fed to the candidate, so a broken renderer is caught
 *     while the current one is still serving. (Needs a V2 contract. The plain
 *     mode also runs against V1 — where it reports every token, because V1's
 *     embedded font is the Issue #426 failure this check exists to catch.)
 *
 * Read-only: sends no transactions.
 *
 *   cd packages/contracts
 *   pnpm exec hardhat run scripts/check-token-uris.ts --network polygon
 *   CHECK_CANDIDATE_RENDERER=0x… pnpm exec hardhat run scripts/check-token-uris.ts --network polygon
 *
 * Env:
 *   CHECK_TARGET               GeoRelationalNFT address (default: the network's
 *                              deployments/deployment-<network>-latest.json)
 *   CHECK_CANDIDATE_RENDERER   IGeoMetadata to test instead of the active renderer
 */
import hre, { ethers } from 'hardhat';
import type { BaseContract, Result } from 'ethers';
import {
  assertSelfContainedSvg,
  assertWellFormedXml,
  decodeJsonDataUri,
  decodeTokenUri,
} from '../test/helpers/xml';
import { classifyRpcError, deployedNftAddress, shortError, withRetry } from './cutover-shared';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyContract = BaseContract & Record<string, any>;

export type UriFailure = { subject: string; reason: string };

const REQUIRED_KEYS = ['name', 'description', 'external_url', 'image', 'attributes'];

/** Throws with a human-readable reason when a tokenURI would not render. */
export function validateTokenUri(
  uri: string,
  nftAddress: string,
  tokenId: bigint,
  chainId: bigint,
): void {
  const { json, svg } = decodeTokenUri(uri); // base64 JSON + base64 SVG + strict UTF-8
  for (const key of REQUIRED_KEYS) {
    if (json[key] === undefined) throw new Error(`metadata is missing "${key}"`);
  }
  if (!Array.isArray(json.attributes) || json.attributes.length === 0) {
    throw new Error('metadata "attributes" is not a non-empty array');
  }
  // The whole URL, chain slug included. The renderer picks the slug from block.chainid, and
  // its "polygon" branch never runs in the repo's tests (hardhat is 31337) — a run of this
  // script against Polygon is what checks it. The slugs are the app's /item/<chain>/ routes.
  const slug = chainId === 137n ? 'polygon' : 'amoy';
  const expectedUrl = `https://norosi.xyz/item/${slug}/${nftAddress.toLowerCase()}/${tokenId}`;
  if (json.external_url !== expectedUrl) {
    throw new Error(`external_url is "${json.external_url}", expected ${expectedUrl}`);
  }
  if (!svg.startsWith('<svg') || !svg.endsWith('</svg>')) {
    throw new Error('image is not a single <svg>…</svg> document');
  }
  assertWellFormedXml(svg);
  assertSelfContainedSvg(svg);
}

/** Throws when a contractURI is not a base64 JSON data URI with a name. */
export function validateContractUri(uri: string): void {
  const json = decodeJsonDataUri(uri, 'contractURI'); // strict UTF-8, like a tokenURI
  if (typeof json.name !== 'string' || json.name.length === 0) {
    throw new Error('contractURI JSON has no name');
  }
}

/**
 * Checks the contractURI and every token. With `candidate`, the candidate
 * renderer is exercised on each token's `tokenView` instead of the active one.
 *
 * A failure in the result is the renderer's: a revert, or output that would not show.
 * A failure of the RPC itself (rate limit, timeout) is retried and, if it persists,
 * thrown — it is never reported as "this token does not render".
 */
export async function checkTokenUris(
  nft: AnyContract,
  opts: { candidate?: AnyContract; log?: (line: string) => void } = {},
): Promise<{ checked: number; failures: UriFailure[] }> {
  const log = opts.log ?? (() => {});
  const nftAddress = await nft.getAddress();
  const provider = nft.runner!.provider!;
  const { chainId } = await provider.getNetwork();
  // The candidate is called as the NFT contract calls it on-chain (msg.sender = the NFT), so
  // a renderer that looks at its caller is checked under the condition it will run in. Read
  // through the bare provider: a signer refuses a call whose `from` is not its own address.
  const candidate = opts.candidate?.connect(provider) as AnyContract | undefined;
  const asNft = { from: nftAddress };
  const failures: UriFailure[] = [];

  /** Runs one read; returns the renderer's own failure as a reason, rethrows RPC trouble. */
  async function fetchUri(read: () => Promise<string>): Promise<{ uri?: string; reason?: string }> {
    try {
      return { uri: await withRetry(read, { log }) };
    } catch (e) {
      // Only the contract's own answer — a revert, or return data that does not decode — is
      // "this does not render". A request that is wrong (an ABI that does not fit the
      // contract) or an RPC that keeps failing is this script's trouble, and is thrown.
      if (classifyRpcError(e) !== 'contract') throw e;
      return { reason: shortError(e) };
    }
  }
  function validate(
    subject: string,
    fetched: { uri?: string; reason?: string },
    check: (uri: string) => void,
  ) {
    if (fetched.uri === undefined) {
      failures.push({ subject, reason: fetched.reason! });
      return;
    }
    try {
      check(fetched.uri);
    } catch (e) {
      failures.push({ subject, reason: shortError(e) });
    }
  }

  validate(
    'contractURI',
    await fetchUri(() => (candidate ? candidate.contractURI.staticCall(asNft) : nft.contractURI())),
    validateContractUri,
  );

  const count = Number(await withRetry(() => nft.totalSupply(), { log }));
  for (let i = 0; i < count; i++) {
    const tokenId: bigint = await withRetry(() => nft.tokenByIndex(i), { log });
    let fetched: { uri?: string; reason?: string };
    if (candidate) {
      // The token's raw state is the TARGET's to give. If it cannot (a contract without
      // tokenView — V1), that is not the candidate failing to render: stop and say so.
      let view: Record<string, unknown>;
      try {
        // ethers returns a frozen Result; toObject() makes it passable as a struct argument.
        view = (await withRetry<Result>(() => nft.tokenView(tokenId), { log })).toObject();
      } catch (e) {
        // Only the contract's own answer supports that reading (V1 has no tokenView: the
        // call reverts). An RPC that kept failing says nothing about the target.
        if (classifyRpcError(e) !== 'contract') throw e;
        throw new Error(
          `[check] ${nftAddress} could not give tokenView(${tokenId}) — a candidate renderer ` +
            `can only be checked against a V2 contract: ${shortError(e)}`,
        );
      }
      fetched = await fetchUri(() => candidate.tokenURI.staticCall(view, asNft));
    } else {
      fetched = await fetchUri(() => nft.tokenURI(tokenId));
    }
    validate(`token ${tokenId} (#${i})`, fetched, (uri) =>
      validateTokenUri(uri, nftAddress, tokenId, chainId),
    );
    if ((i + 1) % 100 === 0) log(`  checked ${i + 1}/${count}`);
  }
  return { checked: count, failures };
}

async function main() {
  const networkName = hre.network.name;
  let target = (process.env.CHECK_TARGET ?? '').trim();
  if (!target) target = deployedNftAddress(networkName);
  const candidateAddress = (process.env.CHECK_CANDIDATE_RENDERER ?? '').trim();

  // The compiled ABIs, not a hand-written copy: `TokenView` is passed from one contract to
  // the other, so a copy that fell behind would call the candidate with the wrong selector
  // and report every token as "does not render". (V1 answers the calls the plain mode makes —
  // totalSupply / tokenByIndex / tokenURI / contractURI — under the same signatures.)
  // Attached to the provider, not to a signer: this script only reads.
  const at = async (artifact: string, address: string) =>
    new ethers.Contract(
      ethers.getAddress(address),
      (await hre.artifacts.readArtifact(artifact)).abi,
      ethers.provider,
    ) as AnyContract;
  const nft = await at('GeoRelationalNFT', target);
  const candidate = candidateAddress ? await at('IGeoMetadata', candidateAddress) : undefined;

  console.log(`\nChecking tokenURIs of ${target} on ${networkName}`);
  console.log(
    candidate
      ? `  through CANDIDATE renderer ${candidateAddress}`
      : '  through the active renderer',
  );

  const { checked, failures } = await checkTokenUris(nft, {
    candidate,
    log: (line) => console.log(line),
  });
  for (const f of failures) console.error(`  ❌ ${f.subject}: ${f.reason}`);
  console.log(`\n${checked} tokens checked, ${failures.length} failure(s).`);
  if (failures.length > 0) process.exit(1);
  console.log('✅ Every tokenURI is valid JSON with a well-formed, self-contained SVG.');
  console.log('   (This does not judge the picture — look at the images too.)');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
