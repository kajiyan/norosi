'use client';

import { useEffect, useId } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSelector } from 'react-redux';
import { cn } from '@/lib/cn';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/Dialog/Dialog';
import { Button } from '@/components/ui/Button';
import { Genkouyoushi, type GenkouyoushiHandle } from '@/components/features/Genkouyoushi';
import { LocationStatus } from '@/components/features/LocationStatus';
import { MintSubmitStatus } from '@/components/features/MintSubmitStatus';
import { selectLocationUiStatus } from '@/lib/slices/sensorSlice';
import { useNorosiDialogAnimation, useNorosiScrollAnimation } from '@/hooks';
import {
  NOROSI_ANIMATION_TIMING,
  NOROSI_MODAL_DEFAULTS,
  NOROSI_GROUP_HEIGHT_RATIOS,
} from '@/lib/constants/norosiAnimation';
import { mintPrivacyDisclosure } from '@/lib/constants/mintPrivacyDisclosure';

// Dynamic import to avoid SSR issues with Paper.js canvas
const Norosi2D = dynamic(
  () => import('@/components/features/Norosi2D/Norosi2D').then((mod) => mod.Norosi2D),
  { ssr: false },
);

interface RelayMintDialogContentProps {
  isOpen: boolean;
  onClose: () => void;
  text: string;
  onTextChange: (text: string) => void;
  onSubmit: () => void;
  canSubmit: boolean;
  isSubmitting: boolean;
  /**
   * Whether this relay submits on-chain (ChainMintModal → real tx) or off-chain
   * ephemeral (NewMintModal "Light to Relay" → /api/signals). Drives the privacy
   * disclosure copy (#312). NOTE: not the same as "wallet connected" — an off-chain
   * relay can fire with a connected wallet (signal-parent in range).
   */
  isOnChain: boolean;
  /** Token ID being relayed from */
  refTokenId: string;
  /** Parent token's colorIndex (0-12) for wave color */
  parentColorIndex: number | null;
  /** New token's colorIndex (from weather) for wave color */
  newColorIndex: number | null;
  /** Parent token's refCount for wave count calculation */
  parentRefCount: number;
  /** Submit button label (default: "Mint to Relay") */
  submitLabel?: string;
  /**
   * Wrong-network recovery: when true (on-chain relay on the wrong wallet chain),
   * the primary button becomes "Switch network" and calls onSwitchNetwork instead
   * of onSubmit. Submitting always takes priority over the switch action. Always
   * false for the off-chain "Light to Relay" path.
   */
  showSwitchNetwork: boolean;
  /** Switch the wallet to the app's target chain (single-flight; from useTargetChainSwitch). */
  onSwitchNetwork: () => void;
  /** True while the chain switch is in flight. */
  isSwitching: boolean;
  /** Submitted transaction exists, but its receipt could not be authoritatively read. */
  transactionStatusMessage?: string;
  /** Read-only receipt reconciliation; never re-submits the mint transaction. */
  onRecheckTransaction?: () => void;
  /** iOS composition-safe mode: prepareSubmit() を親（modal）へ中継する */
  genkouyoushiRef?: React.Ref<GenkouyoushiHandle>;
  /** iOS composition-safe mode: 変換中テキスト有無の通知を親へ中継する */
  onDraftStateChange?: (hasDraft: boolean) => void;
}

/**
 * RelayMintDialogContent Component
 *
 * Dialog content for relay (chain) minting with Norosi2D wave background.
 * Shows transition animation from parent wave to new wave.
 *
 * Features:
 * - Shows reference token info
 * - Relay-specific instructions
 * - "Mint to Relay" button label
 * - Norosi2D background with parent→new scroll animation
 */
export function RelayMintDialogContent({
  isOpen,
  onClose,
  text,
  onTextChange,
  onSubmit,
  canSubmit,
  isSubmitting,
  isOnChain,
  refTokenId,
  parentColorIndex,
  newColorIndex,
  parentRefCount: _parentRefCount, // Phase 2: used for per-group wave count
  submitLabel = 'Mint to Relay',
  showSwitchNetwork,
  onSwitchNetwork,
  isSwitching,
  transactionStatusMessage,
  onRecheckTransaction,
  genkouyoushiRef,
  onDraftStateChange,
}: RelayMintDialogContentProps) {
  // Location gates the input: no fresh position → the paper is overlaid and
  // the textarea is disabled (typing into it would only be rejected at submit)
  const locationReady = useSelector(selectLocationUiStatus) === 'ready';

  // Stable, instance-unique id linking the textarea to its instruction copy
  // (aria-describedby). useId() avoids a duplicate-id collision if this relay
  // dialog and another mint dialog are open at once (Issue #214).
  const instructionsId = useId();

  // Calculate wave counts (Fumi.sol-based)
  // Phase 1: Both groups use newWaveCount (3) since new token has refCount=0
  // Phase 2 (future): Use per-group wave counts with parentWaveCount = getWaveCountFromRefs(parentRefCount)
  const newWaveCount = 3;

  // Norosi2D animation state management via shared hook (handles color capture and phased animation)
  const { shouldMountNorosi, isNorosiVisible, isColorReady, gradientColors } =
    useNorosiDialogAnimation({
      isOpen,
      colorConfig: { variant: 'dual', parentColorIndex, newColorIndex },
    });

  // Scroll animation via shared hook (includes RAF cleanup to fix rapid open/close bug)
  const {
    norosiRef,
    isNorosi2DReady,
    hasInitialPosition,
    hasAnimated,
    setInitialPosition,
    startAnimation,
    reset: resetScrollAnimation,
    handleNorosi2DReady,
  } = useNorosiScrollAnimation();

  // Reset scroll animation when dialog closes
  useEffect(() => {
    if (!isOpen) {
      resetScrollAnimation();
    }
  }, [isOpen, resetScrollAnimation]);

  // Set initial view position to parent wave when Norosi2D is visible AND ready
  useEffect(() => {
    if (isNorosiVisible && isNorosi2DReady && !hasInitialPosition) {
      setInitialPosition();
    }
  }, [isNorosiVisible, isNorosi2DReady, hasInitialPosition, setInitialPosition]);

  // Start scroll animation after color reveal and initial position is set
  useEffect(() => {
    if (isColorReady && hasInitialPosition && !hasAnimated) {
      const timer = setTimeout(() => {
        startAnimation();
      }, NOROSI_ANIMATION_TIMING.SCROLL_ANIMATION_DELAY_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [isColorReady, hasInitialPosition, hasAnimated, startAnimation]);

  // Prevent closing while submitting
  const handleOpenChange = (open: boolean) => {
    if (!open && !isSubmitting) {
      onClose();
    }
  };

  // Primary-button priority: submitting > network switch > normal submit. The
  // switch action only surfaces while NOT submitting, so an in-flight relay keeps
  // its spinner and can't be replaced mid-flight.
  const showNetworkSwitchAction = showSwitchNetwork && !isSubmitting;

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={!isSubmitting}
        className="p-0"
        onPointerDownOutside={(e) => {
          if (isSubmitting) {
            e.preventDefault();
          }
        }}
        onEscapeKeyDown={(e) => {
          if (isSubmitting) {
            e.preventDefault();
          }
        }}
      >
        {/* Hidden title for accessibility */}
        <DialogTitle className="sr-only">Relay a signal</DialogTitle>

        {/* Internal wrapper - establishes containing block for Norosi2D */}
        <div className="relative w-full overflow-hidden">
          {/* Body - centered with Genkouyoushi medium width (300px) */}
          {/* z-[1] ensures content is above Norosi2D but below Dialog's close button */}
          <div className="py-6 flex justify-center relative z-[1]">
            <div className="w-[300px] flex flex-col gap-2">
              {/* Reference info */}
              <div className="text-sm text-gray-400">
                Relaying from #<span className="font-mono">{refTokenId}</span>
              </div>

              {/* Instructions - left aligned */}
              <p id={instructionsId} className="text-base text-gray-500 leading-relaxed pr-6">
                You&apos;re about to relay a signal from this location. Enter your message to
                continue the chain.
              </p>

              {/* Genkouyoushi (medium size) with the location overlay layered
                  on top: until a fresh position is acquired the paper is
                  hatched (inactive) and the textarea is disabled, so the user
                  never types a message that submit would only reject. The
                  overlay hides itself once location is ready. */}
              <div className="relative">
                <Genkouyoushi
                  ref={genkouyoushiRef}
                  size="medium"
                  value={text}
                  onChange={onTextChange}
                  onDraftStateChange={onDraftStateChange}
                  textareaProps={{
                    disabled: isSubmitting || !locationReady,
                    placeholder: '',
                    'aria-label': 'Message',
                    'aria-describedby': instructionsId,
                  }}
                />
                <LocationStatus id="relay-location-status" />
              </div>

              {/* Screen-reader announcement of the submit lock (Issue #214) */}
              <MintSubmitStatus active={isSubmitting} />

              {transactionStatusMessage && (
                <div className="rounded-md bg-yellow-100 p-3 text-sm text-yellow-900" role="alert">
                  <p>{transactionStatusMessage}</p>
                  {onRecheckTransaction && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onRecheckTransaction}
                      className="mt-2 w-full"
                    >
                      Check transaction status
                    </Button>
                  )}
                </div>
              )}

              {/* Privacy disclosure (Issue #61/#312) — disclosed at the point of
                  personal-data collection per GDPR Art. 13. Conditional + shared with
                  MintDialogContent via mintPrivacyDisclosure(): on-chain when relaying via
                  ChainMintModal, off-chain (temporary signal) for the NewMintModal
                  "Light to Relay" path — hence the isOnChain prop.
                  The /privacy link was restored in #156 once the redesigned
                  page shipped. */}
              <p
                data-testid="mint-privacy-disclosure"
                className="text-xs text-gray-500 leading-snug"
              >
                {mintPrivacyDisclosure(isOnChain)}{' '}
                <Link
                  href="/privacy"
                  aria-disabled={isSubmitting ? true : undefined}
                  className={cn(
                    'underline underline-offset-2 rounded-sm hover:text-gray-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500',
                    isSubmitting && 'cursor-not-allowed pointer-events-none',
                  )}
                  onClick={(e) => {
                    // Modal state lives in the persistent root ClientLayout, so a
                    // soft navigation alone would leave this dialog overlaying
                    // /privacy. Close it before following the link (same path as
                    // Cancel); while submitting, block the navigation entirely —
                    // the same invariant as backdrop/Escape (the guard also covers
                    // keyboard activation, which pointer-events-none does not).
                    // next/link runs this handler first and skips navigation when
                    // defaultPrevented.
                    if (isSubmitting) {
                      e.preventDefault();
                      return;
                    }
                    // Modified clicks (cmd/ctrl/shift/alt, non-left button) open
                    // /privacy in a new tab — next/link leaves them to the
                    // browser — so keep this dialog and the draft in this tab.
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                      return;
                    }
                    onClose();
                  }}
                >
                  Read the Privacy Policy
                </Link>
                .
              </p>

              {/* Button Group - 4:6 ratio (Cancel 40%, Submit 60%) */}
              <div className="flex gap-2">
                <Button
                  className="basis-2/5"
                  variant="outline"
                  size="sm"
                  onClick={onClose}
                  disabled={isSubmitting}
                >
                  Cancel
                </Button>
                <Button
                  className="basis-3/5"
                  variant="default"
                  size="sm"
                  onClick={showNetworkSwitchAction ? onSwitchNetwork : onSubmit}
                  disabled={showNetworkSwitchAction ? isSwitching : !canSubmit}
                  isLoading={showNetworkSwitchAction ? isSwitching : isSubmitting}
                  // Switch action is unrelated to the location status, so drop the
                  // aria-describedby link while showing it.
                  aria-describedby={showNetworkSwitchAction ? undefined : 'relay-location-status'}
                >
                  {showNetworkSwitchAction ? 'Switch network' : submitLabel}
                </Button>
              </div>
            </div>
          </div>

          {/* Norosi2D background - wave animation with parent→new scroll transition */}
          {/* Two-phase animation: 1) fade-in with grayscale, 2) transition to color, 3) scroll */}
          {/* pointer-events-none ensures close button remains clickable */}
          {shouldMountNorosi && (
            <div
              className={cn(
                'absolute inset-0 transition-all duration-500 ease-out pointer-events-none',
                isNorosiVisible ? 'opacity-60' : 'opacity-0',
                isColorReady ? '' : 'grayscale',
              )}
            >
              <Norosi2D
                ref={norosiRef}
                gradientColors={gradientColors}
                gradientPositions={NOROSI_MODAL_DEFAULTS.GRADIENT_POSITIONS}
                groupHeightRatio={NOROSI_GROUP_HEIGHT_RATIOS.DUAL}
                scrollTargetSelector={null}
                containerized={true}
                disableScroll={true}
                strokeWidth={NOROSI_MODAL_DEFAULTS.STROKE_WIDTH}
                linesCount={newWaveCount} // Phase 1: Both groups use new wave count
                lineSpread={NOROSI_MODAL_DEFAULTS.LINE_SPREAD}
                onReady={handleNorosi2DReady}
                className="z-0"
              />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
