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
  InsufficientFundsError,
  UserRejectedRequestError,
} from 'viem';

import { MintingError, normalizeContractErrorName, type MintingErrorCode } from '../MintingError';
import errorsEn from '@/i18n/messages/en/Errors.json';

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

describe('MintingError.from — PR1B-2 structured-first classification', () => {
  describe('user rejection precedes everything', () => {
    it('classifies a UserRejectedRequestError instance as WALLET_REJECTED', () => {
      const result = MintingError.from(new UserRejectedRequestError(new Error('nope')));
      expect(result.code).toBe('WALLET_REJECTED');
      expect(result.isUserRejection).toBe(true);
    });

    it('classifies a nested EIP-1193 code 4001 as WALLET_REJECTED even when the message mentions gas', () => {
      // Wallets localize rejection text; the message here deliberately avoids
      // "User rejected" and contains the old INSUFFICIENT_FUNDS trigger word.
      const raw = { code: 4001, message: 'transaktion abgelehnt (gas: 21000)' };
      const wrapped = new Error('Request failed with gas estimation context', { cause: raw });
      expect(MintingError.from(wrapped).code).toBe('WALLET_REJECTED');
    });

    it('classifies MetaMask Mobile nested originalError code 4001 as WALLET_REJECTED', () => {
      const raw = { code: -32603, data: { originalError: { code: 4001 } }, message: 'denied' };
      const wrapped = new Error('mobile relay wrapper', { cause: raw });
      expect(MintingError.from(wrapped).code).toBe('WALLET_REJECTED');
    });
  });

  describe('removed leading string heuristics (gas / mismatch / Invalid)', () => {
    it('no longer classifies arbitrary gas-mentioning errors as INSUFFICIENT_FUNDS', () => {
      const result = MintingError.from(new Error('call args included gas: 213000 and value: 0'));
      expect(result.code).not.toBe('INSUFFICIENT_FUNDS');
    });

    it('no longer classifies arbitrary mismatch-mentioning errors as the H3_MISMATCH security alarm', () => {
      const result = MintingError.from(
        new Error('The current chain of the connector shows a mismatch'),
      );
      expect(result.code).not.toBe('H3_MISMATCH');
      expect(result.isSecurityError).toBe(false);
    });

    it('no longer folds contract Invalid* words into VALIDATION_ERROR from plain messages', () => {
      const result = MintingError.from(new Error('Invalid something ambient'));
      expect(result.code).toBe('UNKNOWN_ERROR');
    });

    it('still detects real node insufficient-funds text (bounded fallback)', () => {
      const result = MintingError.from(new Error('insufficient funds for gas * price + value'));
      expect(result.code).toBe('INSUFFICIENT_FUNDS');
    });

    it('detects the structured viem InsufficientFundsError class', () => {
      const node = new InsufficientFundsError({});
      const wrapped = new Error('tx wrapper', { cause: node });
      expect(MintingError.from(wrapped).code).toBe('INSUFFICIENT_FUNDS');
    });
  });

  describe('decoded revert exact-name table', () => {
    const decodedCases: ReadonlyArray<{
      errorName: string;
      expected: string;
      fn?: string;
    }> = [
      { errorName: 'ExpiredSignature', expected: 'SIGNATURE_INVALID' },
      { errorName: 'InvalidSignature', expected: 'SIGNATURE_INVALID' },
      { errorName: 'ECDSAInvalidSignature', expected: 'SIGNATURE_INVALID' },
      { errorName: 'ECDSAInvalidSignatureLength', expected: 'SIGNATURE_MALFORMED' },
      { errorName: 'ECDSAInvalidSignatureS', expected: 'SIGNATURE_MALFORMED' },
      { errorName: 'ERC721InvalidSender', expected: 'TOKEN_EXISTS' },
      { errorName: 'EnforcedPause', expected: 'CONTRACT_PAUSED' },
      { errorName: 'TooManyTokensInTree', expected: 'TREE_FULL', fn: 'signedMintWithChain' },
      { errorName: 'InvalidColorIndex', expected: 'VALIDATION_ERROR' },
      // PR1B-2 pin: transfer-path ownership errors must NOT read as TOKEN_EXISTS.
      { errorName: 'ERC721IncorrectOwner', expected: 'CONTRACT_ERROR' },
    ];

    it.each(decodedCases)('maps decoded $errorName to $expected', ({ errorName, expected, fn }) => {
      const functionName = fn ?? 'signedMint';
      const revert = makeRevert(functionName, { errorName, args: [] });
      const exec = makeExec(functionName, revert);
      const result = MintingError.from(exec);
      expect(result.code).toBe(expected);
      expect(result.contractErrorName).toBe(errorName);
    });

    it('SIGNATURE_MALFORMED is neither nonce-recoverable nor retryable (no auto signature refetch)', () => {
      const revert = makeRevert('signedMint', {
        errorName: 'ECDSAInvalidSignatureLength',
        args: [],
      });
      const result = MintingError.from(makeExec('signedMint', revert));
      expect(result.isNonceRecoverable).toBe(false);
      expect(result.isRetryable).toBe(false);
      expect(result.userMessage).toMatch(/malformed/i);
    });

    it('TREE_FULL is not retryable and names the tree capacity in its message', () => {
      const revert = makeRevert('signedMintWithChain', {
        errorName: 'TooManyTokensInTree',
        args: [],
      });
      const result = MintingError.from(makeExec('signedMintWithChain', revert));
      expect(result.isRetryable).toBe(false);
      expect(result.isNonceRecoverable).toBe(false);
      expect(result.isRpcRecoverable).toBe(false);
      expect(result.userMessage).toMatch(/different parent/i);
    });

    it('CONTRACT_PAUSED renders a paused message', () => {
      const revert = makeRevert('signedMint', { errorName: 'EnforcedPause', args: [] });
      const result = MintingError.from(makeExec('signedMint', revert));
      expect(result.userMessage).toMatch(/paused/i);
    });

    it('normalizes unknown decoded names to contractErrorName "other" and CONTRACT_ERROR', () => {
      const revert = makeRevert('signedMint', { errorName: 'SomeFutureError', args: [] });
      const result = MintingError.from(makeExec('signedMint', revert));
      expect(result.code).toBe('CONTRACT_ERROR');
      expect(result.contractErrorName).toBe('other');
    });

    it('routes revert("string") (errorName "Error") to CONTRACT_ERROR, not the table', () => {
      const revert = makeRevert('signedMint', { errorName: 'Error', args: ['boom'] });
      const result = MintingError.from(makeExec('signedMint', revert));
      expect(result.code).toBe('CONTRACT_ERROR');
    });
  });

  describe('normalizeContractErrorName (PR1C seam)', () => {
    it('keeps known names verbatim and folds unknown selectors to "other"', () => {
      expect(normalizeContractErrorName('TooManyTokensInTree')).toBe('TooManyTokensInTree');
      expect(normalizeContractErrorName('ERC721IncorrectOwner')).toBe('ERC721IncorrectOwner');
      expect(normalizeContractErrorName('TotallyUnknownError')).toBe('other');
    });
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

describe('Errors.minting (#50 PR9)', () => {
  // The UI shows Errors.minting.<code>; userMessage keeps the English for analytics. Every
  // code needs a key (tsc checks the hook's template key), and the English must not drift.
  it.each(Object.entries(errorsEn.minting))('en %s is userMessage', (code, message) => {
    expect(new MintingError(code as MintingErrorCode, 'internal').userMessage).toBe(message);
  });
});
