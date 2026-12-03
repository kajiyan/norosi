'use client';

import { useEffect, useLayoutEffect, useRef, useCallback, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/Dialog/Dialog';
import type { MintAnimationData } from './mint-animation';
import { MintedTokenCard, TokenShareActions } from './MintedTokenCard';
import { LazyNorosi2D } from './Norosi2D/lazy';
import type { FooterMetricItem } from './Genkouyoushi/types';
import { Button } from '@/components/ui/Button';
import { EyesIcon, QuoteIcon, TelescopeIcon } from '@/components/ui/Icons';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import { useReadContract } from 'wagmi';
import { NOROSI_ABI } from '@/contracts';
import { getActiveContractAddress } from '@/lib/chain/activeContract';
import { getChainId } from '@/lib/chain/chainUtils';
import { useNorosiDialogAnimation } from '@/hooks/useNorosiDialogAnimation';
import { cn } from '@/lib/cn';
import { NOROSI_MODAL_DEFAULTS, NOROSI_GROUP_HEIGHT_RATIOS } from '@/lib/constants/norosiAnimation';
import { buildItemUrl } from '@/lib/chain/tokenUrls';
import { formatDistanceFromMeters } from '@/lib/formatDistance';
import { formatMintTimestamp } from '@/lib/date';
import type { Token } from '@/types';

// CRITICAL: R3F components MUST be dynamically imported with ssr: false
// to prevent SSR hydration issues that cause WebGL context loss
const MintAnimationScene = dynamic(
  () => import('./mint-animation').then((mod) => ({ default: mod.MintAnimationScene })),
  {
    ssr: false,
    loading: () => <Skeleton width="100%" height="100%" />,
  },
);

// A relay's on-chain tree index read seconds after the receipt may come from a node
// still a block behind (reads 0): re-read on this schedule before giving up.
const TREE_INDEX_RECHECK = { intervalMs: 5_000, windowMs: 30_000 };

interface MintSuccessDialogProps {
  isOpen: boolean;
  onClose: () => void;
  mintData: MintAnimationData;
  /** True when the beacon was minted on chain; the screen-reader title then says so. */
  isOnChain?: boolean;
  /**
   * The just-minted NFT. When given, the animation is followed by the result card
   * (Figma 222150:4360) instead of auto-closing. Off-chain posts leave it unset.
   */
  mintedToken?: Token | null;
}

/**
 * MintSuccessDialog Component
 *
 * Displays a procedural 3D animation after successful posting/minting.
 * The animation shows:
 * 1. Map of the mint location
 * 2. Camera zooms out
 * 3. Sky fades in
 * 4. Norosi smoke emerges
 *
 * Then, after holding the final frame for 1.5s: an on-chain mint switches to the
 * result card; an off-chain post auto-closes.
 * User can also close the dialog at any time via the close button.
 */
export function MintSuccessDialog({
  isOpen,
  onClose,
  mintData,
  isOnChain = false,
  mintedToken = null,
}: MintSuccessDialogProps) {
  const t = useTranslations('Mint.success');
  const [phase, setPhase] = useState<'animation' | 'result'>('animation');
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  const hasResultRef = useRef(mintedToken !== null);

  useEffect(() => {
    onCloseRef.current = onClose;
    hasResultRef.current = mintedToken !== null;
  }, [onClose, mintedToken]);

  // Every open starts with the animation. Layout effect so a reopened dialog
  // never paints the previous result card for a frame.
  useLayoutEffect(() => {
    if (isOpen) setPhase('animation');
  }, [isOpen]);

  const finishAnimation = useCallback(() => {
    if (hasResultRef.current) setPhase('result');
    else onCloseRef.current();
  }, []);

  // Safety timeout: 15s absolute max (handles map capture failure, etc.)
  // Animation-driven finish is the primary mechanism (handleAnimationComplete below)
  useEffect(() => {
    if (isOpen) {
      safetyTimerRef.current = setTimeout(finishAnimation, 15000);
    }
    return () => {
      if (safetyTimerRef.current) clearTimeout(safetyTimerRef.current);
      if (autoCloseTimerRef.current) clearTimeout(autoCloseTimerRef.current);
      safetyTimerRef.current = null;
      autoCloseTimerRef.current = null;
    };
  }, [isOpen, finishAnimation]);

  // Animation complete → hold final frame 1.5s → result card / close
  const handleAnimationComplete = useCallback(() => {
    autoCloseTimerRef.current = setTimeout(finishAnimation, 1500);
  }, [finishAnimation]);

  const showResult = phase === 'result' && mintedToken !== null;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent
        // The same round close button through both phases (it stays mounted across
        // the switch, so focus is never dropped).
        showCloseButton
        aria-describedby={undefined}
        className={showResult ? undefined : 'p-0 max-w-[376px] aspect-[376/668] overflow-hidden'}
      >
        {showResult ? (
          <MintResult token={mintedToken} onClose={onClose} />
        ) : (
          <>
            {/* Hidden title for accessibility */}
            <DialogTitle className="sr-only">
              {t(isOnChain ? 'aria.titleMinted' : 'aria.title')}
            </DialogTitle>

            {/* Procedural 3D Animation — unmounted for the result card, which
                frees its WebGL context (the canvas keeps rendering otherwise). */}
            {isOpen && (
              <MintAnimationScene
                mintData={mintData}
                onComplete={handleAnimationComplete}
                autoPlay={true}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Result card shown after the animation of an on-chain mint (Figma 222150:4360). */
function MintResult({ token, onClose }: { token: Token; onClose: () => void }) {
  const t = useTranslations('Mint.success');
  const primaryRef = useRef<HTMLAnchorElement>(null);

  // Radix focused the close button on open; the card's primary action is a better home.
  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  // The minted token's weather colour, as on the mint dialog and the item page.
  const { shouldMountNorosi, isNorosiVisible, isColorReady, gradientColors } =
    useNorosiDialogAnimation({
      isOpen: true,
      colorConfig: { variant: 'single', colorIndex: parseInt(token.colorIndex, 10) || 0 },
    });

  // A relay's `treeIndex` is the pre-receipt subgraph guess (always '0' for tree 0,
  // stale behind other relays into the tree): show the on-chain value instead. A fresh
  // root is index 0 by construction and needs no read. On chain a relay's index is ≥ 1
  // (the root holds 0) and `tokenTreeIndex` is a plain mapping that never reverts, so
  // 0 means the node has not seen the mint yet: no number, and re-read for a while.
  const isRelay = (token.referringTo?.length ?? 0) > 0;
  const mountedAt = useRef(Date.now());
  const { data: onChainTreeIndex } = useReadContract({
    address: getActiveContractAddress(),
    abi: NOROSI_ABI,
    functionName: 'tokenTreeIndex',
    args: [BigInt(token.tokenId)],
    chainId: getChainId(),
    query: {
      enabled: isRelay,
      refetchInterval: (query) =>
        query.state.data === BigInt(0) &&
        Date.now() - mountedAt.current < TREE_INDEX_RECHECK.windowMs
          ? TREE_INDEX_RECHECK.intervalMs
          : false,
    },
  });
  const treeIndex = isRelay
    ? onChainTreeIndex
      ? String(onChainTreeIndex)
      : undefined
    : token.treeIndex;

  const metrics: FooterMetricItem[] = useMemo(
    () => [
      { icon: <TelescopeIcon size={14} />, label: formatDistanceFromMeters(token.totalDistance) },
      { icon: <QuoteIcon size={14} />, label: token.refCount || '0' },
    ],
    [token.totalDistance, token.refCount],
  );

  return (
    <div className="relative w-full overflow-hidden">
      {/* z-[1]: above the smoke, below the dialog's close button (z-10) */}
      <div className="relative z-[1] flex justify-center py-10">
        <div className="flex w-[300px] max-w-full flex-col items-center gap-5">
          <DialogTitle className="w-full text-[20px] leading-none font-bold tracking-[0.005em] text-stone-800">
            {t('title')}
          </DialogTitle>

          <MintedTokenCard
            treeIndex={treeIndex}
            message={token.message}
            metrics={metrics}
            date={formatMintTimestamp(token.createdAt)}
          />

          <div className="flex w-full flex-col gap-2.5">
            <Button
              asChild
              ref={primaryRef}
              variant="default"
              size="lg"
              fullWidth
              leftIcon={<EyesIcon />}
            >
              <Link href={buildItemUrl(token.tokenId)} onClick={onClose}>
                {t('viewNft')}
              </Link>
            </Button>
            <TokenShareActions tokenId={token.tokenId} />
          </div>
        </div>
      </div>

      {/* Smoke background, faded in grey then coloured (MintDialogContent pattern) */}
      {shouldMountNorosi && (
        <div
          className={cn(
            'pointer-events-none absolute inset-0 transition-all duration-500 ease-out',
            isNorosiVisible ? 'opacity-60' : 'opacity-0',
            isColorReady ? '' : 'grayscale',
          )}
        >
          <LazyNorosi2D
            gradientColors={gradientColors}
            gradientPositions={NOROSI_MODAL_DEFAULTS.GRADIENT_POSITIONS}
            groupHeightRatio={NOROSI_GROUP_HEIGHT_RATIOS.SINGLE}
            scrollTargetSelector={null}
            containerized={true}
            disableScroll={true}
            strokeWidth={NOROSI_MODAL_DEFAULTS.STROKE_WIDTH}
            linesCount={NOROSI_MODAL_DEFAULTS.DEFAULT_LINES_COUNT}
            lineSpread={NOROSI_MODAL_DEFAULTS.LINE_SPREAD}
            className="z-0"
          />
        </div>
      )}
    </div>
  );
}

// Re-export the type for consumers
export type { MintAnimationData };
