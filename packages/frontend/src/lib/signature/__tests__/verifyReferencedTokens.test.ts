/**
 * @jest-environment node
 *
 * Unit tests for the chain-mint reference verifier (Issue #210). This is the
 * primary, deterministic coverage of the timeout-vs-nonexistent discrimination
 * and the abort-listener cleanup — the route integration test exercises the
 * same helper through a real (tiny) AbortSignal.timeout.
 */

// verifyReferencedTokens.ts starts with `import 'server-only'`, which throws
// outside an RSC bundle.
jest.mock('server-only', () => ({}));

import {
  HttpRequestError,
  TimeoutError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
} from 'viem';
import type { PublicClient } from 'viem';
import {
  verifyReferencedTokensExist,
  resolveRefVerifyBudgetMs,
  REF_VERIFY_BUDGET_MS_DEFAULT,
  REF_VERIFY_BUDGET_MS_MAX,
} from '@/lib/signature/verifyReferencedTokens';

const REF_ADDR = '0x' + 'e'.repeat(40);

function makeClient(readContract: jest.Mock): Pick<PublicClient, 'readContract'> {
  return { readContract } as unknown as Pick<PublicClient, 'readContract'>;
}

describe('verifyReferencedTokensExist', () => {
  it('returns timeout when the signal is already aborted before the first call', async () => {
    const readContract = jest.fn(() => new Promise(() => {})); // never resolves
    const controller = new AbortController();
    controller.abort();

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR],
      [BigInt(1)],
      controller.signal,
    );

    expect(result).toEqual({ ok: false, kind: 'timeout', index: 0 });
    expect(readContract).not.toHaveBeenCalled();
  });

  it('returns timeout when the signal aborts mid-flight (listener path)', async () => {
    const readContract = jest.fn(() => new Promise(() => {})); // never resolves
    const controller = new AbortController();

    const pending = verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR],
      [BigInt(1)],
      controller.signal,
    );
    controller.abort(); // fires the abort listener registered by raceAbort

    expect(await pending).toEqual({ ok: false, kind: 'timeout', index: 0 });
    expect(readContract).toHaveBeenCalledTimes(1);
  });

  it('returns nonexistent when ownerOf reverts and the signal is not aborted', async () => {
    const readContract = jest.fn().mockRejectedValue(new Error('ERC721: invalid token ID'));
    const controller = new AbortController();

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR, REF_ADDR],
      [BigInt(1), BigInt(2)],
      controller.signal,
    );

    // Fails on the first ref; the second is never attempted.
    expect(result).toEqual({ ok: false, kind: 'nonexistent', index: 0 });
    expect(readContract).toHaveBeenCalledTimes(1);
  });

  it('classifies a real ContractFunctionRevertedError as nonexistent (not service)', async () => {
    const readContract = jest.fn().mockRejectedValue(
      new ContractFunctionExecutionError(
        new ContractFunctionRevertedError({
          abi: [],
          functionName: 'ownerOf',
          message: 'reverted',
        }),
        {
          abi: [],
          functionName: 'ownerOf',
          args: [],
          contractAddress: REF_ADDR as `0x${string}`,
        },
      ),
    );

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR],
      [BigInt(1)],
      new AbortController().signal,
    );

    expect(result).toEqual({ ok: false, kind: 'nonexistent', index: 0 });
  });

  it('classifies a transient RPC error (HTTP 500) as service, not nonexistent', async () => {
    const readContract = jest
      .fn()
      .mockRejectedValue(new HttpRequestError({ status: 500, url: 'http://rpc.test' }));

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR],
      [BigInt(1)],
      new AbortController().signal,
    );

    expect(result).toEqual({ ok: false, kind: 'service', index: 0 });
  });

  it('classifies a transient error wrapped in ContractFunctionExecutionError as service', async () => {
    // Mirrors production: readContract wraps the underlying HttpRequestError.
    const wrapped = new ContractFunctionExecutionError(
      new HttpRequestError({ status: 429, url: 'http://rpc.test' }),
      { abi: [], functionName: 'ownerOf', args: [], contractAddress: REF_ADDR as `0x${string}` },
    );
    const readContract = jest.fn().mockRejectedValue(wrapped);

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR],
      [BigInt(1)],
      new AbortController().signal,
    );

    expect(result).toEqual({ ok: false, kind: 'service', index: 0 });
  });

  it('classifies a viem TimeoutError as service', async () => {
    const readContract = jest
      .fn()
      .mockRejectedValue(new TimeoutError({ body: {}, url: 'http://rpc.test' }));

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR],
      [BigInt(1)],
      new AbortController().signal,
    );

    expect(result).toEqual({ ok: false, kind: 'service', index: 0 });
  });

  it('returns ok when every reference resolves', async () => {
    const readContract = jest.fn().mockResolvedValue('0x' + 'c'.repeat(40));
    const controller = new AbortController();

    const result = await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR, REF_ADDR],
      [BigInt(1), BigInt(2)],
      controller.signal,
    );

    expect(result).toEqual({ ok: true });
    expect(readContract).toHaveBeenCalledTimes(2);
  });

  it('does not leak abort listeners on the success path', async () => {
    const readContract = jest.fn().mockResolvedValue('0x' + 'c'.repeat(40));
    const controller = new AbortController();
    const addSpy = jest.spyOn(controller.signal, 'addEventListener');
    const removeSpy = jest.spyOn(controller.signal, 'removeEventListener');

    await verifyReferencedTokensExist(
      makeClient(readContract),
      [REF_ADDR, REF_ADDR],
      [BigInt(1), BigInt(2)],
      controller.signal,
    );

    const added = addSpy.mock.calls.filter(([type]) => type === 'abort').length;
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'abort').length;
    expect(added).toBe(2);
    expect(removed).toBe(added); // every registered listener is cleaned up
  });
});

describe('resolveRefVerifyBudgetMs', () => {
  const ORIGINAL = process.env.MINT_REF_VERIFY_BUDGET_MS;

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.MINT_REF_VERIFY_BUDGET_MS;
    else process.env.MINT_REF_VERIFY_BUDGET_MS = ORIGINAL;
  });

  function withEnv(value: string | undefined): number {
    if (value === undefined) delete process.env.MINT_REF_VERIFY_BUDGET_MS;
    else process.env.MINT_REF_VERIFY_BUDGET_MS = value;
    return resolveRefVerifyBudgetMs();
  }

  it('falls back to the default when unset or empty', () => {
    expect(withEnv(undefined)).toBe(REF_VERIFY_BUDGET_MS_DEFAULT);
    expect(withEnv('')).toBe(REF_VERIFY_BUDGET_MS_DEFAULT);
  });

  it('accepts a positive integer within range', () => {
    expect(withEnv('3000')).toBe(3000);
    expect(withEnv(String(REF_VERIFY_BUDGET_MS_MAX))).toBe(REF_VERIFY_BUDGET_MS_MAX);
  });

  it('rejects out-of-range / non-integer / non-finite values (→ default)', () => {
    for (const bad of ['-1', '0', '1.5', 'Infinity', '2s', String(REF_VERIFY_BUDGET_MS_MAX + 1)]) {
      expect(withEnv(bad)).toBe(REF_VERIFY_BUDGET_MS_DEFAULT);
    }
  });
});
