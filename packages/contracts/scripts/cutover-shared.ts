/**
 * Shared by the cutover scripts (migrate-v1.ts, check-token-uris.ts): telling a transient RPC
 * failure from a real one, repeating a read, and finding the deployed contract. No side
 * effects and no keys — safe to import from a read-only script.
 */
import fs from 'fs';
import path from 'path';

export type Log = (line: string) => void;

/**
 * What went wrong with an RPC call:
 *  - `contract`  the contract answered, and the answer is a failure: a revert, return data
 *                that does not decode, or a call that ran out of gas / of the node's
 *                execution time. Asking again gives the same answer.
 *  - `rejected`  the request itself is wrong and will stay wrong: arguments that do not fit
 *                the ABI, a method the node does not have, parameters it calls invalid.
 *  - `transient` everything else — rate limit, timeout, dropped connection, and any failure
 *                this cannot name. Worth repeating.
 */
export type RpcFailure = 'contract' | 'rejected' | 'transient';

const CONTRACT_FAILURE_CODES = new Set(['CALL_EXCEPTION', 'BAD_DATA']);
const REJECTED_CODES = new Set([
  'INVALID_ARGUMENT',
  'MISSING_ARGUMENT',
  'UNEXPECTED_ARGUMENT',
  'UNSUPPORTED_OPERATION',
  'NOT_IMPLEMENTED',
  'NUMERIC_FAULT',
  'BUFFER_OVERRUN',
  'VALUE_MISMATCH',
  'UNCONFIGURED_NAME',
]);

/**
 * Node wordings for "the call ran, and failed": a revert, or the call running out of what
 * the node allows it — gas, or its execution time limit for one eth_call (geth: "execution
 * aborted (timeout = 5s)"). These come without revert data and often with a generic code
 * (-32000), so the wording is all there is. A plain network "timeout" is deliberately not
 * matched: that one is worth repeating.
 */
const CONTRACT_FAILURE_MESSAGE =
  /revert|VM Exception|invalid opcode|out of gas|gas required exceeds|exceeds (?:block )?gas limit|execution aborted/i;

function errorChain(e: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth++) {
    const o = cur as Record<string, unknown>;
    out.push(o);
    cur = o.error ?? o.cause ?? o.info;
  }
  return out;
}

export function classifyRpcError(e: unknown): RpcFailure {
  let rejected = false;
  for (const o of errorChain(e)) {
    if (typeof o.code === 'string' && CONTRACT_FAILURE_CODES.has(o.code)) return 'contract';
    // A revert reported without an ethers code — by a node ("execution reverted") or by the
    // in-process hardhat network (a SolidityError: "Transaction reverted…", data "0x…").
    // Only a revert carries hex `data`; a rate limit or a timeout does not.
    if (typeof o.data === 'string' && o.data.startsWith('0x')) return 'contract';
    if (typeof o.message === 'string' && CONTRACT_FAILURE_MESSAGE.test(o.message)) {
      return 'contract';
    }
    if (typeof o.code === 'string' && REJECTED_CODES.has(o.code)) rejected = true;
    // JSON-RPC: -32601 method not found, -32602 invalid params. Providers report "block range
    // too wide" under many other codes too (-32600, -32000, -32005 …), which they also use for
    // rate limits — those cannot be told apart, so they count as transient.
    if (o.code === -32601 || o.code === -32602) rejected = true;
  }
  return rejected ? 'rejected' : 'transient';
}

/** True when an RPC failure is worth repeating (see {@link classifyRpcError}). */
export function isRetryableRpcError(e: unknown): boolean {
  return classifyRpcError(e) === 'transient';
}

export function shortError(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 200);
}

/** The revert data an RPC error carries, wherever ethers or the node nested it. */
export function revertData(e: unknown): string | undefined {
  for (const o of errorChain(e)) {
    if (typeof o.data === 'string' && /^0x[0-9a-f]{8}/i.test(o.data)) return o.data;
  }
  return undefined;
}

/**
 * Repeats a read with a growing pause. Reading ~500 tokens is a few thousand RPC calls,
 * enough to hit a provider's rate limit, and a failed read is always safe to repeat.
 * Only transient failures are repeated — a revert or a wrong ABI fails at once — and
 * every repeat is reported, so a wait is never silent. A failure that keeps coming back
 * is given up on after about four minutes (5 + 10 + 20 + 40 + 60 + 60 + 60 s).
 */
export async function withRetry<T>(
  read: () => Promise<T>,
  opts: { log?: Log; baseDelayMs?: number; attempts?: number } = {},
): Promise<T> {
  const log = opts.log ?? ((line: string) => console.warn(line));
  const base = opts.baseDelayMs ?? 5000;
  const attempts = opts.attempts ?? 8;
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (e) {
      if (attempt >= attempts || !isRetryableRpcError(e)) throw e;
      // 5s, 10s, 20s, 40s, then 60s: long enough to outlast a per-minute rate-limit window.
      const waitMs = Math.min(base * 2 ** (attempt - 1), base * 12);
      log(
        `  RPC error, retry ${attempt}/${attempts - 1} in ${Math.round(waitMs / 1000)}s: ${shortError(e)}`,
      );
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

/** The GeoRelationalNFT address in `deployments/deployment-<network>-latest.json`. */
export function deployedNftAddress(networkName: string): string {
  const manifest = path.join(
    __dirname,
    '..',
    'deployments',
    `deployment-${networkName}-latest.json`,
  );
  return JSON.parse(fs.readFileSync(manifest, 'utf8')).contracts.GeoRelationalNFT;
}
