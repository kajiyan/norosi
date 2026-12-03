/**
 * Tests for MintingError classification.
 *
 * Focused on the Issue #57 follow-up: structural detection of ABI/contract
 * version mismatches (CONTRACT_MISMATCH) plus regression coverage for the
 * pre-existing SIGNATURE_INVALID and WALLET_REJECTED branches.
 */

import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
} from 'viem';

import { MintingError } from '../MintingError';

type RevertData = { errorName: string; args: readonly unknown[] };

function makeRevert(functionName: string, decoded?: RevertData): ContractFunctionRevertedError {
  const err = new ContractFunctionRevertedError({ abi: [], functionName });
  if (decoded) {
    (err as unknown as { data: RevertData }).data = decoded;
  }
  return err;
}

function makeExec(
  functionName: string,
  cause: ContractFunctionRevertedError | ContractFunctionZeroDataError,
): ContractFunctionExecutionError {
  return new ContractFunctionExecutionError(cause, { abi: [], functionName });
}

describe('MintingError.from — CONTRACT_MISMATCH detection', () => {
  it('classifies signedMint + ContractFunctionZeroDataError as CONTRACT_MISMATCH', () => {
    const zero = new ContractFunctionZeroDataError({ functionName: 'signedMint' });
    const exec = makeExec('signedMint', zero);

    const result = MintingError.from(exec);

    expect(result.code).toBe('CONTRACT_MISMATCH');
    expect(result.userMessage).toMatch(/Contract version mismatch/);
  });

  it('classifies signedMintWithChain + empty ContractFunctionRevertedError as CONTRACT_MISMATCH', () => {
    const revert = makeRevert('signedMintWithChain');
    const exec = makeExec('signedMintWithChain', revert);

    const result = MintingError.from(exec);

    expect(result.code).toBe('CONTRACT_MISMATCH');
  });

  it('does NOT classify empty reverts on unrelated functions as CONTRACT_MISMATCH', () => {
    const revert = makeRevert('someOtherFunction');
    const exec = makeExec('someOtherFunction', revert);

    const result = MintingError.from(exec);

    expect(result.code).not.toBe('CONTRACT_MISMATCH');
  });

  it('does NOT classify decoded reverts on signedMint as CONTRACT_MISMATCH (routes to SIGNATURE_INVALID for ExpiredSignature)', () => {
    const revert = makeRevert('signedMint', { errorName: 'ExpiredSignature', args: [BigInt(0)] });
    const exec = makeExec('signedMint', revert);

    const result = MintingError.from(exec);

    expect(result.code).toBe('SIGNATURE_INVALID');
  });
});

describe('MintingError.from — existing classifications (regression)', () => {
  it('keeps WALLET_REJECTED for "User rejected" message', () => {
    const result = MintingError.from(new Error('User rejected the request'));
    expect(result.code).toBe('WALLET_REJECTED');
    expect(result.isUserRejection).toBe(true);
  });

  it('keeps SIGNATURE_INVALID when decodedError is pre-attached with ExpiredSignature', () => {
    const err = new Error('something opaque') as Error & {
      decodedError?: { errorName: string };
    };
    err.decodedError = { errorName: 'ExpiredSignature' };

    const result = MintingError.from(err);

    expect(result.code).toBe('SIGNATURE_INVALID');
    expect(result.isNonceRecoverable).toBe(true);
  });

  it('falls back to UNKNOWN_ERROR for opaque, unmatched errors', () => {
    const result = MintingError.from(new Error('totally opaque thing'));
    expect(result.code).toBe('UNKNOWN_ERROR');
    expect(result.userMessage).toBe('An error occurred. Please try again.');
  });
});

describe('MintingError — AUTH_REQUIRED (PR1B-AUTH)', () => {
  it('renders a re-auth message, not the opaque "Invalid input"', () => {
    const e = new MintingError('AUTH_REQUIRED', 'internal');
    expect(e.userMessage).not.toBe('Invalid input. Please check your data.');
    expect(e.userMessage).toMatch(/reconnect your wallet/i);
  });

  it('is an auth error, and is neither retryable nor a user rejection', () => {
    const e = new MintingError('AUTH_REQUIRED', 'internal');
    expect(e.isAuthError).toBe(true);
    expect(e.isRetryable).toBe(false);
    expect(e.isUserRejection).toBe(false);
  });
});

describe('MintingError — AUTH_UNAVAILABLE (PR1B-AUTH B2)', () => {
  it('renders a "temporarily unavailable, try again" message', () => {
    const e = new MintingError('AUTH_UNAVAILABLE', 'internal');
    expect(e.userMessage).toMatch(/temporarily unavailable/i);
    expect(e.userMessage).toMatch(/try again/i);
  });

  it('is RETRYABLE (amber toast) but NOT an auth error (no reconnect flow) and not a rejection', () => {
    const e = new MintingError('AUTH_UNAVAILABLE', 'internal');
    expect(e.isRetryable).toBe(true);
    expect(e.isAuthError).toBe(false); // must not trigger clearAuthMeta / "reconnect wallet"
    expect(e.isUserRejection).toBe(false);
  });
});
