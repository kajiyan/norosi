/**
 * Minting error types and classes for structured error handling.
 *
 * Provides typed error codes and helper methods for determining
 * error characteristics (retryable, user rejection, etc.).
 *
 * @example
 * try {
 *   await mint(data)
 * } catch (error) {
 *   if (error instanceof MintingError) {
 *     if (error.isUserRejection) {
 *       // User cancelled - don't show error toast
 *     } else if (error.isRetryable) {
 *       // Show retry button
 *     }
 *   }
 * }
 */

import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  HttpRequestError,
  InsufficientFundsError,
  TimeoutError,
  UserRejectedRequestError,
} from 'viem';
import type { ClientFailureIncident } from '@/lib/api/retryIssue';

/**
 * Error codes for minting operations.
 *
 * Each code represents a specific failure mode with
 * distinct handling characteristics.
 */
export type MintingErrorCode =
  | 'API_ERROR' // Server returned an error response
  | 'NETWORK_ERROR' // Network request failed
  | 'VALIDATION_ERROR' // Request data failed validation
  | 'WALLET_REJECTED' // User rejected the transaction
  | 'INSUFFICIENT_FUNDS' // Wallet lacks funds for gas
  | 'H3_MISMATCH' // Client/server H3 values don't match
  | 'SIGNATURE_INVALID' // EIP-712 signature verification failed (stale nonce / expired deadline — a FRESH signature can succeed)
  | 'SIGNATURE_MALFORMED' // PR1B-2: signature bytes are structurally invalid (ECDSA length/S) — deterministic, a fresh signature is NOT auto-fetched
  | 'TOKEN_EXISTS' // NFT already exists at location
  | 'TREE_FULL' // PR1B-2: TooManyTokensInTree — the reference tree hit its hard capacity (permanent for this parent)
  | 'CONTRACT_PAUSED' // PR1B-2: EnforcedPause — minting is administratively paused
  | 'CONTRACT_ERROR' // Contract execution failed
  | 'CONTRACT_MISMATCH' // ABI/signature targets a contract whose selector or domain doesn't match (env misconfig)
  | 'RPC_ERROR' // JSON-RPC error (transient, retryable)
  | 'TIMEOUT' // Operation timed out
  | 'CANCELLED' // Submit context invalidated mid-flight (silent cancellation, no error UI)
  | 'AUTH_REQUIRED' // Server rejected the auth session (401); user must re-authenticate
  | 'AUTH_UNAVAILABLE' // Auth status couldn't be verified (429/5xx/offline); hold & retry — NOT re-auth
  | 'WALLET_RESPONSE_LOST' // Wallet never returned the tx response AND the signed authorization is provably spent/expired on-chain (#349)
  | 'UNKNOWN_ERROR'; // Unclassified error

/**
 * Error codes that indicate the user intentionally cancelled.
 */
const USER_REJECTION_CODES: MintingErrorCode[] = ['WALLET_REJECTED'];

/**
 * Error codes that are potentially recoverable with retry.
 */
const RETRYABLE_CODES: MintingErrorCode[] = [
  'NETWORK_ERROR',
  'API_ERROR',
  'TIMEOUT',
  'RPC_ERROR',
  // Auth service was momentarily unreachable — a plain "wait and try again", so it shows
  // the retryable (amber) toast, NOT the "reconnect wallet" re-auth affordance.
  'AUTH_UNAVAILABLE',
];

/**
 * Structured error class for minting operations.
 *
 * Extends Error with:
 * - Typed error codes for programmatic handling
 * - Helper properties for common checks
 * - Optional details for debugging
 */
export class MintingError extends Error {
  readonly code: MintingErrorCode;
  readonly details?: unknown;
  /**
   * PR1B-2: the decoded contract revert name, normalized against
   * KNOWN_CONTRACT_ERROR_NAMES at generation time ('other' for unknown
   * selectors). This is the closed diagnostics value PR1C will wire into
   * analytics as `error_detail`; it is NOT emitted anywhere yet.
   */
  readonly contractErrorName?: string;
  /**
   * PR1B-2b: incident/support ID for HTTP-backed failures (same closed shape
   * as the 429/503 retry contract from #343). Server-sourced when the response
   * carried a requestId, client-minted otherwise — never derived from raw
   * server message text. Shown to the user as a copyable support ID.
   */
  readonly incident?: ClientFailureIncident;

  /**
   * Creates a new MintingError.
   *
   * @param code - Error type code
   * @param message - Human-readable error message
   * @param details - Optional additional context for debugging
   * @param contractErrorName - Normalized decoded revert name (classifier only)
   * @param incident - Incident/support ID for HTTP-backed failures
   */
  constructor(
    code: MintingErrorCode,
    message: string,
    details?: unknown,
    contractErrorName?: string,
    incident?: ClientFailureIncident,
  ) {
    super(message);
    this.name = 'MintingError';
    this.code = code;
    this.details = details;
    this.contractErrorName = contractErrorName;
    this.incident = incident;

    // Maintains proper stack trace for where error was thrown
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, MintingError);
    }
  }

  /**
   * Whether the error was caused by user rejection.
   * Use this to suppress error messages for intentional cancellations.
   */
  get isUserRejection(): boolean {
    return USER_REJECTION_CODES.includes(this.code);
  }

  /**
   * Whether the error might succeed on retry.
   * Use this to show retry UI for transient failures.
   */
  get isRetryable(): boolean {
    return RETRYABLE_CODES.includes(this.code);
  }

  /**
   * Whether the error indicates a security issue.
   * Use this for prominent security warnings.
   */
  get isSecurityError(): boolean {
    return this.code === 'H3_MISMATCH';
  }

  /**
   * Whether the error might be due to a stale nonce that could succeed with a fresh signature.
   * Use this to trigger automatic retry with a new API signature request.
   */
  get isNonceRecoverable(): boolean {
    return this.code === 'SIGNATURE_INVALID';
  }

  /**
   * Whether the error is a transient RPC error that might succeed on immediate retry.
   * Use this to trigger automatic retry with a short delay (no new signature needed).
   */
  get isRpcRecoverable(): boolean {
    return this.code === 'RPC_ERROR';
  }

  /**
   * Whether the error indicates the auth session could not be verified (server 401),
   * so the user must re-authenticate. Deliberately NOT retryable (re-auth is an
   * explicit user action, not an automatic retry) and NOT a user rejection.
   * Use this to show a "reconnect wallet" affordance instead of a generic failure,
   * and to suppress mint failure analytics for a re-auth prompt.
   */
  get isAuthError(): boolean {
    return this.code === 'AUTH_REQUIRED';
  }

  /**
   * Create a user-friendly error message for display.
   * Hides technical details while remaining informative.
   */
  get userMessage(): string {
    switch (this.code) {
      case 'WALLET_REJECTED':
        return 'Transaction cancelled.';
      case 'INSUFFICIENT_FUNDS':
        return 'Insufficient funds for gas. Please add POL to your wallet.';
      case 'H3_MISMATCH':
        return 'Security error: Location verification failed.';
      case 'SIGNATURE_INVALID':
        return 'Signature error. Please try again.';
      case 'SIGNATURE_MALFORMED':
        // PR1B-2: deterministic malformed-signature revert. Deliberately NOT
        // nonce-recoverable — auto-fetching fresh signatures would burn the
        // /api/signature quota on a failure a retry cannot fix.
        return 'The mint authorization data was malformed. Please reload the page and try again.';
      case 'TREE_FULL':
        return 'This tree has reached its maximum number of references. Mint from a different parent token.';
      case 'CONTRACT_PAUSED':
        return 'Minting is temporarily paused. Please try again later.';
      case 'TOKEN_EXISTS':
        return 'An NFT already exists at this location.';
      case 'NETWORK_ERROR':
        return 'Network error. Please check your connection.';
      case 'TIMEOUT':
        return 'Request timed out. Please try again.';
      case 'VALIDATION_ERROR':
        return 'Invalid input. Please check your data.';
      case 'AUTH_REQUIRED':
        return 'We could not verify your session. Please reconnect your wallet and try again.';
      case 'AUTH_UNAVAILABLE':
        return 'Sign-in is temporarily unavailable. Please wait a moment and try again.';
      case 'CONTRACT_ERROR':
        return 'Transaction failed. Please try again.';
      case 'CONTRACT_MISMATCH':
        return 'Contract version mismatch. Please reload the page; if the problem persists, contact the developer.';
      case 'RPC_ERROR':
        return 'Network communication error. Please try again.';
      case 'API_ERROR':
        return 'Server error. Please try again later.';
      case 'WALLET_RESPONSE_LOST':
        // #349: deliberately NOT retryable/nonce-recoverable — retry is an explicit
        // user action, taken only after chain state proved the mint cannot land.
        return 'Your wallet did not report the transaction result, and this mint authorization can no longer be used. Open your wallet to dismiss any pending request, then try minting again.';
      default:
        return 'An error occurred. Please try again.';
    }
  }

  /**
   * Creates a MintingError from an unknown error.
   *
   * PR1B-2 classification order — structured evidence FIRST, bounded string
   * fallback LAST:
   *   1. user rejection (class / EIP-1193 code 4001, anywhere in the chain)
   *   2. decoded contract revert → exact-name table (viem populates
   *      ContractFunctionRevertedError.data.errorName from the call ABI, so
   *      no extra decodeErrorResult pass is needed)
   *   3. undecodable revert scoped to the mint functions → CONTRACT_MISMATCH
   *   4. structured node/transport classes (InsufficientFundsError, …)
   *   5. bounded string fallback — the old leading `includes('gas')` /
   *      `includes('mismatch')` / `includes('Invalid')` heuristics are GONE:
   *      viem's pretty-printed call args contain `gas:` on essentially every
   *      revert, which mislabelled real contract errors as INSUFFICIENT_FUNDS.
   *
   * @param error - Unknown error to classify
   * @returns Classified MintingError instance
   */
  static from(error: unknown): MintingError {
    if (error instanceof MintingError) {
      return error;
    }

    // Collect all error messages from the error chain (viem nests errors in cause).
    // Kept as MintingError.message for debugging; never used before structured checks.
    const messages: string[] = [];
    let current: unknown = error;
    const seen = new Set<unknown>();
    while (current && !seen.has(current)) {
      seen.add(current);
      if (current instanceof Error) {
        messages.push(current.message);
      } else if (typeof current === 'string') {
        messages.push(current);
      }
      current = (current as { cause?: unknown })?.cause;
    }
    const message = messages.join(' | ');

    // 1. USER REJECTION — always first. A 4001 raised while viem's message
    // happens to mention gas/reverts must never surface as a failure toast.
    // The manual chain walk sees viem classes, wagmi errors and raw EIP-1193
    // provider objects alike (and survives a duplicated viem copy, where
    // `instanceof` silently fails — hence the name fallback).
    const rejection = findInErrorChain(
      error,
      (e) =>
        e instanceof UserRejectedRequestError ||
        (e as { name?: string })?.name === 'UserRejectedRequestError' ||
        (e as { code?: number })?.code === 4001 ||
        (e as { data?: { originalError?: { code?: number } } })?.data?.originalError?.code === 4001,
    );
    if (rejection) {
      return new MintingError('WALLET_REJECTED', message, error);
    }

    // 2. DECODED CONTRACT REVERT → exact-name table.
    // Sources, in priority order: viem's ContractFunctionRevertedError.data
    // (decoded against the call ABI) and the legacy `decodedError` seam that
    // useNorosi.attachDecodedContractError pre-attaches.
    const revert = findInErrorChain(
      error,
      (e) =>
        e instanceof ContractFunctionRevertedError ||
        (e as { name?: string })?.name === 'ContractFunctionRevertedError',
    ) as ContractFunctionRevertedError | null;
    const preAttached = (error as { decodedError?: { errorName?: string } })?.decodedError;
    const revertedErrorName = revert?.data?.errorName ?? preAttached?.errorName;

    if (revertedErrorName && revertedErrorName !== 'Error' && revertedErrorName !== 'Panic') {
      const code = CONTRACT_ERROR_CODE_TABLE[revertedErrorName] ?? 'CONTRACT_ERROR';
      return new MintingError(code, message, error, normalizeContractErrorName(revertedErrorName));
    }

    // 3. UNDECODABLE REVERT ON A MINT CALL → CONTRACT_MISMATCH (Issue #57
    // follow-up, semantics preserved): an empty/zero-data/unknown-selector
    // revert on signedMint / signedMintWithChain strongly indicates the ABI
    // and the deployed contract disagree (e.g. stale .env.local address).
    // Scoped to the mint functions so unrelated empty reverts stay generic.
    const execError = findInErrorChain(
      error,
      (e) =>
        e instanceof ContractFunctionExecutionError ||
        (e as { name?: string })?.name === 'ContractFunctionExecutionError',
    ) as ContractFunctionExecutionError | null;
    const targetFn = execError?.functionName;
    const isMintCall = targetFn === 'signedMint' || targetFn === 'signedMintWithChain';
    const zeroData = findInErrorChain(
      error,
      (e) =>
        e instanceof ContractFunctionZeroDataError ||
        (e as { name?: string })?.name === 'ContractFunctionZeroDataError',
    );
    if (isMintCall && (zeroData || (revert && !revertedErrorName))) {
      return new MintingError('CONTRACT_MISMATCH', message, error);
    }

    // Decoded revert("string") / Panic, or a revert outside the mint scope:
    // a real contract failure without a custom-error name.
    if (revertedErrorName || revert || zeroData) {
      return new MintingError(
        'CONTRACT_ERROR',
        message,
        error,
        revertedErrorName ? normalizeContractErrorName(revertedErrorName) : undefined,
      );
    }

    // 4. STRUCTURED NODE / TRANSPORT ERRORS. viem maps node messages to these
    // classes via getNodeError; when the wallet nests the real reason deeper
    // (MetaMask's -32603 with data.message), the bounded fallback below has a
    // narrow regex for the same conditions.
    if (findInErrorChain(error, (e) => e instanceof InsufficientFundsError)) {
      return new MintingError('INSUFFICIENT_FUNDS', message, error);
    }
    if (findInErrorChain(error, (e) => e instanceof TimeoutError)) {
      return new MintingError('TIMEOUT', message, error);
    }
    if (findInErrorChain(error, (e) => e instanceof HttpRequestError)) {
      return new MintingError('NETWORK_ERROR', message, error);
    }

    // 5. BOUNDED STRING FALLBACK — legacy patterns that have no structural
    // equivalent (plain Errors, wallet-localized shapes, nested -32603).
    if (message.includes('User rejected') || message.includes('User denied')) {
      return new MintingError('WALLET_REJECTED', message, error);
    }

    if (/insufficient funds|exceeds transaction sender account balance/i.test(message)) {
      return new MintingError('INSUFFICIENT_FUNDS', message, error);
    }

    // Transient RPC errors (retryable): network-level issues without revert data.
    if (
      message.includes('Internal JSON-RPC') ||
      message.includes('request failed') ||
      message.includes('could not coalesce')
    ) {
      const hasErrorData =
        (error as { data?: unknown })?.data !== undefined ||
        (error as { cause?: { data?: unknown } })?.cause?.data !== undefined;
      if (!hasErrorData) {
        return new MintingError('RPC_ERROR', message, error);
      }
    }

    if (message.includes('execution reverted')) {
      return new MintingError('CONTRACT_ERROR', message, error);
    }

    // Wallet disconnection (incl. wagmi connector errors, which are not viem
    // BaseErrors — ConnectorNotConnectedError sets its message, not a class we
    // can walk for).
    if (message.includes('disconnected') || message.includes('Connector not connected')) {
      return new MintingError('WALLET_REJECTED', message, error);
    }

    if (
      message.includes('ContractFunctionExecutionError') ||
      message.includes('TransactionExecutionError')
    ) {
      return new MintingError('CONTRACT_ERROR', message, error);
    }

    if (message.includes('UserRejectedRequestError')) {
      return new MintingError('WALLET_REJECTED', message, error);
    }

    if (message.includes('ERC721InvalidSender') || message.includes('already exists')) {
      return new MintingError('TOKEN_EXISTS', message, error);
    }

    if (message.includes('fetch') || message.includes('network')) {
      return new MintingError('NETWORK_ERROR', message, error);
    }

    if (message.includes('timeout') || message.includes('Timeout')) {
      return new MintingError('TIMEOUT', message, error);
    }

    // Log unclassified errors with CLOSED fields only (PR1B-2 log hygiene:
    // raw messages can embed call args / addresses / URLs — never log them).
    const classifiedError = new MintingError('UNKNOWN_ERROR', message, error);
    console.error('🔴 Unclassified MintingError:', {
      code: classifiedError.code,
      errorType: error?.constructor?.name,
      errorName: (error as { name?: string })?.name,
      hasDecodedError: !!(error as { decodedError?: unknown })?.decodedError,
    });

    return classifiedError;
  }
}

/**
 * Walk an error's `cause` chain (including the error itself) for the first
 * node matching the predicate. Manual walk instead of viem's BaseError.walk:
 * it also traverses wagmi errors and raw EIP-1193 provider objects, and is
 * immune to duplicate-viem-copy `instanceof` failures. Returns null when
 * nothing matches.
 */
function findInErrorChain(error: unknown, predicate: (e: unknown) => boolean): unknown {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    if (predicate(current)) return current;
    seen.add(current);
    current =
      typeof current === 'object' && current !== null
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return null;
}

/**
 * Exact decoded-revert-name → MintingErrorCode table (PR1B-2).
 *
 * Only names viem decoded against the call ABI reach this table, so entries
 * are exact matches — never substrings (the old `includes('ECDSAInvalidSignature')`
 * silently swallowed the Length/S variants into the nonce-retry loop).
 */
const CONTRACT_ERROR_CODE_TABLE: Record<string, MintingErrorCode> = {
  // A FRESH signature (new nonce/deadline) can succeed → nonce-recoverable.
  ExpiredSignature: 'SIGNATURE_INVALID',
  InvalidSignature: 'SIGNATURE_INVALID',
  ECDSAInvalidSignature: 'SIGNATURE_INVALID',
  // Structurally invalid signature bytes — deterministic; retrying with a
  // fresh signature is NOT triggered (plan PR1B-2: malformed = non-retryable).
  ECDSAInvalidSignatureLength: 'SIGNATURE_MALFORMED',
  ECDSAInvalidSignatureS: 'SIGNATURE_MALFORMED',
  // OZ v5's actual duplicate-mint revert (_safeMint over an existing tokenId).
  // Deliberately the ONLY ERC-721 error mapped here: ERC721IncorrectOwner and
  // friends are transfer/approval-path errors and must stay CONTRACT_ERROR
  // (plan PR1B-2: ERC721IncorrectOwner ≠ TOKEN_EXISTS).
  ERC721InvalidSender: 'TOKEN_EXISTS',
  EnforcedPause: 'CONTRACT_PAUSED',
  TooManyTokensInTree: 'TREE_FULL',
  // Server-signed argument validation — terminal for this payload.
  TextTooLong: 'VALIDATION_ERROR',
  InvalidLatitude: 'VALIDATION_ERROR',
  InvalidLongitude: 'VALIDATION_ERROR',
  InvalidColorIndex: 'VALIDATION_ERROR',
  InvalidAddress: 'VALIDATION_ERROR',
  MismatchedLengths: 'VALIDATION_ERROR',
  FirstReferenceMustBeSelf: 'VALIDATION_ERROR',
  MintRefMustBeSingle: 'VALIDATION_ERROR',
  SelfContractReferenceImmutable: 'VALIDATION_ERROR',
  ExternalTokenNotFound: 'VALIDATION_ERROR',
  TooManyReferences: 'VALIDATION_ERROR',
  NotAContract: 'VALIDATION_ERROR',
  NoERC165Support: 'VALIDATION_ERROR',
};

/**
 * Closed set of decoded revert names recognized for diagnostics (PR1B-2).
 * Table keys plus the non-mint-path names that can still be decoded from the
 * ABI; anything else normalizes to 'other'. PR1C consumes this normalized
 * value as `error_detail` — normalization happens at generation time (staging
 * included) so telemetry never carries free-form selector names.
 */
export const KNOWN_CONTRACT_ERROR_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(CONTRACT_ERROR_CODE_TABLE),
  'Error',
  'Panic',
  'ERC721IncorrectOwner',
  'ERC721NonexistentToken',
  'ERC721InvalidOwner',
  'ERC721InvalidReceiver',
  'ERC721InvalidApprover',
  'ERC721InvalidOperator',
  'ERC721InsufficientApproval',
  'ExpectedPause',
  'ReentrancyGuardReentrantCall',
  'OwnableUnauthorizedAccount',
  'OwnableInvalidOwner',
  'NotOwnerNorApproved',
  'ExternalNotificationUnsupported',
]);

/** Normalize a decoded revert name to the closed diagnostics vocabulary. */
export function normalizeContractErrorName(name: string): string {
  return KNOWN_CONTRACT_ERROR_NAMES.has(name) ? name : 'other';
}
