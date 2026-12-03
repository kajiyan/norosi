'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useSelector } from 'react-redux';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';
import { useApolloClient } from '@apollo/client/react';
import { useAppDispatch } from '@/lib/hooks';
import { useMintingLogic, useSiweAuth, useEffectiveWeatherColorIndex } from '@/hooks';
// Direct import (not via '@/hooks' barrel) so existing `jest.mock('@/hooks')`
// setups don't need to add this hook — see useTargetChainSwitch.
import { useTargetChainSwitch } from '@/hooks/useTargetChainSwitch';
import { getChainId } from '@/lib/chain/chainUtils';
import { useMapPreCapture, isMapCaptureFresh } from '@/hooks/useMapPreCapture';
import { GET_TREE_INFO } from '@/lib/graphql/queries';
import {
  selectGpsPosition,
  selectLocationFetchStatus,
  fetchCurrentLocation,
  requestMapCenter,
} from '@/lib/slices/sensorSlice';
import {
  selectSelectedTokenId,
  selectProcessedSelectedToken,
  selectSessionCutoffStatus,
  insertMintedTokenForSession,
} from '@/lib/slices/nftMapSlice';
import { isCutoffEnabled } from '@/lib/session/cutoffConfig';
import { RelayMintDialogContent } from '@/components/features/RelayMintDialogContent';
import type { GenkouyoushiHandle } from '@/components/features/Genkouyoushi';
import { RasterMapCapture } from '@/components/features/mint-animation/RasterMapCapture';
import { MintSuccessDialog, type MintAnimationData } from '@/components/features/MintSuccessDialog';
import { MintErrorDialog } from '@/components/features/MintErrorDialog';
import { calculateTokenId } from '@/hooks/useNorosi';
import { calculateH3Indices, tokenIdToGraphBytesHex } from '@/utils';
import type { Token, TokenReference } from '@/types';
import { tracker } from '@/lib/analytics';
import type { ClientFailureIncident, RetryableHttpClientFailure } from '@/lib/api/retryIssue';

interface ChainMintModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * ChainMintModal Component
 *
 * Orchestrates relay (chain) minting with three dialogs:
 * 1. RelayMintDialogContent - Chain mint form
 * 2. MintSuccessDialog - Success video after minting
 * 3. MintErrorDialog - Error message on failure
 *
 * Key behaviors:
 * - Reads refTokenId from Redux (selectedTokenId)
 * - Auto-closes when selected token is deselected
 * - Uses useMintingLogic({ type: 'chain' })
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

export default function ChainMintModal({ isOpen, onClose }: ChainMintModalProps) {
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

  // iOS composition-safe mode (Genkouyoushi) — NewMintModal と同じ契約
  const genkouyoushiRef = useRef<GenkouyoushiHandle | null>(null);
  const [hasDraftText, setHasDraftText] = useState(false);
  const [isPreparingSubmit, setIsPreparingSubmit] = useState(false);
  const submitLockRef = useRef(false);
  // attempt token は belt（passive effect は commit 後に走る）。一次防衛は
  // submitEpochRef（committed な isOpen / selectedTokenId の世代番号。layout effect で更新）
  const submitAttemptRef = useRef(0);
  const showMintDialogRef = useRef(false);
  const submitEpochRef = useRef(0);
  // Separate from submitEpochRef (which also gates the POST-broadcast success
  // dialog): a wallet chain change invalidates only a PRE-broadcast submit.
  const chainEpochRef = useRef(0);

  // Redux state
  const dispatch = useAppDispatch();
  const gpsPosition = useSelector(selectGpsPosition);
  const locationFetchStatus = useSelector(selectLocationFetchStatus);
  const selectedTokenId = useSelector(selectSelectedTokenId);
  const selectedToken = useSelector(selectProcessedSelectedToken);
  const sessionCutoffStatus = useSelector(selectSessionCutoffStatus);

  // Wallet and auth
  const { address, isConnected, chainId } = useAccount();
  // Wrong-network recovery for the (always on-chain) relay submit button.
  const { onSwitchNetwork, isSwitching } = useTargetChainSwitch();
  // Relay is always an on-chain write, so the switch guard depends only on the
  // wallet's chain (fail-closed: unknown chainId counts as wrong). `|| isSwitching`
  // holds the "Switch network" label through the mutation-settle window.
  const targetChainId = getChainId();
  const requiresNetworkSwitch = isConnected && chainId !== targetChainId;
  const showSwitchNetwork = requiresNetworkSwitch || isSwitching;

  // Centralized hook handles wallet state + weather fetch status
  const effectiveWeatherColorIndex = useEffectiveWeatherColorIndex();

  // Derived values for Norosi2D background
  const parentColorIndex = selectedToken?.numericColorIndex ?? null;
  // Token.refCount is a string (GraphQL BigInt), parse to number
  const parentRefCount = selectedToken ? parseInt(selectedToken.refCount, 10) || 0 : 0;
  const {
    isAuthenticated,
    isAuthenticating,
    authenticate,
    cancelAuthentication,
    retryIssue: authRetryIssue,
  } = useSiweAuth();

  // Apollo client for subgraph queries
  const apolloClient = useApolloClient();

  // Minting logic for chain mint - txConfirmed resets properly between mints
  const {
    handleMint: executeMint,
    loadingStage,
    transactionConfirmation,
    transactionFailure,
    transactionStatusUnknown,
    recheckTransactionStatus,
  } = useMintingLogic({ type: 'chain' });

  // 確認待ちの送信 1 件分（NewMintModal と同じ契約）。receipt 処理は現在の
  // gpsPosition を参照せず、送信時に確定した座標・地図・epoch を使う
  const [pendingMint, setPendingMint] = useState<PendingMint | null>(null);

  // Animation data for success dialog (preserved after pendingMint is cleared)
  const [animationData, setAnimationData] = useState<MintAnimationData | null>(null);
  // The relayed NFT, shown on the success dialog's result card.
  const [mintedToken, setMintedToken] = useState<Token | null>(null);

  // Pre-capture map texture while user types (ready before success dialog opens)
  const {
    mapDataUrl,
    capturePosition: mapCapturePosition,
    isCapturing: isCapturingMap,
    handleCaptured: handleMapCaptured,
    handleError: handleMapError,
  } = useMapPreCapture(showMintDialog, gpsPosition);

  // Track if component is still mounted
  const mountedRef = useRef(true);

  // Analytics: track tx hash and submit start time for mint_confirmed
  const txHashRef = useRef<string>('');
  const mintStartRef = useRef<number>(0);

  // AbortController for cancelling in-flight API requests
  const abortControllerRef = useRef<AbortController | null>(null);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  // 送信可否の committed 世代番号（isOpen / selectedTokenId / ウォレット状態の commit
  // ごとに進む）。address はアカウント切替対策 — isConnected のまま別アカウントに
  // 変わると署名者・owner が click 時 closure と食い違うため中止する。
  // layout effect は commit と同期するため、close の commit 直後に prepareSubmit() の
  // 解決が割り込んでも必ず新世代を観測できる（concurrent render の破棄には反応しない）
  useLayoutEffect(() => {
    submitEpochRef.current += 1;
  }, [isOpen, selectedTokenId, address, isConnected]);

  // Relay is always on-chain, so a wallet chain change invalidates a PRE-broadcast
  // submit (checked in isStale only — never advances submitEpochRef).
  useLayoutEffect(() => {
    chainEpochRef.current += 1;
  }, [chainId]);

  // Issue #323 Phase 2: on stg, block on-chain mint until the session cutoff is ready, so the
  // just-minted NFT isn't hidden by selectSessionVisibleTokens (its createdAt is clamped to the
  // cutoff by insertMintedTokenForSession). ChainMintModal is ALWAYS on-chain.
  const sessionReadyForSubmit = !isCutoffEnabled() || sessionCutoffStatus === 'ready';

  // Check if user can submit
  // hasDraftText: iOS で変換中（親 text 未反映）でもボタンを有効化（本文は prepare 後に再検証）
  const canSubmit =
    gpsPosition !== null &&
    // 直近の fetchCurrentLocation が成功していることが必須（thunk 専有の
    // lifecycle state）。idle/pending/failed はすべて送信不可 — AR パスの
    // setGpsError / updateGpsPosition ではこの状態は変化しないため、
    // timeout 後に AR のエラーや watchPosition 成功が挟まっても stale 座標で
    // 送信可能に戻ることはない。Retry 成功（fulfilled）でのみ有効化される
    locationFetchStatus === 'succeeded' &&
    (text.length >= 1 || hasDraftText) &&
    selectedToken?.tokenId !== undefined &&
    isConnected &&
    !isSubmitting &&
    !isPreparingSubmit &&
    sessionReadyForSubmit;

  // Sync isOpen prop with internal mint dialog state
  useEffect(() => {
    // open/close 遷移で attempt token を失効（belt — 一次防衛は submitEpochRef の
    // committed 世代照合。この passive effect は commit 後に走るため単独では不十分）
    submitAttemptRef.current += 1;
    setMintRetryIssue(null);
    if (isOpen && selectedTokenId) {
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
      // 注意: pendingMint はここで破棄しない — 送信済み tx の確定時の「事実の記録」
      // （analytics / Redux insert）は行う。成功ダイアログは receipt effect の
      // uiEpoch 照合が抑制する（NewMintModal と同じ）
    }
  }, [isOpen, selectedTokenId]);

  // Auto-close when selected token is deselected
  useEffect(() => {
    if (isOpen && !selectedTokenId) {
      onClose();
    }
  }, [isOpen, selectedTokenId, onClose]);

  // Fetch location on dialog open
  useEffect(() => {
    if (showMintDialog) {
      dispatch(fetchCurrentLocation());
      dispatch(requestMapCenter());
    }
  }, [showMintDialog, dispatch]);

  // Monitor transaction confirmation - show success dialog when confirmed
  useEffect(() => {
    if (
      transactionConfirmation &&
      pendingMint &&
      transactionConfirmation.originalHash === pendingMint.submittedHash
    ) {
      if (!mountedRef.current) return;

      const { token, uiEpoch, animationData: mintAnimation } = pendingMint;
      const finalTransactionHash = transactionConfirmation.transactionHash;
      txHashRef.current = finalTransactionHash;

      // ---- 事実の記録: tx はオンチェーンで確定済み。モーダルの文脈に関わらず必ず行う。
      // 現在の gpsPosition には依存しない — txConfirmed は一度しか通知されないため、
      // GPS が一時的に null の瞬間に取りこぼすと再処理されない ----
      const mintLatency = mintStartRef.current
        ? Math.round((performance.now() - mintStartRef.current) / 100) / 10
        : 0;
      tracker.track('mint_confirmed', {
        mint_type: 'relay',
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
      // submitEpochRef は layout effect で進むため、close と receipt が同じ commit に
      // 入っても passive のこの effect より先に不一致になる（NewMintModal と同じ）。
      // アニメーションは送信時に確定したデータを使う（receipt 時の現在地は参照しない）
      if (uiEpoch !== submitEpochRef.current || !showMintDialogRef.current) {
        return;
      }
      setAnimationData(mintAnimation);
      setMintedToken({ ...token, transactionHash: finalTransactionHash });
      setShowMintDialog(false);
      setShowSuccessDialog(true);
    }
  }, [transactionConfirmation, pendingMint, dispatch]);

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

    if (uiEpoch !== submitEpochRef.current || !showMintDialogRef.current) return;

    setShowMintDialog(false);
    setMintError(transactionFailure.message);
    setAuthErrorActive(false);
    setMintRetryIssue(null);
    setMintIncident(null);
    setShowErrorDialog(true);
  }, [transactionFailure, pendingMint]);

  /**
   * Fetches tree info from subgraph to predict treeIndex for immediate display.
   * Returns predicted values for treeId, generation, and treeIndex.
   */
  const fetchTreePrediction = useCallback(
    async (refToken: { treeId: string; numericGeneration: number } | null) => {
      const defaultValues = { treeId: '0', generation: '0', treeIndex: '0' };

      // Skip if no reference token or treeId is '0' (not yet synced from subgraph)
      if (!refToken?.treeId || refToken.treeId === '0') {
        return defaultValues;
      }

      const predictedTreeId = refToken.treeId;
      const predictedGeneration = String(refToken.numericGeneration + 1);
      let predictedTreeIndex = '0';

      try {
        const { data } = await apolloClient.query<{
          trees: Array<{ id: string; treeId: string; totalTokens: string }>;
        }>({
          query: GET_TREE_INFO,
          variables: { treeId: refToken.treeId },
          fetchPolicy: 'network-only',
        });
        if (data?.trees?.[0]?.totalTokens) {
          predictedTreeIndex = data.trees[0].totalTokens;
        }
      } catch (error) {
        console.warn('[ChainMint] Failed to fetch tree data for treeIndex prediction:', error);
        // Continue with '0' - subgraph will correct later
      }

      return {
        treeId: predictedTreeId,
        generation: predictedGeneration,
        treeIndex: predictedTreeIndex,
      };
    },
    [apolloClient],
  );

  /** Options for creating a local token from mint data */
  interface CreateTokenOptions {
    latitude: number;
    longitude: number;
    elevation: number;
    colorIndex: number;
    message: string;
    h3Values: { h3r6: string; h3r8: string; h3r10: string; h3r12: string };
    refToken?: { id: string; tokenId: string } | null;
    treePrediction?: { treeId: string; generation: string; treeIndex: string };
  }

  // Create a token object from mint data for Redux
  const createTokenFromMintData = useCallback(
    (options: CreateTokenOptions): Token => {
      const {
        latitude,
        longitude,
        elevation,
        colorIndex,
        message,
        h3Values,
        refToken,
        treePrediction,
      } = options;
      const tokenId = calculateTokenId(latitude, longitude);
      // Convert tokenId to The Graph's Bytes hex format for consistent ID across local and Subgraph data
      const tokenIdHex = tokenIdToGraphBytesHex(tokenId);

      let quadrant = 0;
      if (latitude < 0 && longitude >= 0) quadrant = 1;
      else if (latitude >= 0 && longitude < 0) quadrant = 2;
      else if (latitude < 0 && longitude < 0) quadrant = 3;

      const latitudeScaled = Math.round(latitude * 1e6);
      const longitudeScaled = Math.round(longitude * 1e6);
      const elevationScaled = Math.round(elevation * 1e4);

      // Create TokenReference for immediate connection line rendering
      // This allows the connection to be drawn before subgraph indexes the transaction
      const referringTo: TokenReference[] = refToken
        ? [
            {
              id: `${tokenIdHex}-refers-to-${refToken.id}`,
              fromToken: { id: tokenIdHex, tokenId: tokenId.toString() },
              toToken: { id: refToken.id, tokenId: refToken.tokenId },
              distance: '0',
            },
          ]
        : [];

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
        treeId: treePrediction?.treeId ?? '0',
        generation: treePrediction?.generation ?? '0',
        tree: {
          id: `0x${parseInt(treePrediction?.treeId ?? '0', 10)
            .toString(16)
            .padStart(2, '0')}`,
          treeId: treePrediction?.treeId ?? '0',
          maxGeneration: treePrediction?.generation ?? '0', // New token is at max generation
          totalTokens: '0',
        },
        treeIndex: treePrediction?.treeIndex ?? '0',
        h3r6: h3Values.h3r6,
        h3r8: h3Values.h3r8,
        h3r10: h3Values.h3r10,
        h3r12: h3Values.h3r12,
        message,
        refCount: '0',
        totalDistance: '0',
        maxChildDistance: '0',
        referringTo,
        referredBy: [],
        createdAt: Math.floor(Date.now() / 1000).toString(),
        blockNumber: '0',
        transactionHash: '',
      };
    },
    [address],
  );

  // Handle chain minting
  // committed: prepareSubmit() で確定した本文（閉包の stale な text は使わない）
  // isStale: 送信コンテキスト失効判定（handleSubmit の epoch/attempt/dialog closure）
  // epochAtSubmit: 送信開始時の committed 世代（receipt effect の成功ダイアログ許可判定用）
  const handleMint = async (committed: string, isStale: () => boolean, epochAtSubmit: number) => {
    if (!gpsPosition || !address || !selectedTokenId) return;

    mintStartRef.current = performance.now();
    setIsSubmitting(true);
    setAuthErrorActive(false);
    setMintRetryIssue(null);

    // Authenticate if not already authenticated
    if (!isAuthenticated) {
      const authSuccess = await authenticate();

      if (!mountedRef.current) return;

      // 認証待機中（ウォレット操作）にアカウント・親・ダイアログ状態が変わったら中止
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

      // Predict treeId, generation, treeIndex from reference token for immediate display
      const treePrediction = await fetchTreePrediction(selectedToken);

      // subgraph 照会の待機中に親・アカウント・ダイアログ状態が変わったら中止
      if (isStale()) {
        setIsSubmitting(false);
        return;
      }

      abortControllerRef.current?.abort();
      abortControllerRef.current = new AbortController();

      const result = await executeMint(
        {
          text: committed,
          latitude: gpsPosition.latitude,
          longitude: gpsPosition.longitude,
          refTokenId: selectedToken?.tokenId,
        },
        abortControllerRef.current.signal,
        () => !isStale(),
      );

      if (!mountedRef.current) return;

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
            mint_type: 'relay',
          });
        }

        const token = createTokenFromMintData({
          latitude: gpsPosition.latitude,
          longitude: gpsPosition.longitude,
          elevation: result.computedElevation?.value ?? 0,
          colorIndex: result.computedColorIndex?.id ?? 0,
          message: committed,
          h3Values,
          refToken: selectedToken,
          treePrediction,
        });

        // tx は送信済み = pendingMint（事実の運搬役）は失効の有無に関わらずセットする。
        // アニメーションデータは「送信時」の座標・地図でここで確定させる
        // （mint 本体 / token と同一の座標系。receipt 時の現在地は使わない）
        setPendingMint({
          token,
          submittedHash: result.hash,
          uiEpoch: epochAtSubmit,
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
      } else if (result && !result.success) {
        // 失効済み（外部 close 等）ならエラーダイアログは出さない
        if (isStale()) {
          setIsSubmitting(false);
          return;
        }
        // Exact status/signature 429/503: preserve the draft and selected parent, show the
        // shared countdown, then let the user return to the form without a network request.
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
        // Other AUTH_UNAVAILABLE failures retain the existing hold behavior: keep the form
        // visible and wait for a later explicit submit.
        if (result.errorCode === 'AUTH_UNAVAILABLE') {
          setIsSubmitting(false);
          return;
        }
        setShowMintDialog(false);
        setMintError(result?.error || t('body.unknown'));
        setMintIncident(result?.incident ?? null);
        setAuthErrorActive(result?.errorCode === 'AUTH_REQUIRED');
        setMintRetryIssue(null);
        setShowErrorDialog(true);
        setIsSubmitting(false);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      // 失効済み（外部 close 等）ならエラーダイアログは出さない
      if (isStale()) {
        setIsSubmitting(false);
        return;
      }

      setShowMintDialog(false);
      // en shows the raw message as before; other locales show the translated fallback.
      setMintError(
        t('body.relayFailed', {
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
  };

  // Submit handler: prepareSubmit で確定本文を得てから handleMint へ渡す
  const handleSubmit = async () => {
    // Fail-closed final guard (independent of the button's UI branching): relay is
    // always an on-chain write, so refuse if disconnected or on the wrong network.
    if (!isConnected || requiresNetworkSwitch || isSwitching) return;
    // Issue #323 Phase 2: also refuse until the session cutoff is ready (stg).
    if (!sessionReadyForSubmit) return;
    if (submitLockRef.current || !gpsPosition) return;
    submitLockRef.current = true; // 同期ロック（二重タップ防止）
    setIsPreparingSubmit(true);
    const attempt = ++submitAttemptRef.current;

    // 送信開始時点の committed 世代。uiEpoch は broadcast 後の成功ダイアログ gate に
    // 使うため chain epoch を混ぜない（PRE-broadcast の失効だけ chain epoch を見る）。
    const uiEpochAtSubmit = submitEpochRef.current;
    const chainEpochAtSubmit = chainEpochRef.current;
    // 送信コンテキストの失効判定（一次防衛 = committed 世代番号。attempt/show は belt。
    // ハンドル同一性比較は再レンダーで誤爆するため使わない）。prepare 直後だけでなく、
    // 認証・subgraph 照会・署名 API・ウォレット署名の各非同期境界でも再検証する
    const isStale = () =>
      uiEpochAtSubmit !== submitEpochRef.current ||
      chainEpochAtSubmit !== chainEpochRef.current ||
      attempt !== submitAttemptRef.current ||
      !showMintDialogRef.current;

    try {
      const committed = (await genkouyoushiRef.current?.prepareSubmit()) ?? text;

      if (!mountedRef.current) return;
      if (isStale()) return;
      if (committed.length < 1) return;

      await handleMint(committed, isStale, uiEpochAtSubmit);
    } finally {
      submitLockRef.current = false;
      if (mountedRef.current) {
        setIsPreparingSubmit(false);
      }
    }
  };

  const handleMintDialogClose = () => {
    // prepare 待機中もユーザー close は遮断（prepare 完了後に送信が 1 回だけ継続する）。
    // 例外は SIWE 署名待ち（isAuthenticating）: モバイルで MetaMask へのディープリンクが
    // 落ちると署名要求は永久に pending になり得るので、「やめる」で離脱できる
    //（isPreparingSubmit も handleSubmit の finally まで true のまま = 署名待ち中も true）。
    if (isAuthenticating || (!isSubmitting && !isPreparingSubmit)) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;

      submitAttemptRef.current += 1; // close 遷移で attempt を同期的に失効
      showMintDialogRef.current = false;
      // 署名待ちの待ち手を今すぐ解放する（要求自体は Provider に残り、次の authenticate() が
      // 同じ要求を待つ）。handleMint は authenticate() の戻りで isStale() を先に見るので、
      // この close は無音で終わる。lock / 送信状態もここで戻す（NewMintModal と同じ）。
      cancelAuthentication();
      submitLockRef.current = false;
      setIsSubmitting(false);
      setIsPreparingSubmit(false);
      setShowMintDialog(false);
      setText('');
      setHasDraftText(false);
      setPendingMint(null);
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
    // - submitEpochRef: bumped on account (address) / selected-token / connection
    //   changes (the committed submit generation).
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
    // Release the re-auth waiter (dropped mobile deep link); the request itself stays
    // parked in the Provider for the next authenticate().
    cancelAuthentication();
    setShowErrorDialog(false);
    setMintError('');
    setAuthErrorActive(false);
    setMintRetryIssue(null);
    onClose();
  };

  // isPreparingSubmit（prepare 待機 ≤250ms）中も Cancel/Close/backdrop/Escape/textarea を保護する
  const actualIsSubmitting = isPreparingSubmit || isSubmitting || loadingStage !== 'idle';
  const mintRecoveryActive = showErrorDialog && !authErrorActive && mintRetryIssue !== null;
  const authRateRecoveryActive =
    showErrorDialog &&
    authErrorActive &&
    !isAuthenticated &&
    mintRetryIssue === null &&
    authRetryIssue !== null;
  const visibleRetryIssue = authRateRecoveryActive
    ? authRetryIssue
    : mintRecoveryActive
      ? mintRetryIssue
      : null;

  // Don't render if no token is selected
  if (!selectedTokenId) {
    return null;
  }

  return (
    <>
      {/* Relay Mint Form Dialog */}
      <RelayMintDialogContent
        isOpen={showMintDialog}
        onClose={handleMintDialogClose}
        text={text}
        onTextChange={setText}
        onSubmit={handleSubmit}
        canSubmit={canSubmit}
        isSubmitting={actualIsSubmitting}
        canCancel={isAuthenticating}
        refTokenId={selectedToken?.tokenId ?? ''}
        parentToken={selectedToken ?? null}
        parentColorIndex={parentColorIndex}
        newColorIndex={effectiveWeatherColorIndex}
        parentRefCount={parentRefCount}
        isOnChain={true}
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

      {/* Success Animation Dialog */}
      {animationData && (
        <MintSuccessDialog
          isOpen={showSuccessDialog}
          onClose={handleSuccessDialogClose}
          mintData={animationData}
          isOnChain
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
        onRetry={mintRecoveryActive ? handleMintRecovery : undefined}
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
