'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useWaitForTransactionReceipt, usePublicClient } from 'wagmi';
import {
  ContractFunctionRevertedError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type ReplacementReturnType,
} from 'viem';
import { useNorosi } from './useNorosi';
import { dismissMetaMaskHandoff } from '@/lib/wallet/metaMaskHandoff';
import { getFreshAuthStatusForUserAction } from '@/lib/auth/authStatusClient';
import {
  getAuthSessionGeneration,
  invalidateAuthSessionIfCurrent,
} from '@/lib/auth/authSessionFence';
import {
  createClientIncidentId,
  parseClientFailure,
  type ClientFailureIncident,
  type RetryableHttpClientFailure,
} from '@/lib/api/retryIssue';
import { useToast } from '@/components/ui/Toast';
// Note: H3 verification removed - serverH3Values from API are used directly
// because API normalizes coordinates before computing H3, and contract
// signature verification provides the final security check
import { NOROSI_ABI, NOROSI_ADDRESS } from '@/contracts';
import { parseSignatureResponse, formatZodError } from '@/lib/validation/apiSchemas';
import { MintingError, type MintingErrorCode } from '@/lib/errors/MintingError';
import {
  createWalletResponseWatchdog,
  type WalletRecoveryClient,
  type WalletResponseWatchdog,
} from '@/lib/mint/walletResponseRecovery';
import { logger } from '@/lib/logger';
import { tracker } from '@/lib/analytics';
import { getChainId } from '@/lib/chain/chainUtils';

// Maximum retry attempts for recoverable errors (nonce mismatch, etc.)
const MAX_RETRIES = 2;

// Maximum retry attempts for RPC errors (same signature, just retry transaction)
const MAX_RPC_RETRIES = 2;

// Delay before RPC retry (ms) - allows network state to settle
// Increased from 2s to 5s to give RPCs more time to synchronize
const RPC_RETRY_DELAY_MS = 5000;

// Show warning toast if transaction takes longer than this
const TX_TIMEOUT_WARNING_MS = 60000;

const MINT_HTTP_RETRY_MAX_SECONDS = 60;
const MINT_HTTP_RETRY_FALLBACK_SECONDS = 60;
const SIGNATURE_RETRY_MESSAGE =
  'Mint authorization is temporarily unavailable. Retry manually after the waiting period.';

interface UseMintingLogicProps {
  type: 'basic' | 'chain';
}

interface MintingFormData {
  refTokenId?: string;
  latitude: number;
  longitude: number;
  text: string;
}

interface MintResult {
  success: boolean;
  hash?: `0x${string}`;
  /**
   * #349: true when the success was reconstructed from chain state after the
   * wallet's response was lost. The hash arrived long after the click, so
   * callers must NOT record this as click-to-broadcast submit latency.
   */
  recovered?: boolean;
  /**
   * PR1B-2b: incident/support ID for HTTP-backed failures. Modals surface it
   * as a copyable ID so field reports can be matched to server logs.
   */
  incident?: ClientFailureIncident;
  error?: string;
  /** Structured failure code so callers can branch (e.g. show a re-auth affordance for AUTH_REQUIRED). */
  errorCode?: MintingErrorCode;
  /** Exact 429/503 manual-retry contract; absent for every other failure. */
  retryIssue?: RetryableHttpClientFailure;
  cancelled?: boolean;
  computedColorIndex?: { id: number; source: string };
  computedElevation?: { value: number; source: string };
}

export type TransactionFailureKind =
  | 'reverted'
  | 'cancelled'
  | 'replaced'
  | 'expired'
  | 'superseded';

/**
 * English sentence per failure kind for the analytics error_message. The UI shows
 * Errors.transaction.<kind>, whose English must stay the same (tested).
 */
export const TRANSACTION_FAILURE_ANALYTICS_MESSAGES: Record<TransactionFailureKind, string> = {
  reverted: 'The transaction was mined but reverted. The NFT was not minted.',
  cancelled: 'The transaction was cancelled in your wallet. The NFT was not minted.',
  expired:
    'The transaction could not be confirmed before its mint authorization expired. It can no longer mint this NFT.',
  superseded:
    'The wallet nonce or location changed while the receipt was unavailable. Refresh before trying again.',
  replaced: 'The mint transaction was replaced by another transaction. The NFT was not minted.',
};

export interface TransactionFailure {
  /** Hash originally returned by the wallet. */
  originalHash: `0x${string}`;
  /** Hash that reached a terminal receipt (replacement hash when applicable). */
  transactionHash: `0x${string}`;
  kind: TransactionFailureKind;
  message: string;
}

export interface TransactionConfirmation {
  /** Hash originally returned by the wallet. */
  originalHash: `0x${string}`;
  /** Definitively successful receipt hash (replacement hash when repriced). */
  transactionHash: `0x${string}`;
}

export interface TransactionStatusUnknown {
  hash: `0x${string}`;
  reason: 'not_found' | 'rpc_error';
  message: string;
}

interface SubmittedMintFacts {
  originalHash: `0x${string}`;
  recipient: `0x${string}`;
  expectedNonce: bigint;
  deadline: bigint;
  tokenId: bigint;
}

// `/api/signature` is shared by New and Chain mint hooks. Keep its one-minute gate at module
// scope so switching between the two ordinary entry points cannot bypass an observed
// Retry-After. This is intentionally same-page only: no storage, cross-tab sync, or state machine.
let signatureRetryIssue: RetryableHttpClientFailure | null = null;

function recordSignatureRetryIssue(issue: RetryableHttpClientFailure): void {
  if (
    signatureRetryIssue === null ||
    issue.retry.retryAtClientMs > signatureRetryIssue.retry.retryAtClientMs
  ) {
    signatureRetryIssue = issue;
  }
}

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * PR1B-2b: resolve the incident/support ID for a failed HTTP response using
 * the #343 precedence: `X-Request-Id` header → body `requestId` → client-minted
 * UUID (the `source` tells support whether the ID exists in server logs).
 * Never throws and never reads server-provided message text.
 */
function readResponseIncident(
  response: Response,
  body: { requestId?: unknown } | null,
): ClientFailureIncident {
  try {
    const header = response.headers?.get?.('x-request-id');
    if (typeof header === 'string' && UUID_V4_PATTERN.test(header.trim())) {
      return { source: 'server-header', id: header.trim() };
    }
    const fromBody = body?.requestId;
    if (typeof fromBody === 'string' && UUID_V4_PATTERN.test(fromBody.trim())) {
      return { source: 'server-body', id: fromBody.trim() };
    }
  } catch {
    // A diagnostic ID must never turn failure handling into a failure.
  }
  // Guarded generator (Codex P2): falls back safely where crypto.randomUUID
  // is absent or throwing (older Safari / non-secure dev contexts).
  return { source: 'client', id: createClientIncidentId() };
}

function encodeTokenIdFromScaledCoordinates(latitude: bigint, longitude: bigint): bigint {
  const zero = BigInt(0);
  const quadrant =
    latitude < zero && longitude >= zero
      ? BigInt(1)
      : latitude >= zero && longitude < zero
        ? BigInt(2)
        : latitude < zero && longitude < zero
          ? BigInt(3)
          : zero;
  return (
    quadrant * BigInt(10) ** BigInt(20) +
    (latitude < zero ? -latitude : latitude) * BigInt(10) ** BigInt(10) +
    (longitude < zero ? -longitude : longitude)
  );
}

function errorChainContains(
  error: unknown,
  ErrorClass: typeof TransactionNotFoundError | typeof TransactionReceiptNotFoundError,
): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    if (current instanceof ErrorClass) return true;
    seen.add(current);
    current =
      typeof current === 'object' && current !== null
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

function findContractRevertedError(error: unknown): ContractFunctionRevertedError | null {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    if (current instanceof ContractFunctionRevertedError) return current;
    seen.add(current);
    current =
      typeof current === 'object' && current !== null
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return null;
}

export const useMintingLogic = ({ type }: UseMintingLogicProps) => {
  const { address, isConnected } = useAccount();
  // Async mint work keeps the render-time address in its request payload. Track the live
  // wallet separately so a switch/disconnect while status/RPC work is pending cannot let that
  // old payload invalidate (or submit against) the newly connected wallet.
  const addressRef = useRef(address);
  const isConnectedRef = useRef(isConnected);
  addressRef.current = address;
  isConnectedRef.current = isConnected;
  const {
    signedMint,
    signedMintWithChain,
    checkTokenExists,
    verifyNonce,
    isPending,
    error,
    reset: resetWalletWrite,
  } = useNorosi();
  const { addToast } = useToast();
  // Toasts and the copy the modals show (result.error, transactionFailure/StatusUnknown.message)
  // are translated here, by code or kind. MintingError.userMessage and the analytics
  // error_message stay English.
  const t = useTranslations('Errors');
  // Receipt tracking must stay on the transaction's deploy chain even if the user
  // switches the connected wallet to another chain after broadcasting.
  const targetChainId = getChainId();
  const publicClient = usePublicClient({ chainId: targetChainId });
  const [loadingStage, setLoadingStage] = useState<
    'idle' | 'weather' | 'signature' | 'transaction' | 'verifying' | 'confirming'
  >('idle');

  // Pending transaction tracking to prevent double-submit
  const [pendingTxHash, setPendingTxHash] = useState<`0x${string}` | null>(null);
  // Refs make terminal receipt handlers atomic even when a replacement callback,
  // a query result, and a 30-second reconciliation settle in the same render turn.
  const pendingTxHashRef = useRef<`0x${string}` | null>(null);
  const settledOriginalHashRef = useRef<`0x${string}` | null>(null);
  const submittedMintFactsRef = useRef<SubmittedMintFacts | null>(null);
  const unknownNotifiedHashRef = useRef<`0x${string}` | null>(null);
  const watcherRefetchedHashRef = useRef<`0x${string}` | null>(null);
  const [transactionConfirmation, setTransactionConfirmation] =
    useState<TransactionConfirmation | null>(null);
  const [transactionFailure, setTransactionFailure] = useState<TransactionFailure | null>(null);
  const [transactionStatusUnknown, setTransactionStatusUnknown] =
    useState<TransactionStatusUnknown | null>(null);
  const isMintingRef = useRef(false);
  const txStartTimeRef = useRef<number | null>(null);
  // #349: watchdog for the pre-hash window (wallet handoff → tx-hash response).
  // Held in a ref so unmount and every handleMint exit path can drop its
  // timer + visibilitychange listener.
  const walletResponseWatchdogRef = useRef<WalletResponseWatchdog | null>(null);

  useEffect(
    () => () => {
      walletResponseWatchdogRef.current?.cancel();
      walletResponseWatchdogRef.current = null;
    },
    [],
  );

  const completeTransactionSuccess = useCallback(
    (originalHash: `0x${string}`, transactionHash: `0x${string}`) => {
      if (
        pendingTxHashRef.current !== originalHash ||
        settledOriginalHashRef.current === originalHash
      ) {
        return;
      }

      settledOriginalHashRef.current = originalHash;
      pendingTxHashRef.current = null;
      submittedMintFactsRef.current = null;
      setPendingTxHash(null);
      setTransactionConfirmation({ originalHash, transactionHash });
      setTransactionFailure(null);
      setTransactionStatusUnknown(null);
      unknownNotifiedHashRef.current = null;
      isMintingRef.current = false;
      setLoadingStage('idle');
      // #349 recovery lands here without the wallet's own answer: the mobile "Open MetaMask"
      // card for that request is over too.
      dismissMetaMaskHandoff();

      const duration = txStartTimeRef.current ? Date.now() - txStartTimeRef.current : 0;
      txStartTimeRef.current = null;
      logger.info('Mint', `Transaction confirmed (${duration}ms)`, transactionHash);
    },
    [],
  );

  const completeTransactionFailure = useCallback(
    (originalHash: `0x${string}`, transactionHash: `0x${string}`, kind: TransactionFailureKind) => {
      if (
        pendingTxHashRef.current !== originalHash ||
        settledOriginalHashRef.current === originalHash
      ) {
        return;
      }

      const message = t(`transaction.${kind}`);

      settledOriginalHashRef.current = originalHash;
      pendingTxHashRef.current = null;
      submittedMintFactsRef.current = null;
      setPendingTxHash(null);
      setTransactionConfirmation(null);
      setTransactionFailure({ originalHash, transactionHash, kind, message });
      setTransactionStatusUnknown(null);
      unknownNotifiedHashRef.current = null;
      txStartTimeRef.current = null;
      isMintingRef.current = false;
      setLoadingStage('idle');

      logger.warn('Mint', 'Transaction reached a non-success terminal state', {
        kind,
        originalHash,
        transactionHash,
      });
      // A mined revert and terminal reconciliation outcomes close a previously
      // submitted funnel attempt. Wallet cancellation/different-content replacement
      // remain user intent, matching the pre-broadcast rejection analytics policy.
      if (kind === 'reverted' || kind === 'expired' || kind === 'superseded') {
        tracker.track('mint_error', {
          error_type:
            kind === 'reverted'
              ? 'CONTRACT_ERROR'
              : kind === 'expired'
                ? 'TIMEOUT'
                : 'UNKNOWN_ERROR',
          error_message: TRANSACTION_FAILURE_ANALYTICS_MESSAGES[kind],
          mint_type: type === 'chain' ? 'relay' : 'new',
        });
      }
      addToast({
        type: kind === 'reverted' ? 'error' : 'info',
        message,
        duration: 10000,
      });
    },
    [addToast, t, type],
  );

  const handleTransactionReplaced = useCallback(
    (replacement: ReplacementReturnType) => {
      const originalHash = replacement.replacedTransaction.hash;
      if (
        pendingTxHashRef.current !== originalHash ||
        settledOriginalHashRef.current === originalHash
      ) {
        return;
      }

      const transactionHash = replacement.transactionReceipt.transactionHash;
      if (
        replacement.reason === 'repriced' &&
        replacement.transactionReceipt.status === 'success'
      ) {
        completeTransactionSuccess(originalHash, transactionHash);
        return;
      }

      // A repriced replacement can itself revert. cancelled and different-content
      // replaced receipts are non-success for this mint regardless of receipt status.
      const kind: TransactionFailureKind =
        replacement.reason === 'repriced' ? 'reverted' : replacement.reason;
      completeTransactionFailure(originalHash, transactionHash, kind);
    },
    [completeTransactionFailure, completeTransactionSuccess],
  );

  // Monitor pending transaction for completion
  const {
    data: txReceipt,
    isSuccess: rawTxConfirmed,
    isLoading: txLoading,
    isError: txError,
    error: txReceiptError,
    refetch: refetchReceipt,
  } = useWaitForTransactionReceipt({
    chainId: targetChainId,
    hash: pendingTxHash ?? undefined,
    onReplaced: handleTransactionReplaced,
  });

  // Debug: Log receipt status changes
  useEffect(() => {
    if (pendingTxHash) {
      logger.debug('Mint', 'Transaction receipt status', {
        hash: pendingTxHash,
        isLoading: txLoading,
        isSuccess: rawTxConfirmed,
        isError: txError,
        errorName: txReceiptError?.name,
      });
    }
  }, [pendingTxHash, txLoading, rawTxConfirmed, txError, txReceiptError]);

  // Track transaction start time and log submission
  useEffect(() => {
    if (pendingTxHash && !txStartTimeRef.current) {
      txStartTimeRef.current = Date.now();
      logger.info('Mint', 'Transaction submitted', pendingTxHash);
    }
    if (!pendingTxHash) {
      txStartTimeRef.current = null;
    }
  }, [pendingTxHash]);

  // Replacement receipts settle synchronously in onReplaced above. This path accepts
  // only an original-hash receipt, rejecting retained success data from a prior cycle.
  useEffect(() => {
    if (!rawTxConfirmed || !pendingTxHash || !txReceipt?.transactionHash) return;

    const receiptHash = txReceipt.transactionHash;
    if (receiptHash === pendingTxHash) {
      if (txReceipt.status === 'success') {
        completeTransactionSuccess(pendingTxHash, receiptHash);
      } else {
        // @wagmi/core 2.22 currently throws for reverted receipts. Keep this
        // explicit guard so a future query behavior change cannot create a
        // false-success path.
        completeTransactionFailure(pendingTxHash, receiptHash, 'reverted');
      }
    }
  }, [
    rawTxConfirmed,
    pendingTxHash,
    txReceipt,
    completeTransactionFailure,
    completeTransactionSuccess,
  ]);

  const markTransactionStatusUnknown = useCallback(
    (hash: `0x${string}`, reason: TransactionStatusUnknown['reason']) => {
      if (pendingTxHashRef.current !== hash || settledOriginalHashRef.current === hash) return;

      const message = t('transaction.statusUnknown');
      setTransactionStatusUnknown({ hash, reason, message });
      if (unknownNotifiedHashRef.current !== hash) {
        unknownNotifiedHashRef.current = hash;
        logger.warn('Mint', 'Transaction status is unknown; keeping submit lock', {
          hash,
          reason,
        });
        addToast({ type: 'warning', message, duration: 15000 });
      }
    },
    [addToast, t],
  );

  /**
   * Check the two contract facts bound by the signed mint at one block:
   * recipient nonce and location token ownership. They never prove a transaction
   * hash, but they can prove that the submitted authorization can no longer mint.
   */
  const inspectSubmittedMintState = useCallback(
    async (hash: `0x${string}`): Promise<'unchanged' | 'expired' | 'superseded' | 'unknown'> => {
      const facts = submittedMintFactsRef.current;
      if (!publicClient || !facts || facts.originalHash !== hash) return 'unknown';

      try {
        // Only a safe block may release the local lock; latest-head reads can
        // disappear in a reorg and are therefore insufficient for terminal proof.
        const block = await publicClient.getBlock({ blockTag: 'safe' });
        if (block.number === null) return 'unknown';

        const authorizationExpired = block.timestamp > facts.deadline;

        const [nonceResult, ownerResult] = await Promise.allSettled([
          publicClient.readContract({
            address: NOROSI_ADDRESS as `0x${string}`,
            abi: NOROSI_ABI,
            functionName: 'nonces',
            args: [facts.recipient],
            blockNumber: block.number,
          }) as Promise<bigint>,
          (async (): Promise<`0x${string}` | null> => {
            try {
              return (await publicClient.readContract({
                address: NOROSI_ADDRESS as `0x${string}`,
                abi: NOROSI_ABI,
                functionName: 'ownerOf',
                args: [facts.tokenId],
                blockNumber: block.number,
              })) as `0x${string}`;
            } catch (error) {
              // ownerOf has one expected negative result: the ERC-721 token does
              // not exist. Transport/configuration errors remain inconclusive.
              const revert = findContractRevertedError(error);
              if (revert?.data?.errorName === 'ERC721NonexistentToken') return null;
              throw error;
            }
          })(),
        ]);

        if (pendingTxHashRef.current !== hash) return 'unknown';

        // Either fact changing makes the frozen authorization unable to produce a
        // future successful mint: its nonce is stale or its unique location is taken.
        // Each proof is independently sufficient; do not discard one merely because
        // the other RPC read failed. Neither proof identifies a successful tx hash.
        if (
          (nonceResult.status === 'fulfilled' &&
            (nonceResult.value as bigint) > facts.expectedNonce) ||
          (ownerResult.status === 'fulfilled' && ownerResult.value !== null)
        ) {
          return 'superseded';
        }

        const nonceProvesNoSuccess =
          nonceResult.status === 'fulfilled' &&
          (nonceResult.value as bigint) === facts.expectedNonce;
        const tokenProvesNoSuccess =
          ownerResult.status === 'fulfilled' && ownerResult.value === null;

        // A past deadline only proves that a still-unmined authorization cannot
        // succeed in the future. Pair it with at least one safe-block contract
        // fact that would necessarily have changed on a successful mint; otherwise
        // a temporary receipt RPC error could misclassify an already-mined success.
        if (authorizationExpired && (nonceProvesNoSuccess || tokenProvesNoSuccess)) {
          return 'expired';
        }

        if (
          nonceResult.status !== 'fulfilled' ||
          ownerResult.status !== 'fulfilled' ||
          (nonceResult.value as bigint) < facts.expectedNonce
        ) {
          return 'unknown';
        }

        return 'unchanged';
      } catch {
        return 'unknown';
      }
    },
    [publicClient],
  );

  /**
   * Reconcile a submitted hash without ever re-sending the mint.
   *
   * Receipt success/revert is definitive. A transaction lookup can only prove that the
   * transaction is still known; lookup errors (including provider lag/outage/not-found)
   * remain unknown and keep the session lock.
   */
  const reconcilePendingTransaction = useCallback(
    async (
      hash: `0x${string}`,
      source: 'watch_error' | 'thirty_seconds' | 'deadline' | 'manual',
    ): Promise<'confirmed' | 'failed' | 'pending' | 'unknown'> => {
      if (!publicClient || pendingTxHashRef.current !== hash) {
        markTransactionStatusUnknown(hash, 'rpc_error');
        return 'unknown';
      }

      let receiptError: unknown;
      try {
        const receipt = await publicClient.getTransactionReceipt({ hash });
        if (pendingTxHashRef.current !== hash) return 'unknown';
        if (receipt.status === 'success') {
          completeTransactionSuccess(hash, receipt.transactionHash);
          return 'confirmed';
        }
        completeTransactionFailure(hash, receipt.transactionHash, 'reverted');
        return 'failed';
      } catch (error) {
        receiptError = error;
        // Receipt absence/error is not proof that broadcasting failed. A second read may
        // establish "still pending", but any error remains unknown and must not unlock.
        try {
          await publicClient.getTransaction({ hash });
          const contractState = await inspectSubmittedMintState(hash);
          if (contractState === 'expired' || contractState === 'superseded') {
            completeTransactionFailure(hash, hash, contractState);
            return 'failed';
          }
          if (source !== 'thirty_seconds') {
            markTransactionStatusUnknown(hash, 'rpc_error');
          }
          return 'pending';
        } catch (transactionError) {
          const isNotFound =
            errorChainContains(receiptError, TransactionReceiptNotFoundError) &&
            errorChainContains(transactionError, TransactionNotFoundError);

          const contractState = await inspectSubmittedMintState(hash);
          if (contractState === 'expired' || contractState === 'superseded') {
            completeTransactionFailure(hash, hash, contractState);
            return 'failed';
          }

          markTransactionStatusUnknown(hash, isNotFound ? 'not_found' : 'rpc_error');
          return 'unknown';
        }
      }
    },
    [
      publicClient,
      completeTransactionFailure,
      completeTransactionSuccess,
      inspectSubmittedMintState,
      markTransactionStatusUnknown,
    ],
  );

  // wagmi turns a mined revert into an error, but transport/RPC failures use the
  // same query error channel. Read the receipt directly to separate definitive
  // revert/success from unknown state; unknown never unlocks or re-sends.
  useEffect(() => {
    if (!txError || !pendingTxHash) return;
    void (async () => {
      const result = await reconcilePendingTransaction(pendingTxHash, 'watch_error');
      if (
        (result === 'pending' || result === 'unknown') &&
        pendingTxHashRef.current === pendingTxHash &&
        watcherRefetchedHashRef.current !== pendingTxHash
      ) {
        // One bounded restart keeps viem's replacement detection available after a
        // transient watcher failure. It is receipt polling only, never a transaction resend.
        watcherRefetchedHashRef.current = pendingTxHash;
        void refetchReceipt({ cancelRefetch: false });
      }
    })();
  }, [txError, pendingTxHash, reconcilePendingTransaction, refetchReceipt]);

  // Warn user if transaction takes too long
  useEffect(() => {
    if (!pendingTxHash) return;

    const timer = setTimeout(() => {
      addToast({ type: 'warning', message: t('transaction.slow'), duration: 15000 });
    }, TX_TIMEOUT_WARNING_MS);

    return () => clearTimeout(timer);
  }, [pendingTxHash, addToast, t]);

  // After 30 seconds perform only a read-only reconciliation. The previous code
  // collapsed every getTransaction RPC error into "not broadcast" and unlocked the
  // form, allowing a duplicate mint while the first transaction could still be pending.
  useEffect(() => {
    if (!pendingTxHash) return;

    const TX_BROADCAST_CHECK_DELAY_MS = 30000; // 30 seconds

    const timer = setTimeout(async () => {
      await reconcilePendingTransaction(pendingTxHash, 'thirty_seconds');
    }, TX_BROADCAST_CHECK_DELAY_MS);

    return () => clearTimeout(timer);
  }, [pendingTxHash, reconcilePendingTransaction]);

  // Schedule one chain-authoritative reconciliation just after the signed
  // authorization deadline. Date.now() only schedules the read; releasing the
  // lock still requires a safe block timestamp strictly greater than deadline.
  useEffect(() => {
    if (!pendingTxHash) return;
    const facts = submittedMintFactsRef.current;
    if (!facts || facts.originalHash !== pendingTxHash) return;

    const delayMs = Number(facts.deadline * BigInt(1000) - BigInt(Date.now())) + 5000;
    // Browser timers clamp very large delays. Real signatures are short-lived;
    // skip malformed/far-future values and retain the manual recovery path.
    if (!Number.isSafeInteger(delayMs) || delayMs > 2_147_000_000) return;

    const timer = setTimeout(
      () => {
        void reconcilePendingTransaction(pendingTxHash, 'deadline');
      },
      Math.max(0, delayMs),
    );

    return () => clearTimeout(timer);
  }, [pendingTxHash, reconcilePendingTransaction]);

  const recheckTransactionStatus = useCallback(async () => {
    const hash = pendingTxHashRef.current;
    if (!hash) return 'idle' as const;
    const result = await reconcilePendingTransaction(hash, 'manual');
    if ((result === 'pending' || result === 'unknown') && pendingTxHashRef.current === hash) {
      // A manual status check also restarts viem's replacement-aware watcher in
      // case the original hash was replaced while the provider was unavailable.
      void refetchReceipt({ cancelRefetch: false });
    }
    return result;
  }, [reconcilePendingTransaction, refetchReceipt]);

  /**
   * @param isStillValid 呼び出し元の送信コンテキスト（submit epoch / attempt / dialog）が
   *   まだ有効かを返す。署名 API 応答後とウォレット署名の直前に検証し、失効していれば
   *   外部副作用を起こさず cancelled として中断する（アカウント・親トークン切替対策）。
   */
  const handleMint = async (
    formData: MintingFormData,
    signal?: AbortSignal,
    isStillValid?: () => boolean,
  ): Promise<MintResult | undefined> => {
    if (!address) {
      addToast({ type: 'error', message: t('wallet.connectFirst') });
      return;
    }

    // Guard: Prevent double-submit while a transaction is pending
    if (pendingTxHash || isMintingRef.current) {
      addToast({ type: 'warning', message: t('mint.inProgress') });
      return { success: false, error: t('mint.alreadyPending') };
    }

    if (type === 'chain' && !formData.refTokenId?.trim()) {
      addToast({ type: 'error', message: t('mint.missingReference') });
      return;
    }

    const activeSignatureGate = signatureRetryIssue;
    if (activeSignatureGate) {
      if (Date.now() < activeSignatureGate.retry.retryAtClientMs) {
        return {
          success: false,
          error: t('retry.signature'),
          errorCode: 'API_ERROR',
          retryIssue: activeSignatureGate,
        };
      }
      // Waiting alone never reaches this branch: handleMint is an explicit user action.
      // Consume the elapsed route gate before the one fresh status/signature attempt.
      signatureRetryIssue = null;
    }

    // Used when the preflight itself returns AUTH_REQUIRED. Once an authenticated preflight
    // succeeds, refresh this token below: AuthProvider may have adopted that same authoritative
    // status (and advanced the generation) while both consumers awaited the shared request.
    let authGenerationForRejection = getAuthSessionGeneration();
    let retryIssueForResult: RetryableHttpClientFailure | null = null;
    let retryErrorCode: Extract<MintingErrorCode, 'AUTH_UNAVAILABLE' | 'API_ERROR'> | null = null;

    // Set minting flag immediately to prevent race conditions
    isMintingRef.current = true;
    // Start a fresh one-transaction lifecycle. Raw wagmi query data may briefly retain
    // the previous receipt, so success is also hash-matched before it can settle this cycle.
    settledOriginalHashRef.current = null;
    submittedMintFactsRef.current = null;
    unknownNotifiedHashRef.current = null;
    watcherRefetchedHashRef.current = null;
    setTransactionConfirmation(null);
    setTransactionFailure(null);
    setTransactionStatusUnknown(null);

    // Callers with a dialog/submit epoch provide isStillValid. The wallet check is mandatory
    // and internal so a caller that omits isStillValid is protected too.
    const cancelIfStale = (): MintResult | null => {
      const currentAddress = addressRef.current;
      const walletChanged =
        !isConnectedRef.current ||
        !currentAddress ||
        currentAddress.toLowerCase() !== address.toLowerCase();
      if (walletChanged || (isStillValid && !isStillValid())) {
        isMintingRef.current = false;
        setLoadingStage('idle');
        return { success: false, cancelled: true };
      }
      return null;
    };

    try {
      setLoadingStage('weather');

      // B2: pre-flight against the SERVER authority (/api/auth/status), not the local
      // hint. Uses a 30s-fresh, in-flight-deduped result (seeded by a successful SIWE
      // verify) so we don't hit the 20/min/IP status endpoint on every click.
      //  - unauthenticated          → re-auth (AUTH_REQUIRED, the slice-A reconnect UI)
      //  - temporarily_unavailable  → HOLD (429/5xx/offline): don't submit, don't drop the
      //                               session; the user retries (AUTH_UNAVAILABLE)
      // The /api/signature 401 below is still the final enforcement point.
      const authStatus = await getFreshAuthStatusForUserAction();
      // The connected wallet may have changed while the shared status request was pending.
      // Never interpret its verdict using this invocation's now-stale render-time address.
      {
        const stale = cancelIfStale();
        if (stale) return stale;
      }
      if (authStatus.state === 'temporarily_unavailable') {
        if (authStatus.retryIssue) {
          retryIssueForResult = authStatus.retryIssue;
          retryErrorCode = 'AUTH_UNAVAILABLE';
        }
        throw new MintingError(
          'AUTH_UNAVAILABLE',
          authStatus.retryIssue?.message ??
            'Sign-in is temporarily unavailable. Please wait a moment and try again.',
        );
      }
      // AUTH_REQUIRED when the server says unauthenticated OR when the authoritative session
      // belongs to a DIFFERENT wallet than the one now connected. After an in-tab account
      // switch the previous wallet's cookie survives, so the status can be 'authenticated'
      // for the old address while this mint signs for the new one — the signature route would
      // 401 (address-mismatch). Re-auth pre-flight instead of a wasted signature round-trip.
      // Case-insensitive: authStatus.address is lowercase (JWT), useAccount() is checksummed.
      const walletMismatch =
        !!authStatus.address && authStatus.address.toLowerCase() !== address.toLowerCase();
      if (authStatus.state === 'unauthenticated' || walletMismatch) {
        throw new MintingError(
          'AUTH_REQUIRED',
          'Authentication required. Please reconnect your wallet.',
        );
      }

      // The signature request below belongs to the authoritative lifecycle observed after
      // preflight. In particular, Provider reconciliation may have advanced the generation
      // while adopting the very same in-flight status result. Capturing only at handleMint()
      // entry would misclassify a real subsequent 401 as stale and hide the re-auth prompt.
      authGenerationForRejection = getAuthSessionGeneration();

      // Prepare request body - convert single refTokenId to arrays for chain mint
      const requestBody =
        type === 'chain'
          ? {
              address,
              latitude: formData.latitude,
              longitude: formData.longitude,
              text: formData.text,
              refAddresses: [NOROSI_ADDRESS],
              refTokenIds: [formData.refTokenId!],
            }
          : {
              address,
              latitude: formData.latitude,
              longitude: formData.longitude,
              text: formData.text,
            };

      // Retry loop for signature-related errors (e.g., stale nonce)
      // We fetch a fresh signature on each attempt
      let lastError: MintingError | null = null;
      // Analytics: mint_submitted is fired once per user commit even though the
      // nonce-retry loop may fetch a fresh signature multiple times.
      let mintSubmittedTracked = false;

      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          // retry を含む各試行の先頭（署名 API という外部副作用の前）で再検証。
          // verifyNonce 等の待機中に失効した場合、retry の 2 回目の POST を旧 payload で
          // 送らないためにここが必要（初回は呼び出し元でも検証済み）
          {
            const stale = cancelIfStale();
            if (stale) return stale;
          }

          if (attempt > 0) {
            // Log retry attempt
            logger.info('Mint', `Retrying mint (attempt ${attempt + 1}/${MAX_RETRIES + 1})`);
            setLoadingStage('weather'); // Reset to weather stage for retry
          }

          logger.debug('Mint', 'Fetching signature from API', {
            attempt,
            coordinates: { lat: formData.latitude, lon: formData.longitude },
          });

          // JWT is in httpOnly cookie, sent automatically by browser for same-origin requests
          let response: Response;
          try {
            response = await fetch('/api/signature', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(requestBody),
              signal, // Allow cancellation from caller
            });
          } catch (fetchError) {
            // Cancellation must stay the silent AbortError path (outer catch).
            if (fetchError instanceof Error && fetchError.name === 'AbortError') {
              throw fetchError;
            }
            // PR1B-2b (Codex P2): a response-less failure (offline, DNS/TLS)
            // still gets a client-minted incident so every signature-API
            // failure carries a copyable ID, matching the runbook contract.
            throw new MintingError(
              'NETWORK_ERROR',
              'Network error. Please check your connection.',
              fetchError,
              undefined,
              { source: 'client', id: createClientIncidentId() },
            );
          }

          if (!response.ok) {
            // Branch on STATUS before parsing the body: a 401/429 must be classified
            // even when the body is empty / non-JSON (edge/CDN error pages, truncated
            // responses), so a JSON-parse failure can't drop a known 401 back to
            // UNKNOWN_ERROR and defeat the AUTH_REQUIRED reclassification, Provider
            // invalidation, and analytics/toast suppression.
            if (response.status === 401) {
              // Authoritative: the server rejected the auth cookie/JWT (the best-supported
              // path behind the observed error). Surface a re-auth prompt, NOT "Invalid input".
              // PR1B-2b: the body is parsed ONLY to retain the incident ID — the
              // classification stays status-based, so an empty/non-JSON body
              // (or a Response without .json at all) still yields AUTH_REQUIRED
              // exactly as before. Promise.resolve().then() absorbs a
              // SYNCHRONOUS throw from a malformed response object, and the
              // bounded race (Codex P2) guarantees a stalled body stream can
              // never block the 401 classification indefinitely.
              let authBodyReadTimer: ReturnType<typeof setTimeout> | null = null;
              const authFailureBody = (await Promise.race([
                Promise.resolve()
                  .then(() => response.json())
                  .catch(() => null),
                new Promise<null>((resolve) => {
                  authBodyReadTimer = setTimeout(() => resolve(null), 2_000);
                }),
              ])) as { requestId?: unknown } | null;
              if (authBodyReadTimer !== null) clearTimeout(authBodyReadTimer);
              throw new MintingError(
                'AUTH_REQUIRED',
                'Authentication required. Please reconnect your wallet.',
                undefined,
                undefined,
                readResponseIncident(response, authFailureBody),
              );
            }

            if (response.status === 429 || response.status === 503) {
              const failure = await parseClientFailure(response, {
                fallbackMessage: SIGNATURE_RETRY_MESSAGE,
                maxRetryAfterSeconds: MINT_HTTP_RETRY_MAX_SECONDS,
                fallbackRetryAfterSeconds: MINT_HTTP_RETRY_FALLBACK_SECONDS,
              });
              if (failure.requiresManualRetry) {
                // Record the route fact immediately, before UI/wallet stale checks can turn this
                // invocation into a silent cancellation.
                recordSignatureRetryIssue(failure);
                retryIssueForResult = failure;
                retryErrorCode = 'API_ERROR';
                throw new MintingError(
                  'API_ERROR',
                  failure.message,
                  undefined,
                  undefined,
                  failure.incident,
                );
              }
            }

            // Parse other error bodies defensively. `.catch` only handles a REJECTED
            // parse (invalid JSON); a body of literal `null` RESOLVES to null, so the
            // result can still be null — the `| null` type and optional chaining below
            // keep a null body on the API_ERROR path instead of throwing a TypeError
            // (which would misclassify a plain server error as UNKNOWN_ERROR).
            const errorData = (await response.json().catch(() => null)) as {
              message?: string;
              details?: unknown;
              requestId?: unknown;
            } | null;
            // PR1B-2b: retain the incident ID for 400/5xx too — previously the
            // body's requestId was discarded on every non-429 failure.
            const failureIncident = readResponseIncident(response, errorData);

            // Show validation details if available
            if (errorData?.details && Array.isArray(errorData.details)) {
              throw new MintingError(
                'VALIDATION_ERROR',
                `${errorData.message || 'Validation failed'}: ${errorData.details.join(', ')}`,
                undefined,
                undefined,
                failureIncident,
              );
            }

            throw new MintingError(
              'API_ERROR',
              errorData?.message || 'Weather computation failed',
              undefined,
              undefined,
              failureIncident,
            );
          }

          setLoadingStage('signature');

          // Parse and validate response with Zod. PR1B-2b (Codex P2): a 2xx
          // whose body is truncated/non-JSON must still carry an incident —
          // resolved from the response headers (or client-minted) since the
          // body is unreadable by definition here.
          let responseData: unknown;
          try {
            responseData = await response.json();
          } catch {
            throw new MintingError(
              'API_ERROR',
              'Malformed signature response body',
              undefined,
              undefined,
              readResponseIncident(response, null),
            );
          }
          const parseResult = parseSignatureResponse(responseData);

          if (!parseResult.success) {
            // PR1B-2b: keep the incident from the raw 2xx body (a schema-invalid
            // success during version skew still carries the route requestId).
            // The Zod issue paths already travel in the message via formatZodError.
            throw new MintingError(
              'VALIDATION_ERROR',
              `Invalid API response: ${formatZodError(parseResult.error)}`,
              undefined,
              undefined,
              readResponseIncident(response, responseData as { requestId?: unknown } | null),
            );
          }

          const {
            signature,
            h3Values: serverH3Values,
            computedColorIndex,
            colorIndexSource,
            computedElevation: elevation,
            elevationSource,
            scaledLatitude,
            scaledLongitude,
            scaledElevation,
            nonce: signatureNonce,
            // Issue #57: Unix-seconds expiry on the EIP-712 signature.
            deadline: signatureDeadline,
          } = parseResult.data;

          logger.debug('Mint', 'API signature received', {
            scaledLatitude,
            scaledLongitude,
            scaledElevation,
            colorIndex: computedColorIndex,
            h3r6: serverH3Values.h3r6,
            nonce: signatureNonce,
          });

          // 署名 API 待機中にアカウント・親・ダイアログ状態が変わっていたら中断
          // （analytics・存在チェック・ウォレット署名へ進む前）
          {
            const stale = cancelIfStale();
            if (stale) return stale;
          }

          // Analytics (mint funnel): the user committed to an on-chain mint and a
          // valid signature/color was obtained. Fired once (guarded) even if the
          // nonce-retry loop re-runs. Failures AFTER this point — contract revert,
          // gas, or a wallet-popup rejection — leave the funnel as
          // dialog_opened → mint_submitted → (mint_error | no mint_confirmed), which
          // is exactly the "proceeded to mint but did not succeed" signal we need.
          if (!mintSubmittedTracked) {
            mintSubmittedTracked = true;
            tracker.track('mint_submitted', {
              mint_type: type === 'chain' ? 'relay' : 'new',
              color_index: computedColorIndex,
              // basic mints send no on-chain refs (see requestBody above); only the
              // chain/relay flow references a parent token.
              has_reference: type === 'chain',
            });
          }

          setLoadingStage('transaction');

          // Check if token already exists at this location BEFORE attempting to mint
          // This provides a clearer error message than waiting for contract revert
          logger.debug('Mint', 'Checking if token exists at location', {
            lat: formData.latitude,
            lon: formData.longitude,
          });
          const tokenExists = await checkTokenExists(formData.latitude, formData.longitude);
          logger.debug('Mint', 'Token exists check result', tokenExists);
          // 存在チェックの RPC 待機中に失効した場合、TOKEN_EXISTS の toast /
          // mint_error ではなく静かなキャンセルとして返す
          {
            const stale = cancelIfStale();
            if (stale) return stale;
          }
          if (tokenExists) {
            logger.info('Mint', 'Token already exists at location - aborting mint');
            throw new MintingError('TOKEN_EXISTS', 'An NFT already exists at this location.');
          }

          // Verify the nonce used in the signature is still valid
          // If nonce has changed (e.g., due to a previous transaction), the signature is invalid
          logger.debug('Mint', 'Verifying signature nonce', signatureNonce);
          const nonceValid = await verifyNonce(BigInt(signatureNonce));
          logger.debug('Mint', 'Nonce verification result', nonceValid);
          if (!nonceValid) {
            logger.info(
              'Mint',
              'Nonce mismatch - signature is stale, will retry with fresh signature',
            );
            throw new MintingError(
              'SIGNATURE_INVALID',
              'Signature nonce mismatch. Please try again.',
            );
          }

          // Base mint data shared by both basic and chain mints
          // Use scaled coordinates AND H3 values from API to ensure exact match with signed values
          // IMPORTANT: H3 values must come from serverH3Values, not clientH3Values
          // because API normalizes coordinates before computing H3 and signing
          const baseMintData = {
            scaledLatitude: BigInt(scaledLatitude),
            scaledLongitude: BigInt(scaledLongitude),
            scaledElevation: BigInt(scaledElevation),
            colorIndex: computedColorIndex,
            text: formData.text,
            ...serverH3Values,
            // Issue #57: deadline binds the signature to the server's TTL.
            deadline: BigInt(signatureDeadline),
            signature,
          };

          // #349: best-effort chain-head capture for the response-loss log scan.
          // Runs BEFORE the pre-handoff stale check inside the loop so no await
          // ever sits between that check and the wallet handoff. On failure no
          // watchdog is created (status-quo behavior) — it never blocks the mint.
          let handoffStartBlock: bigint | null = null;
          try {
            handoffStartBlock = (await publicClient?.getBlockNumber()) ?? null;
          } catch {
            handoffStartBlock = null;
          }

          // RPC retry loop - handles transient RPC errors without fetching new signature
          let txHash: `0x${string}` | undefined;
          let lastRpcError: MintingError | null = null;
          let responseWatchdog: WalletResponseWatchdog | null = null;
          // #349 (Codex P2): once the watchdog settles this attempt, a write
          // promise still stalled in its pre-wallet phase (simulation / fee
          // estimation) must never reach the wallet. useNorosi re-checks
          // isStillValid immediately before writeContractAsync, so flipping
          // this flag closes that boundary through the existing fence.
          let watchdogSettledAttempt = false;
          const writeStillValid = () =>
            !watchdogSettledAttempt && (isStillValid ? isStillValid() : true);

          for (let rpcAttempt = 0; rpcAttempt <= MAX_RPC_RETRIES; rpcAttempt++) {
            try {
              if (rpcAttempt > 0) {
                logger.info(
                  'Mint',
                  `RPC retry (attempt ${rpcAttempt + 1}/${MAX_RPC_RETRIES + 1}) after ${RPC_RETRY_DELAY_MS}ms delay`,
                );
                // Wait before retry to allow network state to settle
                await new Promise((resolve) => setTimeout(resolve, RPC_RETRY_DELAY_MS));
              }

              // ウォレット署名（外部副作用）の直前に送信コンテキストを再検証
              {
                const stale = cancelIfStale();
                if (stale) return stale;
              }

              // #349: TanStack mutations cannot be aborted and the MetaMask SDK
              // never re-delivers a lost tx-hash response (metamask-sdk#979), so
              // this write can hang forever. Race it against an on-chain watchdog
              // that settles ONLY on definitive proof (safe-block minted / can
              // never mint). Nothing is ever re-sent; a late wallet settlement
              // is consumed by the inline handlers so it can neither corrupt
              // state nor become an unhandled rejection.
              // No start block (vanishingly rare) → no watchdog: a scan
              // anchored to a moving head could miss the mint forever after a
              // long suspension (Codex P1). Status-quo behavior instead.
              if (!responseWatchdog && publicClient && handoffStartBlock !== null) {
                walletResponseWatchdogRef.current?.cancel();
                // Cast: viem's generic PublicClient surface structurally satisfies
                // the narrow read-only subset the recovery module declares.
                const watchdog = createWalletResponseWatchdog({
                  client: publicClient as unknown as WalletRecoveryClient,
                  contractAddress: NOROSI_ADDRESS as `0x${string}`,
                  abi: NOROSI_ABI,
                  facts: {
                    recipient: address,
                    expectedNonce: BigInt(signatureNonce),
                    deadline: BigInt(signatureDeadline),
                    tokenId: encodeTokenIdFromScaledCoordinates(
                      BigInt(scaledLatitude),
                      BigInt(scaledLongitude),
                    ),
                    signature: signature as `0x${string}`,
                    startBlock: handoffStartBlock,
                  },
                  onVerifying: () => {
                    if (walletResponseWatchdogRef.current === watchdog) {
                      setLoadingStage('verifying');
                    }
                  },
                });
                responseWatchdog = watchdog;
                walletResponseWatchdogRef.current = watchdog;
              }

              const writePromise =
                type === 'chain'
                  ? signedMintWithChain(
                      {
                        ...baseMintData,
                        refAddresses: [NOROSI_ADDRESS] as `0x${string}`[],
                        refTokenIds: [BigInt(formData.refTokenId!)],
                      },
                      writeStillValid,
                    )
                  : signedMint(baseMintData, writeStillValid);

              const raced = await Promise.race([
                writePromise.then(
                  (hash) => ({ kind: 'wallet' as const, hash }),
                  (error: unknown) => ({ kind: 'walletError' as const, error }),
                ),
                ...(responseWatchdog
                  ? [
                      responseWatchdog.outcome.then((outcome) => ({
                        kind: 'watchdog' as const,
                        outcome,
                      })),
                    ]
                  : []),
              ]);

              if (raced.kind === 'walletError') {
                // Keep the watchdog alive: an rpc-recoverable rejection retries
                // the same signed payload, and the facts are unchanged.
                throw raced.error;
              }

              if (raced.kind === 'watchdog') {
                // Close the wallet-write boundary for the losing write promise
                // BEFORE surfacing the outcome (Codex P2).
                watchdogSettledAttempt = true;
                responseWatchdog?.cancel();
                walletResponseWatchdogRef.current = null;
                // The write mutation never settles when its response was lost,
                // and a caller gating its input/button on the raw
                // `isPending` would stay locked. reset() detaches the stuck observer (back to
                // idle) without touching the in-flight wallet request.
                resetWalletWrite?.();
                if (raced.outcome.kind === 'minted') {
                  // The watchdog's proof is TERMINAL: ownerOf === recipient at a
                  // safe block + the exact mint Transfer log + this payload's
                  // signature in the calldata. Do NOT route the hash through the
                  // receipt pipeline — for a landed mint the superseded checks in
                  // inspectSubmittedMintState (nonce advanced, token owned) are
                  // always true, so a transient receipt RPC failure would demote
                  // this proven success to a failure. Settle success directly,
                  // once; pendingTxHash STATE stays unset so no receipt watcher
                  // or reconcile timer ever arms for this hash.
                  const recoveredHash = raced.outcome.transactionHash;
                  logger.warn('Mint', 'Recovered lost wallet response from chain state', {
                    transactionHash: recoveredHash,
                  });
                  pendingTxHashRef.current = recoveredHash;
                  completeTransactionSuccess(recoveredHash, recoveredHash);
                  return {
                    success: true,
                    hash: recoveredHash,
                    recovered: true,
                    computedColorIndex: { id: computedColorIndex, source: colorIndexSource },
                    computedElevation: { value: elevation, source: elevationSource },
                  };
                }
                throw new MintingError(
                  'WALLET_RESPONSE_LOST',
                  raced.outcome.state === 'expired'
                    ? 'Wallet response lost and the signature deadline passed unminted'
                    : 'Wallet response lost and the signed authorization was superseded on-chain',
                  { state: raced.outcome.state },
                );
              }

              txHash = raced.hash;
              responseWatchdog?.cancel();
              walletResponseWatchdogRef.current = null;

              // Success - break out of RPC retry loop
              break;
            } catch (rpcError) {
              {
                const stale = cancelIfStale();
                if (stale) return stale;
              }
              const mintingRpcError =
                rpcError instanceof MintingError ? rpcError : MintingError.from(rpcError);

              lastRpcError = mintingRpcError;

              // Only retry on RPC errors
              if (mintingRpcError.isRpcRecoverable && rpcAttempt < MAX_RPC_RETRIES) {
                logger.info('Mint', `RPC error detected, will retry: ${mintingRpcError.message}`);
                continue;
              }

              // Not RPC error or max retries reached - re-throw
              throw mintingRpcError;
            }
          }

          // Should not reach here without txHash, but TypeScript safety
          if (!txHash && lastRpcError) throw lastRpcError;
          if (!txHash) throw new MintingError('UNKNOWN_ERROR', 'Transaction failed without error');

          // Transaction submitted - track it to prevent double-submit
          pendingTxHashRef.current = txHash;
          submittedMintFactsRef.current = {
            originalHash: txHash,
            recipient: address,
            expectedNonce: BigInt(signatureNonce),
            deadline: BigInt(signatureDeadline),
            tokenId: encodeTokenIdFromScaledCoordinates(
              BigInt(scaledLatitude),
              BigInt(scaledLongitude),
            ),
          };
          setPendingTxHash(txHash);

          // Transaction submitted to network, now waiting for confirmation
          setLoadingStage('confirming');

          // Return hash for caller to track confirmation status
          // Success toast will be shown by the caller after confirmation
          // Note: isMintingRef will be cleared by useEffect when tx confirms
          return {
            success: true,
            hash: txHash,
            computedColorIndex: { id: computedColorIndex, source: colorIndexSource },
            computedElevation: { value: elevation, source: elevationSource },
          };
        } catch (retryError) {
          {
            const stale = cancelIfStale();
            if (stale) return stale;
          }
          // Classify the error
          const mintingError =
            retryError instanceof MintingError ? retryError : MintingError.from(retryError);

          lastError = mintingError;

          // Check if this error is recoverable by fetching a fresh signature
          if (mintingError.isNonceRecoverable && attempt < MAX_RETRIES) {
            logger.info(
              'Mint',
              `Signature error detected, will retry with fresh signature: ${mintingError.message}`,
            );
            // Continue to next iteration - will fetch fresh signature
            continue;
          }

          // Not recoverable or max retries reached - re-throw
          throw mintingError;
        }
      }

      // Should not reach here, but TypeScript needs a return
      if (lastError) throw lastError;
      throw new MintingError('UNKNOWN_ERROR', 'Unexpected error in retry loop');
    } catch (error) {
      // Reset minting flag and loading stage on error
      // (success case keeps 'confirming' until txConfirmed fires)
      isMintingRef.current = false;
      setLoadingStage('idle');

      // Handle request cancellation (user closed dialog, navigated away, etc.)
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          success: false,
          cancelled: true,
        };
      }

      // Convert to MintingError for structured handling
      const mintingError = error instanceof MintingError ? error : MintingError.from(error);

      // 送信コンテキスト失効による中断（useNorosi の write 直前チェック等）は
      // エラーではなく静かなキャンセル扱い（toast / analytics なし）
      if (mintingError.code === 'CANCELLED') {
        return { success: false, cancelled: true };
      }

      // 系統的な網: どの経路のエラーであれ、送信コンテキストまたはlive walletが
      // 既に失効しているならユーザーに見せる意味がない。外部 isStillValid を
      // 渡さない呼び出し元に備え、ここでも内部wallet guardを必ず通す。
      {
        const stale = cancelIfStale();
        if (stale) return stale;
      }

      // A server-rejected auth session (401) or an expired local hint is a re-auth prompt,
      // not a mint failure. Invalidate this tab's current authority and hand the caller a
      // structured errorCode so the modal shows a "reconnect wallet" affordance. Emit NO
      // mint_error and NO generic toast (the modal dialog is the surface).
      if (mintingError.isAuthError) {
        // Commit only if no newer auth intent overtook this request. The helper atomically
        // drops this tab's status cache and notifies AuthProvider; stale 401s are no-ops.
        if (!invalidateAuthSessionIfCurrent(authGenerationForRejection)) {
          return { success: false, cancelled: true };
        }
        return {
          success: false,
          error: t(`minting.${mintingError.code}`),
          errorCode: mintingError.code,
          incident: mintingError.incident,
        };
      }

      if (retryIssueForResult && retryErrorCode) {
        return {
          success: false,
          // retryIssue.message stays the English it was parsed with (logs); this is the copy.
          error: t(retryErrorCode === 'AUTH_UNAVAILABLE' ? 'retry.authStatus' : 'retry.signature'),
          errorCode: retryErrorCode,
          retryIssue: retryIssueForResult,
          incident: retryIssueForResult.incident,
        };
      }

      // Analytics: track mint errors (skip user rejections — not actual errors)
      if (!mintingError.isUserRejection) {
        tracker.track('mint_error', {
          error_type: mintingError.code,
          error_message: mintingError.userMessage,
          mint_type: type === 'chain' ? 'relay' : 'new',
        });
      }

      // Show toast based on error type
      const userMessage = t(`minting.${mintingError.code}`);
      if (mintingError.isUserRejection) {
        addToast({
          type: 'info',
          message: userMessage,
        });
      } else if (mintingError.isSecurityError) {
        addToast({
          type: 'error',
          message: userMessage,
          duration: 10000,
        });
      } else if (mintingError.isRetryable) {
        addToast({
          type: 'warning',
          message: userMessage,
          duration: 8000,
        });
      } else {
        addToast({
          type: 'error',
          message: userMessage,
        });
      }

      return {
        success: false,
        error: userMessage,
        errorCode: mintingError.code,
        incident: mintingError.incident,
      };
    } finally {
      // #349: the watchdog holds a timer + visibilitychange listener; every
      // exit path (success, recovered success, cancel, throw) must drop it.
      walletResponseWatchdogRef.current?.cancel();
      walletResponseWatchdogRef.current = null;
    }
  };

  return {
    handleMint,
    loadingStage,
    isPending,
    // The replacement-aware, chain-pinned watcher above is the sole receipt
    // authority. useNorosi intentionally performs no second receipt query.
    isConfirming: txLoading && pendingTxHash !== null,
    isConfirmed: transactionConfirmation !== null,
    // Terminal receipt result for the current mint cycle. The confirmation hash is
    // the replacement hash for a repriced transaction.
    txConfirmed: transactionConfirmation !== null,
    txConfirmedHash: transactionConfirmation?.transactionHash ?? null,
    transactionConfirmation,
    transactionFailure,
    transactionStatusUnknown,
    recheckTransactionStatus,
    error,
    isConnected,
    // Expose pending transaction hash for external tracking
    pendingTxHash,
    // Combined loading state: hook is busy if minting or transaction pending
    isBusy: isMintingRef.current || !!pendingTxHash,
  };
};
