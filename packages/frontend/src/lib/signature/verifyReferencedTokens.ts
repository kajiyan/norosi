import 'server-only';
import {
  BaseError,
  HttpRequestError,
  TimeoutError,
  InternalRpcError,
  LimitExceededRpcError,
} from 'viem';
import type { PublicClient } from 'viem';

/**
 * Mint-time ERC-5521 reference verification with a bounded total time budget
 * (Issue #210, hardening #2).
 *
 * The chain-mint flow lets a caller supply up to 10 referenced tokens, each of
 * which must exist (`ownerOf` reverts otherwise). The previous inline loop in
 * `/api/signature` had no per-call or total timeout, so a single slow RPC could
 * consume the route's whole budget (`LOOKUP_BUDGET_MS`). This helper bounds the entire loop to a
 * single shared `AbortSignal` and reports WHY it stopped so the route can map a
 * timeout to a retryable 503 while keeping a genuine "token does not exist"
 * revert as a terminal 400.
 *
 * The cancellation is enforced in two layers:
 *  1. `raceAbort` races each `readContract` against the shared signal. This is
 *     the layer that makes the timeout observable in tests, where viem is fully
 *     mocked and the transport-level `fetchOptions.signal` never runs.
 *  2. The route also passes the same signal into the viem HTTP transport
 *     (`fetchOptions.signal`) so the real in-flight fetch is aborted in prod.
 */

/** Thrown internally when the shared abort signal fires mid-verification. */
export class ReferenceVerifyAbortError extends Error {
  constructor() {
    super('Reference verification aborted');
    this.name = 'ReferenceVerifyAbortError';
  }
}

export type RefVerifyResult =
  | { ok: true }
  // `nonexistent` → token genuinely does not exist (terminal 400);
  // `timeout` → shared budget/abort fired; `service` → transient RPC/transport
  // failure. The latter two are retryable (503).
  | { ok: false; kind: 'nonexistent' | 'timeout' | 'service'; index: number };

/**
 * Classify a `readContract` rejection as a transient RPC/transport failure
 * (retryable → 503) rather than a genuine `ownerOf` revert (terminal → 400).
 *
 * viem wraps every readContract error in `ContractFunctionExecutionError`, but
 * the `.cause` differs: a real revert resolves to `ContractFunctionRevertedError`
 * / `ContractFunctionZeroDataError`, whereas a transport blip keeps the original
 * `HttpRequestError` / `TimeoutError` (or a retryable JSON-RPC error) in the
 * chain. We walk the chain for the latter set — the same errors viem's own
 * `shouldRetry` would have absorbed before this route disabled retries
 * (`retryCount: 0`). Anything not positively identified as transient defaults to
 * a revert, so a truly nonexistent token can never become an endless 503 loop.
 */
function isTransientRpcError(e: unknown): boolean {
  if (e instanceof BaseError) {
    return !!e.walk(
      (err) =>
        err instanceof HttpRequestError || // network / HTTP 4xx-5xx
        err instanceof TimeoutError || // request timed out
        err instanceof InternalRpcError || // -32603 internal error
        err instanceof LimitExceededRpcError, // -32005 rate limited
    );
  }
  // Native fetch/abort failures that somehow escaped viem's wrapping.
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

const OWNER_OF_ABI = [
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
] as const;

/**
 * Default total budget (ms) for the whole reference-verification loop. Applied
 * when `MINT_REF_VERIFY_BUDGET_MS` is unset, non-numeric, ≤ 0, fractional, or
 * above the upper bound. 2s comfortably covers up to 10 `ownerOf` calls against
 * a healthy RPC while leaving the bulk of the route's budget (`LOOKUP_BUDGET_MS`) for the lookups.
 */
export const REF_VERIFY_BUDGET_MS_DEFAULT = 2_000;

/**
 * Upper-bound guardrail on the configurable budget — well under the route's budget
 * timeout, leaving operational tuning room above the 2s default. Anything
 * outside `[1, REF_VERIFY_BUDGET_MS_MAX]` silently falls back to the default.
 */
export const REF_VERIFY_BUDGET_MS_MAX = 5_000;

/**
 * Resolve the configured reference-verification budget (ms).
 *
 * Mirrors `resolveSignatureTtlSeconds` (`./ttl.ts`): accepts only an integer in
 * `[1, REF_VERIFY_BUDGET_MS_MAX]`, otherwise returns the default. Critically,
 * this guards `AbortSignal.timeout()` — which throws a synchronous `RangeError`
 * on negative, fractional, or non-finite delays — so a misconfigured env var
 * can never crash every chain mint. `Number()` (not `parseInt`) is used so
 * `'2s'` parses to `NaN` and is rejected rather than silently becoming `2`.
 *
 * Must be called at request time, not module scope, so tests can override the
 * env var per-case.
 */
export function resolveRefVerifyBudgetMs(): number {
  const raw = process.env.MINT_REF_VERIFY_BUDGET_MS;
  if (raw == null || raw === '') return REF_VERIFY_BUDGET_MS_DEFAULT;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= REF_VERIFY_BUDGET_MS_MAX
    ? parsed
    : REF_VERIFY_BUDGET_MS_DEFAULT;
}

/**
 * Race a promise against an abort signal, rejecting with
 * `ReferenceVerifyAbortError` if the signal fires first.
 *
 * The abort listener is removed in a `.finally()` on the race (NOT on the
 * abort promise, which never settles on the success path) so repeated calls on
 * a shared, long-lived signal don't accumulate listeners. `Promise.race`
 * attaches `.then` to every input, so a loser `readContract` that rejects later
 * is still considered handled (no unhandled rejection).
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new ReferenceVerifyAbortError());
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(new ReferenceVerifyAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, abortPromise]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  });
}

/**
 * Verify that every referenced token exists, bounded by a shared abort signal.
 *
 * Issue #303: token IDs are `bigint` — the caller converts AFTER format
 * validation. Conversion previously happened via `BigInt(string)` inside the
 * try below, so a malformed ID's synchronous SyntaxError was caught and
 * misclassified as `'nonexistent'` (a misleading terminal 400). Taking
 * `bigint[]` makes that misclassification structurally impossible.
 *
 * @returns `{ ok: true }` when all references resolve; otherwise
 *   `{ ok: false, kind: 'timeout' }` if the budget/abort fired (→ caller 503),
 *   or `{ ok: false, kind: 'nonexistent' }` if `ownerOf` reverted (→ caller 400).
 *   Timeout takes precedence over a revert that arrives in the same tick.
 */
export async function verifyReferencedTokensExist(
  client: Pick<PublicClient, 'readContract'>,
  refAddresses: string[],
  refTokenIds: readonly bigint[],
  signal: AbortSignal,
): Promise<RefVerifyResult> {
  for (let i = 0; i < refTokenIds.length; i++) {
    if (signal.aborted) return { ok: false, kind: 'timeout', index: i };
    try {
      await raceAbort(
        client.readContract({
          address: refAddresses[i] as `0x${string}`,
          abi: OWNER_OF_ABI,
          functionName: 'ownerOf',
          args: [refTokenIds[i]],
        }),
        signal,
      );
    } catch (e) {
      if (signal.aborted || e instanceof ReferenceVerifyAbortError) {
        return { ok: false, kind: 'timeout', index: i };
      }
      // A transient RPC/transport failure must NOT masquerade as a terminal
      // "token does not exist" 400 — surface it as a retryable service error.
      if (isTransientRpcError(e)) {
        return { ok: false, kind: 'service', index: i };
      }
      // Otherwise ownerOf reverted: the referenced token does not exist.
      return { ok: false, kind: 'nonexistent', index: i };
    }
  }
  return { ok: true };
}
