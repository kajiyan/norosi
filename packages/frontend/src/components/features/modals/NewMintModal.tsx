'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useSelector } from 'react-redux';
import { useAccount } from 'wagmi';
import { useAppDispatch } from '@/lib/hooks';
import { useMintingLogic, useSiweAuth } from '@/hooks';
// Direct import (not via '@/hooks' barrel) so existing `jest.mock('@/hooks')`
// setups don't need to add this hook — see useTargetChainSwitch.
import { useTargetChainSwitch } from '@/hooks/useTargetChainSwitch';
import { getChainId } from '@/lib/chain/chainUtils';
import { useMapPreCapture, isMapCaptureFresh } from '@/hooks/useMapPreCapture';
import {
  selectGpsPosition,
  selectLocationFetchStatus,
  fetchCurrentLocation,
  requestMapCenter,
} from '@/lib/slices/sensorSlice';
import { insertMintedTokenForSession, selectSessionCutoffStatus } from '@/lib/slices/nftMapSlice';
import { isCutoffEnabled } from '@/lib/session/cutoffConfig';
import { insertSignal } from '@/lib/slices/signalSlice';
import { setMintAnimationActive } from '@/lib/slices/appSlice';
import { MintDialogContent } from '@/components/features/MintDialogContent';
import { RelayMintDialogContent } from '@/components/features/RelayMintDialogContent';
import type { GenkouyoushiHandle } from '@/components/features/Genkouyoushi';
import { RasterMapCapture } from '@/components/features/mint-animation/RasterMapCapture';
import { MintSuccessDialog, type MintAnimationData } from '@/components/features/MintSuccessDialog';
import { MintErrorDialog } from '@/components/features/MintErrorDialog';
import { calculateTokenId } from '@/hooks/useNorosi';
import { calculateH3Indices, tokenIdToGraphBytesHex } from '@/utils';
import type { Signal, Token } from '@/types';
import type { ProcessedToken } from '@/types/mapTypes';
import { tracker } from '@/lib/analytics';
import { parseClientFailure, type RetryableHttpClientFailure } from '@/lib/api/retryIssue';

interface NewMintModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Selected token/signal on the map — used as chain parent for Light posts */
  selectedToken?: ProcessedToken | null;
  /** Whether the selected parent token is within observable range */
  isParentInRange?: boolean;
  /**
   * Experiment #169 (condition A): force a temporary (Light) post even when the wallet
   * is briefly connected (covers the disconnect-effect delay). Defaults to false.
   */
  forceTemporaryPost?: boolean;
  /**
   * Experiment #169 (conditions A/B): ignore the selected parent so no chain reference
   * is recorded (basic mint / standalone Light). Defaults to false.
   */
  ignoreParent?: boolean;
}

/**
 * NewMintModal Component
 *
 * Orchestrates three separate dialogs:
 * 1. MintDialogContent - Main mint form
 * 2. MintSuccessDialog - Success video after minting
 * 3. MintErrorDialog - Error message on failure
 *
 * Only one dialog is shown at a time. The flow:
 * - Open mint dialog when isOpen=true
 * - On success: Close mint dialog -> Open success dialog
 * - On error: Close mint dialog -> Open error dialog
 * - When success/error dialog closes: Call parent onClose()
 */
/** 送信成功〜tx 確定の間保持する 1 件分の mint（事実の運搬役 + 成功ダイアログ用データ） */
interface PendingMint {
  token: Token;
  /** Original hash returned by the wallet; binds this payload to one receipt lifecycle. */
  submittedHash: `0x${string}`;
  /** 送信開始時の committed 世代 — 成功ダイアログ表示可否の照合に使う */
  uiEpoch: number;
  /** 送信時の座標・地図で確定済みの成功アニメーションデータ */
  animationData: MintAnimationData;
}

/** One component-local logical Light post. Never persisted or shared across tabs. */
interface PendingSignalPostAttempt {
  idempotencyKey: string;
  /** Frozen JSON bytes: an explicit retry must not rebuild from newer GPS/props. */
  bodyJson: string;
  animationData: MintAnimationData;
  analytics: {
    hasParent: boolean;
    parentType: 'signal' | 'nft' | null;
  };
  /** Existing logical-attempt token; account/parent drift cannot change frozen retries. */
  attemptToken: number;
  /** Guards Redux and analytics if a replay response is observed more than once. */
  factsApplied: boolean;
  /** Server-directed recovery metadata; the frozen key/body remain unchanged. */
  retryIssue: RetryableHttpClientFailure | null;
}

type SignalPostOutcome =
  | { ok: true; signal: Signal }
  | {
      ok: false;
      message: string;
      retryable: boolean;
      retryIssue: RetryableHttpClientFailure | null;
    };

const SIGNAL_POST_TIMEOUT_MS = 15_000;
const SIGNAL_POST_MAX_RETRY_AFTER_SECONDS = 3_600;
const SIGNAL_POST_FALLBACK_RETRY_AFTER_SECONDS = 60;
const SIGNAL_POST_RATE_LIMIT_MESSAGE =
  'Light posting is temporarily unavailable. Retry manually after the waiting period.';

export default function NewMintModal({
  isOpen,
  onClose,
  selectedToken,
  isParentInRange = false,
  forceTemporaryPost = false,
  ignoreParent = false,
}: NewMintModalProps) {
  // Dialog visibility states - only one should be true at a time
  const [showMintDialog, setShowMintDialog] = useState(false);
  const [showSuccessDialog, setShowSuccessDialog] = useState(false);
  const [showErrorDialog, setShowErrorDialog] = useState(false);

  // Form state
  const [text, setText] = useState('');
  const [mintError, setMintError] = useState<string>('');
  // AUTH_REQUIRED failures render a "Reconnect wallet" action in the error dialog.
  const [authErrorActive, setAuthErrorActive] = useState(false);
  const [isReauthenticating, setIsReauthenticating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Exact status/signature 429/503 metadata for one manual mint recovery.
  const [mintRetryIssue, setMintRetryIssue] = useState<RetryableHttpClientFailure | null>(null);
  // UI projection only. The pending attempt ref remains the retry authority;
  // keeping the issue in state guarantees a newer 429/503 is rendered even
  // when React batches a very fast isSubmitting=true→false transition.
  const [signalRetryIssue, setSignalRetryIssue] = useState<RetryableHttpClientFailure | null>(null);

  // iOS composition-safe mode (Genkouyoushi):
  // - hasDraftText: 変換中（未確定）テキストの有無。空欄から最初の語を変換している間も
  //   送信ボタンへ到達できるようにする（親の text は確定値のみ持つため）
  // - isPreparingSubmit: prepareSubmit() 待機中（最大 250ms）。この間のユーザー close 操作は
  //   遮断し、prepare 完了後に元の送信が 1 回だけ継続する
  const genkouyoushiRef = useRef<GenkouyoushiHandle | null>(null);
  const [hasDraftText, setHasDraftText] = useState(false);
  const [isPreparingSubmit, setIsPreparingSubmit] = useState(false);
  // 二重送信防止の同期ロック（state の isSubmitting は非同期のため）
  const submitLockRef = useRef(false);
  // submit attempt token（belt）: open/close 遷移の passive effect と close ハンドラで
  // 失効させる。一次防衛は下の submitEpochRef（committed な open/分岐/親参照の世代番号。
  // useLayoutEffect は commit と同期して走るため、isOpen=false の commit 後に
  // prepareSubmit() の解決が割り込んでも必ず新世代を観測できる）
  const submitAttemptRef = useRef(0);
  const showMintDialogRef = useRef(false);
  const submitEpochRef = useRef(0);
  const pendingSignalPostRef = useRef<PendingSignalPostAttempt | null>(null);
  // Separate from submitEpochRef: a wallet chain change invalidates a PRE-broadcast
  // on-chain submit (checked only in isStale), but must NOT advance submitEpochRef
  // — that ref (via pendingMint.uiEpoch) also gates the POST-broadcast success
  // dialog, and a chain change after the tx is sent does not change its outcome.
  const chainEpochRef = useRef(0);

  // Animation data for success dialog (preserved after pendingMint is cleared)
  const [animationData, setAnimationData] = useState<MintAnimationData | null>(null);

  // Redux state
  const dispatch = useAppDispatch();
  const sessionCutoffStatus = useSelector(selectSessionCutoffStatus);
  const gpsPosition = useSelector(selectGpsPosition);
  const locationFetchStatus = useSelector(selectLocationFetchStatus);

  // Pre-capture map texture while user types (ready before success dialog opens)
  const {
    mapDataUrl,
    capturePosition: mapCapturePosition,
    isCapturing: isCapturingMap,
    handleCaptured: handleMapCaptured,
    handleError: handleMapError,
  } = useMapPreCapture(showMintDialog, gpsPosition);

  // Wallet and auth
  const { address, isConnected, chainId } = useAccount();
  const { isAuthenticated, authenticate, retryIssue: authRetryIssue } = useSiweAuth();
  // Wrong-network recovery for the on-chain submit button (single supported chain).
  const { onSwitchNetwork, isSwitching } = useTargetChainSwitch();

  // Minting logic - txConfirmed tracks pendingTxHash and resets properly between mints
  const {
    handleMint: executeMint,
    loadingStage,
    transactionConfirmation,
    transactionFailure,
    transactionStatusUnknown,
    recheckTransactionStatus,
  } = useMintingLogic({ type: 'basic' });

  const isSignalParent = selectedToken?.id.startsWith('sig_') ?? false;
  // Experiment #169: in A/B treat the parent as absent; in A force a temporary post.
  const effectiveSignalParent = ignoreParent ? false : isSignalParent;
  const effectiveParentInRange = ignoreParent ? false : isParentInRange;
  // Single source of truth for on-chain vs off-chain, matching the actual submit
  // branch in handleSubmit. NOTE: a signal parent that is OUT of range still mints
  // ON-CHAIN, so this must not collapse to "a signal parent exists" (the retired
  // willPostEphemeral did, which would have skipped the wrong-network guard here).
  const isOnChainSubmit =
    !forceTemporaryPost && isConnected && !(effectiveSignalParent && effectiveParentInRange);
  // Equivalent to the previous `willPostEphemeral && effectiveParentInRange` form:
  // under effectiveParentInRange=true, !isOnChainSubmit === willPostEphemeral.
  const isChainMode = !!selectedToken && !isOnChainSubmit && effectiveParentInRange;

  // Wrong-network state (fail-closed: an unknown/undefined chainId counts as
  // wrong so we never let an on-chain submit proceed on an unverifiable chain).
  // `|| isSwitching` keeps the button on "Switch network" through the brief
  // window where chainId already updated but the mutation has not settled.
  const targetChainId = getChainId();
  const requiresNetworkSwitch = isConnected && chainId !== targetChainId;
  const showSwitchNetwork = isOnChainSubmit && (requiresNetworkSwitch || isSwitching);

  // 確認待ちの送信 1 件分。token / uiEpoch / animationData を送信成功時に一括で確定する。
  // receipt 処理は現在の gpsPosition を参照しない — 確認待ち中に AR で移動しても
  // アニメーションは送信時（= payload / token と同一）の座標・地図を使い、GPS が
  // 一時的に null でも事実の記録（mint_confirmed / Redux insert）を取りこぼさない
  const [pendingMint, setPendingMint] = useState<PendingMint | null>(null);

  // Track if component is still mounted to prevent memory leaks
  // This is necessary because useWaitForTransactionReceipt continues polling
  // even after component unmount
  const mountedRef = useRef(true);

  // Analytics: track tx hash and submit start time for mint_confirmed / submit_latency
  const txHashRef = useRef<string>('');
  const mintStartRef = useRef<number>(0);

  // AbortController for cancelling in-flight API requests when dialog closes
  const abortControllerRef = useRef<AbortController | null>(null);

  // Cleanup on unmount - mark component as unmounted and abort any pending requests
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  // 送信可否の committed 世代番号。payload の分岐・参照先を決める入力が commit される
  // たびに進める: isOpen（外部 close）/ isChainMode（Mint↔Relay のコンテンツ差替）/
  // selectedToken?.id（親の参照先 — 同一モードのまま sig_1→sig_2 に差し替わっても
  // stale な親で送信しない。オブジェクト identity は再レンダーで誤爆するため id のみ）/
  // isParentInRange・ignoreParent・forceTemporaryPost・isConnected（parent 付与と
  // mint/temporary の分岐入力）/ address（アカウント切替 — isConnected のまま
  // 別アカウントに変わると署名者・owner が click 時 closure と食い違う）。
  // 本文と GPS 座標は対象外（内容は prepareSubmit / クリック時点の値が正）。
  // layout effect は commit と同期し、concurrent render の破棄には反応しない。
  useLayoutEffect(() => {
    submitEpochRef.current += 1;
    // Keep the logical modal ownership ref commit-synchronous. Signal retries
    // intentionally ignore wallet/parent drift after their body is frozen, but
    // an external isOpen=false commit must invalidate them immediately.
    showMintDialogRef.current = isOpen;
  }, [
    isOpen,
    isChainMode,
    selectedToken?.id,
    isParentInRange,
    ignoreParent,
    forceTemporaryPost,
    isConnected,
    address,
  ]);

  // On-chain-only chain epoch (see chainEpochRef above). Undefined for off-chain
  // Light posts so a wallet chain change never invalidates them.
  const onChainAccountChainId = isOnChainSubmit ? chainId : undefined;
  useLayoutEffect(() => {
    chainEpochRef.current += 1;
  }, [onChainAccountChainId]);

  // Check if user can submit (mint or temporary post)
  // Authentication is handled at mint time, not here
  // hasDraftText: iOS で変換中（親 text 未反映）でもボタンを有効化。
  // 実際の本文は handleSubmit の prepareSubmit() 解決値で再検証する。
  // Issue #323 Phase 2: block ONLY the on-chain mint path until the session cutoff is ready
  // (stg). Light (signal) posts are cutoff-independent — never gate them, so posting keeps
  // working during a config outage. isOnChainSubmit is the same branch handleSubmit takes.
  const sessionReadyForSubmit =
    !isCutoffEnabled() || !isOnChainSubmit || sessionCutoffStatus === 'ready';

  const canSubmit =
    gpsPosition !== null &&
    // 直近の fetchCurrentLocation が成功していることが必須（thunk 専有の
    // lifecycle state）。idle/pending/failed はすべて送信不可 — AR パスの
    // setGpsError / updateGpsPosition ではこの状態は変化しないため、
    // timeout 後に AR のエラーや watchPosition 成功が挟まっても stale 座標で
    // 送信可能に戻ることはない。Retry 成功（fulfilled）でのみ有効化される
    locationFetchStatus === 'succeeded' &&
    (text.length >= 1 || hasDraftText) &&
    !isSubmitting &&
    !isPreparingSubmit &&
    sessionReadyForSubmit;

  // Sync isOpen prop with internal mint dialog state
  useEffect(() => {
    // open/close 遷移で attempt token を失効（belt — 一次防衛は submitEpochRef の
    // committed 世代照合。この passive effect は commit 後に走るため単独では不十分）
    submitAttemptRef.current += 1;
    // A modal transition starts/ends a logical Light-post interaction. Keeping
    // retries across reloads, tabs, or a new open would require broader state and
    // is intentionally outside PR1B-SIGNAL.
    pendingSignalPostRef.current = null;
    setSignalRetryIssue(null);
    setMintRetryIssue(null);
    if (isOpen) {
      showMintDialogRef.current = true;
      setShowMintDialog(true);
      setShowSuccessDialog(false);
      setShowErrorDialog(false);
      setMintError('');
      setAuthErrorActive(false);
      setText('');
      setIsSubmitting(false);
      setHasDraftText(false);
      setIsPreparingSubmit(false);
      submitLockRef.current = false;
    } else {
      showMintDialogRef.current = false;
      setShowMintDialog(false);
      // 注意: pendingMint はここで破棄しない — 送信済み tx が後から確定した場合、
      // mint_confirmed analytics / Redux insert という「事実の記録」は行う必要がある。
      // 成功ダイアログの抑制は receipt effect の uiEpoch 照合が担う
    }
  }, [isOpen]);

  // Fetch location and animate map on every dialog open
  useEffect(() => {
    if (showMintDialog) {
      dispatch(fetchCurrentLocation());
      dispatch(requestMapCenter());
    }
  }, [showMintDialog, dispatch]);

  // Monitor transaction confirmation - show success dialog when confirmed
  // Uses txConfirmed (not isConfirmed from useNorosi) to avoid stale state between mints
  useEffect(() => {
    if (
      transactionConfirmation &&
      pendingMint &&
      transactionConfirmation.originalHash === pendingMint.submittedHash
    ) {
      // Guard against state updates after component unmount
      // This prevents React memory leak warnings
      if (!mountedRef.current) return;

      const { token, uiEpoch, animationData: mintAnimation } = pendingMint;
      const finalTransactionHash = transactionConfirmation.transactionHash;
      txHashRef.current = finalTransactionHash;

      // ---- 事実の記録: tx はオンチェーンで確定済み。モーダルの文脈（外部 close /
      // 切替 / 再オープン）に関わらず必ず行う。現在の gpsPosition には依存しない —
      // txConfirmed は一度しか通知されないため、GPS が一時的に null の瞬間に
      // 取りこぼすと再処理されない ----
      const mintLatency = mintStartRef.current
        ? Math.round((performance.now() - mintStartRef.current) / 100) / 10
        : 0;
      tracker.track('mint_confirmed', {
        mint_type: 'new',
        token_id: token.id,
        tx_hash: finalTransactionHash,
        mint_latency_sec: mintLatency,
        color_index: parseInt(token.colorIndex, 10),
        tree_id: token.treeId ?? '0',
        generation: parseInt(token.generation ?? '0', 10),
      });
      dispatch(
        insertMintedTokenForSession({
          ...token,
          transactionHash: finalTransactionHash,
        }),
      );
      setIsSubmitting(false);
      setPendingMint(null);

      // ---- UI（成功ダイアログ）: 送信時のモーダル文脈が生きている場合のみ ----
      // submitEpochRef は外部 close・親/アカウント切替・再オープンの commit ごとに
      // layout effect で進む。layout effect は passive のこの effect より必ず先に
      // 走るため、close と receipt が同じ commit に入っても確実に不一致になる
      // （effect 間の stale closure に依存しない）。アニメーションは送信時に確定した
      // データを使う（receipt 時の現在地・現在の地図キャプチャは参照しない）
      if (uiEpoch !== submitEpochRef.current || !showMintDialogRef.current) {
        return;
      }
      setAnimationData(mintAnimation);
      setShowMintDialog(false);
      setShowSuccessDialog(true);
    }
  }, [transactionConfirmation, pendingMint, dispatch]);

  // A mined revert, wallet cancellation, or different-content replacement is a
  // definitive non-mint. Clear only the modal's pending facts; useMintingLogic has
  // already released its transaction lock exactly once for the matching hash.
  useEffect(() => {
    if (
      !transactionFailure ||
      !pendingMint ||
      transactionFailure.originalHash !== pendingMint.submittedHash
    ) {
      return;
    }

    const { uiEpoch } = pendingMint;
    setPendingMint(null);
    setIsSubmitting(false);

    // Preserve terminal truth even after the original modal context was closed, but
    // never reopen stale UI for a different wallet/parent/modal generation.
    if (uiEpoch !== submitEpochRef.current || !showMintDialogRef.current) return;

    setShowMintDialog(false);
    setMintError(transactionFailure.message);
    setAuthErrorActive(false);
    setMintRetryIssue(null);
    setShowErrorDialog(true);
  }, [transactionFailure, pendingMint]);

  // Create a token object from mint data for Redux
  const createTokenFromMintData = useCallback(
    (
      latitude: number,
      longitude: number,
      elevation: number,
      colorIndex: number,
      message: string,
      h3Values: { h3r6: string; h3r8: string; h3r10: string; h3r12: string },
    ): Token => {
      const tokenId = calculateTokenId(latitude, longitude);
      // Convert tokenId to The Graph's Bytes hex format for consistent ID across local and Subgraph data
      const tokenIdHex = tokenIdToGraphBytesHex(tokenId);

      // Determine quadrant
      let quadrant = 0;
      if (latitude < 0 && longitude >= 0) quadrant = 1;
      else if (latitude >= 0 && longitude < 0) quadrant = 2;
      else if (latitude < 0 && longitude < 0) quadrant = 3;

      // Scale coordinates to contract format (millionths of a degree)
      const latitudeScaled = Math.round(latitude * 1e6);
      const longitudeScaled = Math.round(longitude * 1e6);
      const elevationScaled = Math.round(elevation * 1e4);

      return {
        id: tokenIdHex,
        tokenId: tokenId.toString(),
        owner: {
          id: address!.toLowerCase(),
          address: address!.toLowerCase(),
        },
        latitude: latitudeScaled.toString(),
        longitude: longitudeScaled.toString(),
        elevation: elevationScaled.toString(),
        quadrant,
        colorIndex: colorIndex.toString(),
        // These will be updated when subgraph syncs
        treeId: '0',
        generation: '0',
        tree: {
          id: '0x00',
          treeId: '0',
          maxGeneration: '0', // New tree starts at generation 0
          totalTokens: '0',
        },
        treeIndex: '0',
        h3r6: h3Values.h3r6,
        h3r8: h3Values.h3r8,
        h3r10: h3Values.h3r10,
        h3r12: h3Values.h3r12,
        message,
        refCount: '0',
        totalDistance: '0',
        maxChildDistance: '0',
        referringTo: [],
        referredBy: [],
        createdAt: Math.floor(Date.now() / 1000).toString(),
        blockNumber: '0', // Will be updated by subgraph
        transactionHash: '', // Will be updated by subgraph
      };
    },
    [address],
  );

  const requestSignalPost = async (
    attempt: PendingSignalPostAttempt,
  ): Promise<SignalPostOutcome> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), SIGNAL_POST_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetch('/api/signals', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': attempt.idempotencyKey,
          },
          body: attempt.bodyJson,
          signal: controller.signal,
        });
      } catch {
        return {
          ok: false,
          retryable: true,
          retryIssue: null,
          message: 'Connection interrupted. Retry to confirm whether the Light was posted.',
        };
      }

      if (!response.ok) {
        if (response.status === 429 || response.status === 503) {
          const failure = await parseClientFailure(response, {
            fallbackMessage: SIGNAL_POST_RATE_LIMIT_MESSAGE,
            maxRetryAfterSeconds: SIGNAL_POST_MAX_RETRY_AFTER_SECONDS,
            fallbackRetryAfterSeconds: SIGNAL_POST_FALLBACK_RETRY_AFTER_SECONDS,
          });
          if (!failure.requiresManualRetry) {
            return {
              ok: false,
              retryable: true,
              retryIssue: null,
              message: SIGNAL_POST_RATE_LIMIT_MESSAGE,
            };
          }
          return {
            ok: false,
            retryable: true,
            retryIssue: failure,
            message: failure.message,
          };
        }

        const errorData = (await response.json().catch(() => null)) as unknown;
        const serverMessage =
          errorData !== null && typeof errorData === 'object'
            ? ((errorData as { message?: unknown; error?: unknown }).message ??
              (errorData as { message?: unknown; error?: unknown }).error)
            : undefined;
        return {
          ok: false,
          retryable: response.status === 408 || response.status >= 500,
          retryIssue: null,
          message: typeof serverMessage === 'string' ? serverMessage : 'Failed to post signal',
        };
      }

      try {
        const value = (await response.json()) as Partial<Signal> | null;
        if (
          !value ||
          typeof value.signalId !== 'string' ||
          typeof value.h3r8 !== 'string' ||
          typeof value.expiresAt !== 'number'
        ) {
          throw new Error('Invalid signal response');
        }
        return { ok: true, signal: value as Signal };
      } catch {
        // A 2xx body that cannot be read is ambiguous: DynamoDB may already have
        // committed. The only safe recovery is an explicit same-key retry.
        return {
          ok: false,
          retryable: true,
          retryIssue: null,
          message: 'The post result could not be confirmed. Retry to check the same Light.',
        };
      }
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const isSignalAttemptAbandoned = (attempt: PendingSignalPostAttempt): boolean =>
    attempt.attemptToken !== submitAttemptRef.current || !showMintDialogRef.current;

  const sendSignalAttempt = async (attempt: PendingSignalPostAttempt): Promise<void> => {
    const outcome = await requestSignalPost(attempt);

    if (outcome.ok) {
      if (!mountedRef.current) return;

      // A replay response can be the first success the browser observed. Apply
      // local facts once per logical attempt; the replay header is not authority.
      if (!attempt.factsApplied) {
        attempt.factsApplied = true;
        dispatch(insertSignal(outcome.signal));
        try {
          tracker.track('signal_posted', {
            has_parent: attempt.analytics.hasParent,
            parent_type: attempt.analytics.parentType,
          });
        } catch {
          // Analytics must never turn a committed Signal into a retryable post.
        }
      }

      if (pendingSignalPostRef.current === attempt) {
        pendingSignalPostRef.current = null;
        setSignalRetryIssue(null);
      }

      // Facts above survive a late response; stale modal UI does not reopen.
      if (isSignalAttemptAbandoned(attempt)) return;
      setAnimationData(attempt.animationData);
      setShowErrorDialog(false);
      setMintError('');
      setMintRetryIssue(null);
      setShowMintDialog(false);
      setShowSuccessDialog(true);
      return;
    }

    if (!mountedRef.current) {
      return;
    }
    if (isSignalAttemptAbandoned(attempt)) {
      if (pendingSignalPostRef.current === attempt) {
        pendingSignalPostRef.current = null;
        setSignalRetryIssue(null);
      }
      return;
    }
    if (pendingSignalPostRef.current !== attempt) return;

    attempt.retryIssue = outcome.retryIssue;
    setSignalRetryIssue(outcome.retryIssue);
    if (!outcome.retryable) {
      pendingSignalPostRef.current = null;
    }
    setShowMintDialog(false);
    setMintError(outcome.message);
    setMintRetryIssue(null);
    setShowErrorDialog(true);
  };

  // Handle temporary post for non-connected users.
  // The UUID and serialized body live only for this modal's logical attempt.
  const handleTemporaryPost = async (committed: string, isStale: () => boolean) => {
    if (!gpsPosition) return;

    const attemptToken = submitAttemptRef.current;
    setIsSubmitting(true);
    try {
      const isSignalParentLocal = selectedToken?.id.startsWith('sig_') ?? false;
      const requestBody: Record<string, unknown> = {
        latitude: gpsPosition.latitude,
        longitude: gpsPosition.longitude,
        message: committed,
      };

      if (!ignoreParent && selectedToken && isParentInRange) {
        requestBody.parentId = selectedToken.id;
        requestBody.parentType = isSignalParentLocal ? 'signal' : 'nft';
        if (isSignalParentLocal) {
          requestBody.parentH3r8 = selectedToken.h3r8;
        }
      }

      // Freeze every retry-relevant value immediately before the first POST.
      if (isStale()) return;
      const hasParent = !ignoreParent && !!selectedToken && isParentInRange;
      const attempt: PendingSignalPostAttempt = {
        idempotencyKey: crypto.randomUUID(),
        bodyJson: JSON.stringify(requestBody),
        animationData: {
          latitude: gpsPosition.latitude,
          longitude: gpsPosition.longitude,
          colorIndex: 13,
          message: committed,
          mapDataUrl:
            mapDataUrl && isMapCaptureFresh(mapCapturePosition, gpsPosition)
              ? mapDataUrl
              : undefined,
        },
        analytics: {
          hasParent,
          parentType: hasParent ? (isSignalParentLocal ? 'signal' : 'nft') : null,
        },
        attemptToken,
        factsApplied: false,
        retryIssue: null,
      };
      pendingSignalPostRef.current = attempt;
      setSignalRetryIssue(null);
      await sendSignalAttempt(attempt);
    } finally {
      // A close/reopen may already own isSubmitting; never let an old attempt
      // overwrite the new modal generation's state.
      if (mountedRef.current && submitAttemptRef.current === attemptToken) {
        setIsSubmitting(false);
      }
    }
  };

  const handleSignalRetry = async () => {
    const attempt = pendingSignalPostRef.current;
    if (!attempt || isSignalAttemptAbandoned(attempt) || submitLockRef.current) return;
    if (attempt.retryIssue && Date.now() < attempt.retryIssue.retry.retryAtClientMs) return;

    const attemptToken = submitAttemptRef.current;
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      await sendSignalAttempt(attempt);
    } finally {
      // A close/reopen increments submitAttemptRef synchronously/passively before
      // a new submit; an older retry must not unlock that newer request.
      if (submitAttemptRef.current === attemptToken) {
        submitLockRef.current = false;
        if (mountedRef.current) {
          setIsSubmitting(false);
        }
      }
    }
  };

  // Handle on-chain minting for connected users
  // committed: prepareSubmit() で確定した本文（閉包の stale な text は使わない）
  // isStale: 送信コンテキスト失効判定（handleSubmit の epoch/attempt/dialog closure）
  // epochAtSubmit: 送信開始時の committed 世代。receipt effect の成功ダイアログ許可判定に使う
  const handleMint = async (committed: string, isStale: () => boolean, epochAtSubmit: number) => {
    if (!gpsPosition || !address) return;

    mintStartRef.current = performance.now();
    setIsSubmitting(true);
    setAuthErrorActive(false);
    setMintRetryIssue(null);

    // Authenticate if not already authenticated (triggers MetaMask signature)
    if (!isAuthenticated) {
      const authSuccess = await authenticate();

      // Guard against state updates after component unmount
      if (!mountedRef.current) return;

      // 認証待機中（ウォレット操作）にアカウント・親・ダイアログ状態が変わったら中止
      if (isStale()) {
        setIsSubmitting(false);
        return;
      }

      if (!authSuccess) {
        setIsSubmitting(false);
        setMintError('Authentication failed. Please try again.');
        // Keep the recovery action stable even if AuthProvider consumes its
        // transient 429/503 metadata when an explicit retry begins.
        setAuthErrorActive(true);
        setShowMintDialog(false);
        setShowErrorDialog(true);
        return;
      }
    }

    try {
      const h3Values = calculateH3Indices(gpsPosition.latitude, gpsPosition.longitude);

      // Abort previous request if any (prevents race condition on double-click)
      abortControllerRef.current?.abort();
      abortControllerRef.current = new AbortController();

      // 署名 API という外部副作用の直前に再検証（以降の境界は executeMint 内で
      // isStale を使って検証される）
      if (isStale()) {
        setIsSubmitting(false);
        return;
      }

      const result = await executeMint(
        {
          text: committed,
          latitude: gpsPosition.latitude,
          longitude: gpsPosition.longitude,
        },
        abortControllerRef.current.signal,
        () => !isStale(),
      );

      // Guard against state updates after component unmount
      if (!mountedRef.current) return;

      // Handle cancelled requests (user closed dialog during API call)
      if (result?.cancelled) {
        setIsSubmitting(false);
        return;
      }

      if (result?.success && result?.hash) {
        // Analytics: store tx hash for mint_confirmed event
        txHashRef.current = result.hash;

        // Analytics: submit_latency = time from commit (button click → mintStartRef)
        // to the transaction being broadcast. Distinct from mint_confirmed's
        // mint_latency_sec, which measures all the way to on-chain confirmation.
        tracker.track('submit_latency', {
          duration_sec: mintStartRef.current
            ? Math.round((performance.now() - mintStartRef.current) / 100) / 10
            : 0,
          mint_type: 'new',
        });

        // Transaction submitted to network, waiting for confirmation
        // Create token object but DON'T insert to Redux yet - wait for confirmation
        const token = createTokenFromMintData(
          gpsPosition.latitude,
          gpsPosition.longitude,
          result.computedElevation?.value ?? 0,
          result.computedColorIndex?.id ?? 0,
          committed,
          h3Values,
        );

        // tx は送信済み = pendingMint（事実の運搬役）は失効の有無に関わらずセットする。
        // 確定時の analytics / Redux insert は receipt effect が常に行い、成功ダイアログ
        // だけを uiEpoch 照合で抑制する。アニメーションデータは「送信時」の座標・地図で
        // ここで確定させる（mint 本体 / token / 事前キャプチャ地図と同一の座標系。
        // 確認待ち中に AR で移動しても receipt 時の現在地は使わない）
        setPendingMint({
          token,
          submittedHash: result.hash,
          uiEpoch: epochAtSubmit,
          animationData: {
            latitude: gpsPosition.latitude,
            longitude: gpsPosition.longitude,
            colorIndex: result.computedColorIndex?.id ?? 0,
            message: committed,
            // 事前キャプチャは「取得時座標が送信座標の近傍」の場合だけ使う。
            // 入力中に移動していたら渡さない — MintAnimationScene が送信座標で
            // 再取得する（地図中心 A / 煙・空 B の不整合を防ぐ）
            mapDataUrl:
              mapDataUrl && isMapCaptureFresh(mapCapturePosition, gpsPosition)
                ? mapDataUrl
                : undefined,
          },
        });

        // Keep dialog open showing "Confirming..." state
        // Don't show success dialog yet - wait for useEffect to detect isConfirmed
      } else if (result && !result.success) {
        // 失効済み（外部 close 等）ならエラーダイアログは出さない
        if (isStale()) {
          setIsSubmitting(false);
          return;
        }
        // Exact status/signature 429/503: preserve the draft, show the shared countdown, and
        // let the user return to the form after the deadline. The recovery action performs no
        // network request; a later explicit Mint press is the only retry.
        if (result.retryIssue) {
          setShowMintDialog(false);
          setMintError(result.error || result.retryIssue.message);
          setAuthErrorActive(false);
          setMintRetryIssue(result.retryIssue);
          setShowErrorDialog(true);
          setIsSubmitting(false);
          return;
        }
        // Other AUTH_UNAVAILABLE failures (offline/unclassified 5xx) retain the existing
        // hold behavior: leave the form and draft visible for a later explicit submit.
        if (result.errorCode === 'AUTH_UNAVAILABLE') {
          setIsSubmitting(false);
          return;
        }
        // Close mint dialog, open error dialog
        setShowMintDialog(false);
        setMintError(result?.error || 'An unknown error occurred');
        setAuthErrorActive(result?.errorCode === 'AUTH_REQUIRED');
        setMintRetryIssue(null);
        setShowErrorDialog(true);
        setIsSubmitting(false);
      }
    } catch (error) {
      // Guard against state updates after component unmount
      if (!mountedRef.current) return;
      // 失効済み（外部 close 等）ならエラーダイアログは出さない
      if (isStale()) {
        setIsSubmitting(false);
        return;
      }

      // Close mint dialog, open error dialog
      setShowMintDialog(false);
      setMintError(error instanceof Error ? error.message : 'Mint failed');
      setAuthErrorActive(false);
      setMintRetryIssue(null);
      setShowErrorDialog(true);
      setIsSubmitting(false);
    }
    // Note: Don't set isSubmitting to false here when waiting for confirmation
    // The useEffect that monitors isConfirmed will reset it
  };

  // Submit handler: routes to mint or temporary post
  // When parent is a signal AND in range, post ephemeral (chain mode)
  // to prevent on-chain NFT → ephemeral signal reference (graph breaks on expiry).
  // Out of range: ignore signal parent, proceed with normal NFT mint.
  // Note: isSignalParent / isOnChainSubmit / isChainMode are now defined
  // near the hooks (above) so the popup-wallet guard can reuse them — Issue #100.
  const handleSubmit = async () => {
    // Fail-closed final guard (independent of the button's UI branching): never
    // start an on-chain submit on the wrong / unverifiable network. Off-chain
    // Light posts (isOnChainSubmit=false) are unaffected — no !isConnected check
    // here because an unconnected NewMintModal legitimately falls back to Light.
    if (isOnChainSubmit && (requiresNetworkSwitch || isSwitching)) return;
    // Issue #323 Phase 2: block the on-chain path until the cutoff is ready (stg). Light posts
    // pass (sessionReadyForSubmit is true whenever !isOnChainSubmit).
    if (!sessionReadyForSubmit) return;
    // 前提条件はここ（prepare より前）で確認し、prepare 後の early return を最小化する
    if (submitLockRef.current || !gpsPosition) return;
    submitLockRef.current = true; // 同期ロック（二重タップ防止 — state では間に合わない）
    setIsPreparingSubmit(true);
    const attempt = ++submitAttemptRef.current;

    // 送信開始時点の committed 世代（payload を決める入力の layout effect が進める）。
    // uiEpoch は成功ダイアログ（broadcast 後）の gate に使うため chain epoch を混ぜない。
    const uiEpochAtSubmit = submitEpochRef.current;
    const chainEpochAtSubmit = chainEpochRef.current;
    // 送信コンテキストの失効判定。prepare 直後だけでなく、認証・署名 API・ウォレット署名
    // などの各非同期境界の後と外部副作用の直前でも再検証する（外部 close /
    // Mint↔Relay 差替 / 親・アカウント切替 / on-chain 時のチェーン切替対策）。世代番号は
    // layout effect（= commit と同期）で進むため、close の commit 直後に resolve が
    // 割り込んでも確実に不一致になる。注意: Genkouyoushi ハンドルの同一性比較は使わない —
    // handle は再レンダーで再生成され得るため、isPreparingSubmit の再レンダーだけで
    // 正常送信まで中止してしまう（レビュー指摘の回帰）。chain epoch は PRE-broadcast の
    // 失効だけに効かせ、broadcast 後（handleMint 内の uiEpoch gate）には波及させない。
    const isStale = () =>
      uiEpochAtSubmit !== submitEpochRef.current ||
      (isOnChainSubmit && chainEpochAtSubmit !== chainEpochRef.current) ||
      attempt !== submitAttemptRef.current ||
      !showMintDialogRef.current;

    try {
      // iOS composition-safe mode: 変換中なら blur → 終了標識 + 静穏を待って確定本文を得る
      // （最大 250ms。非 iOS では現在値を即 resolve = 挙動同一）
      const committed = (await genkouyoushiRef.current?.prepareSubmit()) ?? text;

      if (!mountedRef.current) return;
      if (isStale()) return;
      // 変換キャンセル等で空になった場合は送信しない（ボタンは disabled に戻る）
      if (committed.length < 1) return;

      // #169: forceTemporaryPost (A) → always temporary; ignoreParent (A/B) → no chaining.
      // isOnChainSubmit は上のフックで実分岐と同一定義（signal parent 範囲外も on-chain）。
      if (isOnChainSubmit) {
        await handleMint(committed, isStale, uiEpochAtSubmit);
      } else {
        await handleTemporaryPost(committed, isStale);
      }
    } finally {
      // Only this generation may release its lock/state. A close→reopen can start
      // another submit while an older network request is still settling.
      if (attempt === submitAttemptRef.current) {
        submitLockRef.current = false;
        if (mountedRef.current) {
          setIsPreparingSubmit(false);
        }
      }
    }
  };

  const handleMintDialogClose = () => {
    // prepare 待機中（isPreparingSubmit）もユーザー close は遮断 —
    // Dialog は閉じず、prepare 完了後に元の送信が 1 回だけ継続する
    if (!isSubmitting && !isPreparingSubmit) {
      // Abort any in-flight API requests
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;

      submitAttemptRef.current += 1; // close 遷移で attempt を同期的に失効
      showMintDialogRef.current = false;
      setShowMintDialog(false);
      setText('');
      setHasDraftText(false);
      setPendingMint(null);
      pendingSignalPostRef.current = null;
      setSignalRetryIssue(null);
      setMintRetryIssue(null);
      onClose();
    }
  };

  const handleSuccessDialogClose = () => {
    // Explicitly clear mintAnimationActive to ensure ARView resumes
    // (belt-and-suspenders: MintSuccessDialog useEffect cleanup also dispatches this)
    dispatch(setMintAnimationActive(false));
    setShowSuccessDialog(false);
    setText('');
    setAnimationData(null);
    onClose();
  };

  // Re-authenticate explicitly; on success close the error dialog so the user can
  // retry the mint (no silent auto-retry). On failure the same recovery action stays
  // available, while AuthProvider supplies countdown metadata when applicable.
  const handleReauth = async () => {
    if (
      authRateRecoveryActive &&
      authRetryIssue &&
      Date.now() < authRetryIssue.retry.retryAtClientMs
    ) {
      return;
    }
    setIsReauthenticating(true);
    // Snapshot both fences before awaiting the wallet request:
    // - submitAttemptRef: bumped on open/close transitions + close handlers (dismissal).
    // - submitEpochRef: bumped on account (address) / parent-token / mint-mode /
    //   connection changes (the committed submit generation).
    // A change in either means the modal was dismissed or its context moved on, so a
    // late-resolving re-auth must NOT force a stale form back open (e.g. re-auth for
    // wallet A completing after the user switched to wallet B).
    const attemptAtStart = submitAttemptRef.current;
    const epochAtStart = submitEpochRef.current;
    try {
      const ok = await authenticate();
      if (!mountedRef.current) return;
      if (submitAttemptRef.current !== attemptAtStart || submitEpochRef.current !== epochAtStart) {
        return;
      }
      if (ok) {
        setShowErrorDialog(false);
        setMintError('');
        setAuthErrorActive(false);
        setMintRetryIssue(null);
        // Re-show the mint form so the user can retry. The form (isOpen={showMintDialog})
        // was hidden when the error dialog opened, and the [isOpen] open-sync effect will
        // NOT re-run (isOpen is unchanged), so without this the modal goes blank.
        showMintDialogRef.current = true;
        setShowMintDialog(true);
      }
    } finally {
      if (mountedRef.current) setIsReauthenticating(false);
    }
  };

  const handleMintRecovery = () => {
    if (!mintRetryIssue || Date.now() < mintRetryIssue.retry.retryAtClientMs) return;
    setShowErrorDialog(false);
    setMintError('');
    setMintRetryIssue(null);
    showMintDialogRef.current = true;
    setShowMintDialog(true);
  };

  const handleErrorDialogClose = () => {
    // Synchronously invalidate any in-flight re-auth attempt (matches
    // handleMintDialogClose). handleReauth gates its re-show on submitAttemptRef;
    // the passive [isOpen] effect fires too late to be the sole guard, so a
    // late-resolving authenticate() could otherwise reopen a just-dismissed form.
    submitAttemptRef.current += 1;
    pendingSignalPostRef.current = null;
    setSignalRetryIssue(null);
    setMintRetryIssue(null);
    submitLockRef.current = false;
    setIsSubmitting(false);
    setShowErrorDialog(false);
    setMintError('');
    setAuthErrorActive(false);
    onClose();
  };

  // Determine actual submitting state considering loadingStage.
  // isPreparingSubmit（prepare 待機 ≤250ms）中も Cancel/Close/backdrop/Escape/textarea を保護する
  const actualIsSubmitting = isPreparingSubmit || isSubmitting || loadingStage !== 'idle';
  const retryableSignalAttempt = showErrorDialog ? pendingSignalPostRef.current : null;
  const mintRecoveryActive = showErrorDialog && !authErrorActive && mintRetryIssue !== null;
  // authErrorActive is the stable classification; Provider metadata only decorates
  // that action with a server-directed countdown and may disappear during retry.
  const authRateRecoveryActive =
    showErrorDialog &&
    authErrorActive &&
    !isAuthenticated &&
    mintRetryIssue === null &&
    retryableSignalAttempt === null &&
    authRetryIssue !== null;
  const visibleRetryIssue = authRateRecoveryActive
    ? authRetryIssue
    : mintRecoveryActive
      ? mintRetryIssue
      : retryableSignalAttempt
        ? signalRetryIssue
        : null;

  return (
    <>
      {/* Mint Form Dialog — RelayMintDialogContent for chain mode, MintDialogContent otherwise */}
      {isChainMode ? (
        <RelayMintDialogContent
          isOpen={showMintDialog}
          onClose={handleMintDialogClose}
          text={text}
          onTextChange={setText}
          onSubmit={handleSubmit}
          canSubmit={canSubmit}
          isSubmitting={actualIsSubmitting}
          refTokenId={selectedToken?.tokenId ?? selectedToken?.id ?? ''}
          parentColorIndex={selectedToken?.numericColorIndex ?? 13}
          newColorIndex={13}
          parentRefCount={parseInt(selectedToken?.refCount || '0', 10)}
          isOnChain={false}
          submitLabel="Light to Relay"
          genkouyoushiRef={genkouyoushiRef}
          onDraftStateChange={setHasDraftText}
          showSwitchNetwork={showSwitchNetwork}
          onSwitchNetwork={onSwitchNetwork}
          isSwitching={isSwitching}
          transactionStatusMessage={transactionStatusUnknown?.message}
          onRecheckTransaction={
            transactionStatusUnknown ? () => void recheckTransactionStatus() : undefined
          }
        />
      ) : (
        <MintDialogContent
          isOpen={showMintDialog}
          onClose={handleMintDialogClose}
          text={text}
          onTextChange={setText}
          onSubmit={handleSubmit}
          canSubmit={canSubmit}
          isSubmitting={actualIsSubmitting}
          isWalletConnected={!forceTemporaryPost && isConnected}
          genkouyoushiRef={genkouyoushiRef}
          onDraftStateChange={setHasDraftText}
          showSwitchNetwork={showSwitchNetwork}
          onSwitchNetwork={onSwitchNetwork}
          isSwitching={isSwitching}
          transactionStatusMessage={transactionStatusUnknown?.message}
          onRecheckTransaction={
            transactionStatusUnknown ? () => void recheckTransactionStatus() : undefined
          }
        />
      )}

      {/* Success Animation Dialog */}
      {animationData && (
        <MintSuccessDialog
          isOpen={showSuccessDialog}
          onClose={handleSuccessDialogClose}
          mintData={animationData}
        />
      )}

      {/* Error Message Dialog */}
      <MintErrorDialog
        isOpen={showErrorDialog}
        onClose={handleErrorDialogClose}
        errorMessage={visibleRetryIssue?.message ?? mintError}
        onReauth={authErrorActive ? handleReauth : undefined}
        isReauthenticating={isReauthenticating}
        onRetry={
          mintRecoveryActive
            ? handleMintRecovery
            : retryableSignalAttempt
              ? handleSignalRetry
              : undefined
        }
        isRetrying={isSubmitting}
        retryIssue={visibleRetryIssue ?? undefined}
        title={
          authRateRecoveryActive
            ? 'Authentication temporarily unavailable'
            : mintRecoveryActive
              ? 'Mint temporarily unavailable'
              : undefined
        }
        actionLabel={
          authRateRecoveryActive
            ? 'Retry authentication'
            : mintRecoveryActive
              ? 'Back to mint'
              : undefined
        }
      />

      {/* Map pre-capture (starts on modal open, ready before success dialog).
          中心座標はキャプチャ開始時に凍結した mapCapturePosition を使う —
          ライブ GPS を渡すとキャプチャ中の移動で画像中心と記録座標が乖離する */}
      {isCapturingMap && mapCapturePosition && (
        <RasterMapCapture
          latitude={mapCapturePosition.latitude}
          longitude={mapCapturePosition.longitude}
          zoom={16}
          width={1024}
          height={1024}
          onCaptured={handleMapCaptured}
          onError={handleMapError}
        />
      )}
    </>
  );
}
