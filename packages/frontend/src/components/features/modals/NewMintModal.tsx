'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useSelector } from 'react-redux';
import { useTranslations } from 'next-intl';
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
import {
  parseClientFailure,
  type ClientFailureIncident,
  RetryableHttpClientFailure,
} from '@/lib/api/retryIssue';
import { isSignalId, mintsOnChain } from '@/utils/signalId';

interface NewMintModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Selected token/signal on the map — used as chain parent for Light posts */
  selectedToken?: ProcessedToken | null;
  /** Whether the selected parent token is within observable range */
  isParentInRange?: boolean;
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
  /** 送信開始時の uiEpochRef — 成功・失敗ダイアログ表示可否の照合に使う（範囲・モード・親の変化では進まない） */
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

/**
 * POST /api/signals error `code`s with their own copy (Errors.signals.<code>, list in
 * docs/i18n.md). Any other code, or none, gets the generic message.
 */
const SIGNAL_ERROR_CODES = [
  'EMPTY_MESSAGE',
  'PARENT_TOO_FAR',
  'PARENT_NOT_FOUND',
  'IDEMPOTENCY_RESULT_GONE',
  'INTERNAL_ERROR',
] as const;
const isSignalErrorCode = (code: unknown): code is (typeof SIGNAL_ERROR_CODES)[number] =>
  (SIGNAL_ERROR_CODES as readonly unknown[]).includes(code);

const SIGNAL_POST_TIMEOUT_MS = 15_000;
const SIGNAL_POST_MAX_RETRY_AFTER_SECONDS = 3_600;
const SIGNAL_POST_FALLBACK_RETRY_AFTER_SECONDS = 60;

export default function NewMintModal({
  isOpen,
  onClose,
  selectedToken,
  isParentInRange = false,
}: NewMintModalProps) {
  // Error copy is translated where it is set: it only lives in this component's state
  // (never Redux, analytics or logs) and is rendered by MintErrorDialog.
  const t = useTranslations('Mint.error');
  const tErrors = useTranslations('Errors');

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
  // PR1B-2b: incident/support ID for the CURRENT error dialog. Every dialog-open
  // site sets it (null when no HTTP incident applies), so a stale ID can never
  // outlive the failure it belongs to; close sites need no clearing.
  const [mintIncident, setMintIncident] = useState<ClientFailureIncident | null>(null);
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
  // on-chain submit (checked only in isStale), but must NOT advance uiEpochRef, which
  // gates the POST-broadcast dialogs — a chain change after the tx is sent does not
  // change its outcome.
  const chainEpochRef = useRef(0);
  // The POST-broadcast gate (pendingMint.uiEpoch, also handleReauth): the success / failure
  // dialog of a sent transaction is shown only in the same modal generation and wallet.
  // Unlike submitEpochRef it also leaves out what decides what a submit sends but cannot
  // change a sent tx's outcome, and moves on its own while the modal is up: Mint↔Relay
  // (isChainMode), the on-chain/temporary branch and the relay's parent. The relay range they
  // follow moves with location, time and a weather re-ask, whose answer can land while the
  // wallet prompt is open. Counting them hid a paid mint's success dialog and left the form
  // submittable again.
  const uiEpochRef = useRef(0);

  // Animation data for success dialog (preserved after pendingMint is cleared)
  const [animationData, setAnimationData] = useState<MintAnimationData | null>(null);
  // The NFT behind the success dialog: set for an on-chain mint (the dialog then ends
  // on the result card), null for an off-chain Light post.
  const [mintedToken, setMintedToken] = useState<Token | null>(null);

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
  const {
    isAuthenticated,
    isAuthenticating,
    authenticate,
    cancelAuthentication,
    retryIssue: authRetryIssue,
  } = useSiweAuth();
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

  // Single source of truth for on-chain vs off-chain, matching the actual submit
  // branch in handleSubmit. NOTE: a signal parent that is OUT of range still mints
  // ON-CHAIN, so this must not collapse to "a signal parent exists" (the retired
  // willPostEphemeral did, which would have skipped the wrong-network guard here).
  // The Bar center button's look reads the same mintsOnChain.
  const isOnChainSubmit = mintsOnChain(isConnected, selectedToken?.id, isParentInRange);
  // Equivalent to the previous `willPostEphemeral && isParentInRange` form:
  // under isParentInRange=true, !isOnChainSubmit === willPostEphemeral.
  const isChainMode = !!selectedToken && !isOnChainSubmit && isParentInRange;
  // The parent a submit sends: only a relay's temporary post carries one (handleTemporaryPost
  // adds it under this same condition); an on-chain mint here carries none.
  const sentParentId = isChainMode ? selectedToken?.id : undefined;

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

  // 送信可否の committed 世代番号。送る中身（オンチェーンか一時投稿か・付ける親・送る人）を
  // 決める入力が commit されるたびに進める: isOpen（外部 close）/ isChainMode（Mint↔Relay の
  // コンテンツ差替）/ sentParentId（一時投稿のリレーに付ける親 — 同一モードのまま
  // sig_1→sig_2 に差し替わっても stale な親で送信しない。オブジェクト identity は再レンダーで
  // 誤爆するため id のみ）/ isOnChainSubmit・isConnected（mint/temporary の分岐）/
  // address（アカウント切替 — isConnected のまま
  // 別アカウントに変わると署名者・owner が click 時 closure と食い違う）。
  // 範囲の判定 isParentInRange（位置・時間・天気の聞き直しで動く）そのものは見ない。上の分岐と
  // isChainMode を通してだけ送る中身に効く。オンチェーンのミントは親を送らないので、
  // 選んだ親の差し替えや、地図のキャッシュ掃除（30 秒ごと）で親が消えること
  // （selectedToken が null に）でも取り消さない（取り消すと、取れた署名が黙って捨てられる）。
  // 例外: isConnected・address は一時投稿の中身を変えないが、prepare 待機中（変換の確定待ちの
  // ごく短いあいだ）に変わると一時投稿も取り消す（無害: もう一度押せば送れる）。
  // 本文と GPS 座標は対象外（内容は prepareSubmit / クリック時点の値が正）。
  // layout effect は commit と同期し、concurrent render の破棄には反応しない。
  useLayoutEffect(() => {
    submitEpochRef.current += 1;
    // Keep the logical modal ownership ref commit-synchronous. Signal retries
    // intentionally ignore wallet/parent drift after their body is frozen, but
    // an external isOpen=false commit must invalidate them immediately.
    showMintDialogRef.current = isOpen;
  }, [isOpen, isChainMode, sentParentId, isOnChainSubmit, isConnected, address]);
  useLayoutEffect(() => {
    uiEpochRef.current += 1;
  }, [isOpen, isConnected, address]);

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
      // uiEpochRef は外部 close・アカウント切替・再オープンの commit ごとに
      // layout effect で進む。layout effect は passive のこの effect より必ず先に
      // 走るため、close と receipt が同じ commit に入っても確実に不一致になる
      // （effect 間の stale closure に依存しない）。アニメーションは送信時に確定した
      // データを使う（receipt 時の現在地・現在の地図キャプチャは参照しない）
      if (uiEpoch !== uiEpochRef.current || !showMintDialogRef.current) {
        return;
      }
      setAnimationData(mintAnimation);
      setMintedToken({ ...token, transactionHash: finalTransactionHash });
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
    // never reopen stale UI for a different wallet/modal generation.
    if (uiEpoch !== uiEpochRef.current || !showMintDialogRef.current) return;

    setShowMintDialog(false);
    setMintError(transactionFailure.message);
    setAuthErrorActive(false);
    setMintRetryIssue(null);
    setMintIncident(null);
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
          message: t('body.signalConnectionLost'),
        };
      }

      if (!response.ok) {
        if (response.status === 429 || response.status === 503) {
          const rateLimitMessage = t('body.signalRateLimited');
          const failure = await parseClientFailure(response, {
            fallbackMessage: rateLimitMessage,
            maxRetryAfterSeconds: SIGNAL_POST_MAX_RETRY_AFTER_SECONDS,
            fallbackRetryAfterSeconds: SIGNAL_POST_FALLBACK_RETRY_AFTER_SECONDS,
          });
          if (!failure.requiresManualRetry) {
            return {
              ok: false,
              retryable: true,
              retryIssue: null,
              message: rateLimitMessage,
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
        const body =
          errorData !== null && typeof errorData === 'object'
            ? (errorData as { message?: unknown; error?: unknown; code?: unknown })
            : undefined;
        const serverMessage = body ? (body.message ?? body.error) : undefined;
        const code = body?.code;
        return {
          ok: false,
          retryable: response.status === 408 || response.status >= 500,
          retryIssue: null,
          // en keeps showing the server's text; ja shows its own sentence, chosen by code.
          message:
            isSignalErrorCode(code) && typeof serverMessage === 'string'
              ? tErrors(`signals.${code}`, { detail: serverMessage })
              : t('body.signalFailed', {
                  hasDetail: typeof serverMessage === 'string' ? 'yes' : 'no',
                  detail: typeof serverMessage === 'string' ? serverMessage : '',
                }),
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
          message: t('body.signalUnconfirmed'),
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
      setMintedToken(null);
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
    setMintIncident(null);
    setShowErrorDialog(true);
  };

  // Handle temporary post for non-connected users.
  // The UUID and serialized body live only for this modal's logical attempt.
  const handleTemporaryPost = async (committed: string, isStale: () => boolean) => {
    if (!gpsPosition) return;

    const attemptToken = submitAttemptRef.current;
    setIsSubmitting(true);
    try {
      const isSignalParentLocal = selectedToken ? isSignalId(selectedToken.id) : false;
      const requestBody: Record<string, unknown> = {
        latitude: gpsPosition.latitude,
        longitude: gpsPosition.longitude,
        message: committed,
      };

      if (selectedToken && isParentInRange) {
        requestBody.parentId = selectedToken.id;
        requestBody.parentType = isSignalParentLocal ? 'signal' : 'nft';
        if (isSignalParentLocal) {
          requestBody.parentH3r8 = selectedToken.h3r8;
        }
      }

      // Freeze every retry-relevant value immediately before the first POST.
      if (isStale()) return;
      const hasParent = !!selectedToken && isParentInRange;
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
  // uiEpochAtSubmit: 送信開始時の uiEpochRef。receipt effect の成功ダイアログ許可判定に使う
  const handleMint = async (committed: string, isStale: () => boolean, uiEpochAtSubmit: number) => {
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

      // 認証待機中（ウォレット操作）にアカウント・ダイアログ状態・オンチェーン/一時投稿の分岐が
      // 変わったら中止（オンチェーンのミントは親を送らないので、親の差し替えや消失では中止しない）
      if (isStale()) {
        setIsSubmitting(false);
        return;
      }

      if (!authSuccess) {
        setIsSubmitting(false);
        setMintError(t('body.authFailed'));
        // Keep the recovery action stable even if AuthProvider consumes its
        // transient 429/503 metadata when an explicit retry begins.
        setAuthErrorActive(true);
        setShowMintDialog(false);
        setMintIncident(null);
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
        // #349: a recovered success surfaces the hash long after broadcast, so
        // recording it here would poison the click-to-broadcast metric.
        if (!result.recovered) {
          tracker.track('submit_latency', {
            duration_sec: mintStartRef.current
              ? Math.round((performance.now() - mintStartRef.current) / 100) / 10
              : 0,
            mint_type: 'new',
          });
        }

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
          uiEpoch: uiEpochAtSubmit,
          animationData: {
            latitude: gpsPosition.latitude,
            longitude: gpsPosition.longitude,
            colorIndex: result.computedColorIndex?.id ?? 0,
            message: committed,
            tokenId: token.tokenId,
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
          setMintIncident(null);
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
        setMintError(result?.error || t('body.unknown'));
        setMintIncident(result?.incident ?? null);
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
      // en shows the raw message as before; other locales show the translated fallback.
      setMintError(
        t('body.mintFailed', {
          hasDetail: error instanceof Error ? 'yes' : 'no',
          detail: error instanceof Error ? error.message : '',
        }),
      );
      setAuthErrorActive(false);
      setMintRetryIssue(null);
      setMintIncident(null);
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
  // Note: isOnChainSubmit / isChainMode are defined near the hooks (above) because the
  // network-switch button and the session-cutoff gate read them too. isOnChainSubmit comes
  // from mintsOnChain, which also decides the Bar center button's look — change both together.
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
    // broadcast 後の成功ダイアログの gate は uiEpochRef（chain epoch・範囲・モード・親を混ぜない）。
    const epochAtSubmit = submitEpochRef.current;
    const uiEpochAtSubmit = uiEpochRef.current;
    const chainEpochAtSubmit = chainEpochRef.current;
    // 送信コンテキストの失効判定。prepare 直後だけでなく、認証・署名 API・ウォレット署名
    // などの各非同期境界の後と外部副作用の直前でも再検証する（外部 close /
    // Mint↔Relay 差替 / 一時投稿のリレーの親・アカウント切替 / on-chain 時のチェーン切替対策）。世代番号は
    // layout effect（= commit と同期）で進むため、close の commit 直後に resolve が
    // 割り込んでも確実に不一致になる。注意: Genkouyoushi ハンドルの同一性比較は使わない —
    // handle は再レンダーで再生成され得るため、isPreparingSubmit の再レンダーだけで
    // 正常送信まで中止してしまう（レビュー指摘の回帰）。chain epoch は PRE-broadcast の
    // 失効だけに効かせ、broadcast 後（handleMint 内の uiEpoch gate）には波及させない。
    const isStale = () =>
      epochAtSubmit !== submitEpochRef.current ||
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
    // Dialog は閉じず、prepare 完了後に元の送信が 1 回だけ継続する。
    // 例外は SIWE 署名待ち（isAuthenticating）: モバイルで MetaMask へのディープリンクが
    // 落ちると署名要求は永久に pending になり得るので、「やめる」で離脱できる
    //（isPreparingSubmit も handleSubmit の finally まで true のまま = 署名待ち中も true）。
    if (isAuthenticating || (!isSubmitting && !isPreparingSubmit)) {
      // Abort any in-flight API requests
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;

      submitAttemptRef.current += 1; // close 遷移で attempt を同期的に失効
      showMintDialogRef.current = false;
      // 署名待ちの待ち手を今すぐ解放する（要求自体は Provider に残り、次の authenticate() が
      // 同じ要求を待つ）。handleMint は authenticate() の戻りで isStale() を先に見るので、
      // この close は無音で終わる。handleSubmit の finally は attempt 不一致で lock を
      // 解放しないため、ここで戻す（handleErrorDialogClose と同じ）。
      cancelAuthentication();
      submitLockRef.current = false;
      setIsSubmitting(false);
      setIsPreparingSubmit(false);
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
    setShowSuccessDialog(false);
    setText('');
    setAnimationData(null);
    setMintedToken(null);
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
    // - uiEpochRef: bumped on reopen and account (address) / connection changes.
    // A change in either means the modal was dismissed or the wallet changed, so a
    // late-resolving re-auth must NOT force a stale form back open (e.g. re-auth for
    // wallet A completing after the user switched to wallet B). A relay range or mode that
    // moved meanwhile (submitEpochRef) does not count: the form reopens as it now is, and
    // nothing is sent until the user presses again.
    const attemptAtStart = submitAttemptRef.current;
    const epochAtStart = uiEpochRef.current;
    try {
      const ok = await authenticate();
      if (!mountedRef.current) return;
      if (submitAttemptRef.current !== attemptAtStart || uiEpochRef.current !== epochAtStart) {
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
    // Release the re-auth waiter (dropped mobile deep link); the request itself stays
    // parked in the Provider for the next authenticate().
    cancelAuthentication();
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
          canCancel={isAuthenticating}
          refTokenId={selectedToken?.tokenId ?? selectedToken?.id ?? ''}
          parentToken={selectedToken ?? null}
          parentColorIndex={selectedToken?.numericColorIndex ?? 13}
          newColorIndex={13}
          parentRefCount={parseInt(selectedToken?.refCount || '0', 10)}
          isOnChain={false}
          genkouyoushiRef={genkouyoushiRef}
          onDraftStateChange={setHasDraftText}
          showSwitchNetwork={showSwitchNetwork}
          onSwitchNetwork={onSwitchNetwork}
          isSwitching={isSwitching}
          transactionStatusMessage={
            loadingStage === 'verifying'
              ? tErrors('transaction.verifying')
              : transactionStatusUnknown?.message
          }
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
          canCancel={isAuthenticating}
          isWalletConnected={isConnected}
          genkouyoushiRef={genkouyoushiRef}
          onDraftStateChange={setHasDraftText}
          showSwitchNetwork={showSwitchNetwork}
          onSwitchNetwork={onSwitchNetwork}
          isSwitching={isSwitching}
          transactionStatusMessage={
            loadingStage === 'verifying'
              ? tErrors('transaction.verifying')
              : transactionStatusUnknown?.message
          }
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
          isOnChain={mintedToken !== null}
          mintedToken={mintedToken}
        />
      )}

      {/* Error Message Dialog */}
      <MintErrorDialog
        isOpen={showErrorDialog}
        onClose={handleErrorDialogClose}
        errorMessage={
          // PR1B-2b (review round 4): the CURRENT failure's message wins only
          // when it carries its own incident (a real HTTP failure from THIS
          // cycle) — that is the stale-gate case. Otherwise the live retry
          // gate's precise message (countdown semantics) stays primary, so an
          // auth 429/503 is not hidden behind a generic "try again".
          // A mint gate's copy is mintError (translated by the hook); its retryIssue.message
          // stays the English it was parsed with.
          mintIncident && mintError
            ? mintError
            : ((mintRecoveryActive ? mintError : visibleRetryIssue?.message) ?? mintError)
        }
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
        incident={mintIncident}
        title={
          authRateRecoveryActive
            ? t('title.authUnavailable')
            : mintRecoveryActive
              ? t('title.mintUnavailable')
              : undefined
        }
        actionLabel={
          authRateRecoveryActive
            ? t('action.retryAuth')
            : mintRecoveryActive
              ? t('action.backToMint')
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
