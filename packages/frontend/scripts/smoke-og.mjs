#!/usr/bin/env node
/**
 * Read-only OG smoke test (Issue #174). NO transactions / NO gas.
 *
 * Scope: this verifies the OG *read path* against the configured deployment —
 * it does NOT replace the #153 final gate, which still requires at least one
 * real Mainnet `signedMint` to exercise signing → nonce → on-chain write.
 *
 * What it checks for an existing token id:
 *   1. GET <BASE_URL>/api/og/<id> → 200, Content-Type image/png, PNG magic
 *      bytes, and an IHDR of 1200×630.
 *   2. The configured contract's tokenURI(<id>) resolves over RPC_URL — proving
 *      OG is pointed at the right chain/contract (a still-Amoy-hardcoded OG would
 *      500 on a Polygon-only id).
 *
 * Empty Mainnet (no tokens minted yet) → SKIP (exit 0); re-run after the first
 * #153 signedMint. Genuine verification failures → exit 1.
 *
 * Env:
 *   BASE_URL          default https://norosi.xyz
 *   RPC_URL           RPC endpoint for tokenURI cross-check (+ optional discovery)
 *   CONTRACT_ADDRESS  active NFT contract (= NEXT_PUBLIC_CONTRACT_ADDRESS)
 *   CHAIN_ID          informational, logged
 *   TOKEN_ID          test this id directly (skip discovery)
 *   SUBGRAPH_URL      discover the lowest minted token id via The Graph
 */
import { createPublicClient, http } from 'viem';

const BASE_URL = (process.env.BASE_URL || 'https://norosi.xyz').replace(/\/+$/, '');
const RPC_URL = process.env.RPC_URL;
const CONTRACT = process.env.CONTRACT_ADDRESS;
const CHAIN_ID = process.env.CHAIN_ID || '(unset)';
const TOKEN_ID = process.env.TOKEN_ID;
const SUBGRAPH_URL = process.env.SUBGRAPH_URL;

const TOKEN_URI_ABI = [
  {
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    name: 'tokenURI',
    outputs: [{ name: '', type: 'string' }],
    stateMutability: 'view',
    type: 'function',
  },
];

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}
function skip(msg) {
  console.log(`SKIP: ${msg}`);
  process.exit(0);
}
function pass(msg) {
  console.log(`PASS: ${msg}`);
  process.exit(0);
}

async function discoverTokenId() {
  if (TOKEN_ID) return TOKEN_ID;
  if (SUBGRAPH_URL) {
    const query = '{ tokens(first: 1, orderBy: tokenId, orderDirection: asc) { tokenId } }';
    const res = await fetch(SUBGRAPH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    if (!res.ok) fail(`subgraph query failed: HTTP ${res.status}`);
    const json = await res.json();
    return json?.data?.tokens?.[0]?.tokenId ?? null;
  }
  return null;
}

function parsePngDimensions(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) {
    if (buf[i] !== sig[i]) return null; // not a PNG
  }
  // IHDR is the first chunk: [4 len][4 'IHDR'][4 width][4 height]...
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

async function main() {
  console.log(`OG smoke → ${BASE_URL} (chain ${CHAIN_ID}, contract ${CONTRACT || '(unset)'})`);

  const tokenId = await discoverTokenId();
  if (!tokenId) {
    skip('no token id (set TOKEN_ID or SUBGRAPH_URL, or wait for the first Mainnet mint)');
  }

  // 1. Cross-check the on-chain contract reads this token (right chain/contract).
  if (RPC_URL && CONTRACT) {
    const client = createPublicClient({ transport: http(RPC_URL) });
    try {
      await client.readContract({
        address: CONTRACT,
        abi: TOKEN_URI_ABI,
        functionName: 'tokenURI',
        args: [BigInt(tokenId)],
      });
    } catch (err) {
      // A token we selected (TOKEN_ID) or discovered (SUBGRAPH_URL indexes the
      // configured contract) failing to read is the wrong-chain/wrong-contract bug
      // this smoke exists to catch — fail, do not skip. To legitimately skip before
      // the first Mainnet mint, omit TOKEN_ID/SUBGRAPH_URL (→ no token id → SKIP).
      fail(
        `tokenURI(${tokenId}) did not resolve on the configured RPC_URL/contract ` +
          `(${err.shortMessage || err.message}) — wrong chain/contract, or the selected token does not exist`,
      );
    }
  } else {
    console.log('  (RPC_URL/CONTRACT_ADDRESS unset — skipping on-chain cross-check)');
  }

  // 2. The OG endpoint returns a valid 1200×630 PNG.
  const url = `${BASE_URL}/api/og/${tokenId}`;
  const res = await fetch(url);
  if (res.status !== 200) fail(`${url} → HTTP ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('image/png')) fail(`${url} → Content-Type "${ct}" (expected image/png)`);

  const buf = Buffer.from(await res.arrayBuffer());
  const dims = parsePngDimensions(buf);
  if (!dims) fail(`${url} → body is not a PNG (bad magic bytes)`);
  if (dims.width !== 1200 || dims.height !== 630) {
    fail(`${url} → ${dims.width}×${dims.height} (expected 1200×630)`);
  }

  pass(`token ${tokenId}: /api/og returned a ${dims.width}×${dims.height} PNG`);
}

main().catch((err) => fail(err?.stack || String(err)));
