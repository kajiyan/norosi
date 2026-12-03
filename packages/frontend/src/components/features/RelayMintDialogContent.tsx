'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { useSelector } from 'react-redux';
import { cn } from '@/lib/cn';
import { getChainName } from '@/lib/chain/chainUtils';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/Dialog/Dialog';
import { Button } from '@/components/ui/Button';
import { Genkouyoushi, type GenkouyoushiHandle } from '@/components/features/Genkouyoushi';
import { LocationStatus } from '@/components/features/LocationStatus';
import { MintSubmitStatus } from '@/components/features/MintSubmitStatus';
import { selectLocationUiStatus } from '@/lib/slices/sensorSlice';
import { LazyNorosi2D } from '@/components/features/Norosi2D/lazy';
import { MintedTokenCard } from '@/components/features/MintedTokenCard';
import { useNorosiDialogAnimation, usePrefersReducedMotion } from '@/hooks';
import { NOROSI_ANIMATION_TIMING, NOROSI_MODAL_DEFAULTS } from '@/lib/constants/norosiAnimation';
import { formatMintTimestamp } from '@/lib/date';
import type { ProcessedToken } from '@/types/mapTypes';
import type { Norosi2DRef } from '@/components/features/Norosi2D/types';
import { isSignalId } from '@/utils/signalId';

interface RelayMintDialogContentProps {
  isOpen: boolean;
  onClose: () => void;
  text: string;
  onTextChange: (text: string) => void;
  onSubmit: () => void;
  canSubmit: boolean;
  isSubmitting: boolean;
  /**
   * Keep the Cancel button usable while submitting. True only while a SIWE attempt is
   * pending (nothing on-chain has started), so a mobile deep link the browser dropped is
   * not a dead end: Cancel closes the form; the wallet prompt stays answerable and the next
   * submit waits on that same prompt.
   */
  canCancel?: boolean;
  /**
   * Whether this relay submits on-chain (ChainMintModal → real tx) or off-chain
   * ephemeral (NewMintModal "Light to Relay" → /api/signals). Drives the submit label
   * ("Mint to Relay" / "Light to Relay") and the privacy disclosure copy (#312).
   * NOTE: not the same as "wallet connected" — an off-chain relay can fire with a
   * connected wallet (signal-parent in range).
   */
  isOnChain: boolean;
  /** Token ID being relayed from */
  refTokenId: string;
  /** The beacon being relayed from: its paper is shown below the new one and scrolled past */
  parentToken: ProcessedToken | null;
  /** Parent token's colorIndex (0-12) for wave color */
  parentColorIndex: number | null;
  /** New token's colorIndex (from weather) for wave color */
  newColorIndex: number | null;
  /** Parent token's refCount for wave count calculation */
  parentRefCount: number;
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
 * - "Mint to Relay" / "Light to Relay" button label (from isOnChain)
 * - The relay source's paper below the new one; the whole strip (papers + smoke)
 *   scrolls up from the source to the new paper
 */
export function RelayMintDialogContent({
  isOpen,
  onClose,
  text,
  onTextChange,
  onSubmit,
  canSubmit,
  isSubmitting,
  canCancel = false,
  isOnChain,
  refTokenId,
  parentToken,
  parentColorIndex,
  newColorIndex,
  parentRefCount: _parentRefCount, // Phase 2: used for per-group wave count
  showSwitchNetwork,
  onSwitchNetwork,
  isSwitching,
  transactionStatusMessage,
  onRecheckTransaction,
  genkouyoushiRef,
  onDraftStateChange,
}: RelayMintDialogContentProps) {
  const t = useTranslations('Mint');
  const submitLabel = isOnChain ? t('relay.submit.mint') : t('relay.submit.light');

  // Location gates the input: no fresh position → the paper is overlaid and
  // the textarea is disabled (typing into it would only be rejected at submit)
  const locationReady = useSelector(selectLocationUiStatus) === 'ready';

  // Stable, instance-unique id linking the textarea to its instruction copy
  // (aria-describedby). useId() avoids a duplicate-id collision if this relay
  // dialog and another mint dialog are open at once (Issue #214).
  const instructionsId = useId();
  // Says why the primary button switches networks (its short ja label has no object).
  const wrongNetworkId = useId();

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

  // The dialog is a window onto a tall strip: the new paper on top, the source's
  // paper below. It opens on the source and the strip slides up to the new paper.
  // The smoke stays a window-sized canvas behind it whose world is as tall as the
  // strip; one animation frame moves the strip and the smoke's view together.
  // Heights: n = new section (also the window height), s = source section (min-height n).
  const [newEl, setNewEl] = useState<HTMLDivElement | null>(null);
  const [srcEl, setSrcEl] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ n: 0, s: 0 });
  const [phase, setPhase] = useState<'source' | 'sliding' | 'settled'>('source');
  const reducedMotion = usePrefersReducedMotion();
  // No source (token evicted from the map store) → nothing to slide from. Under reduced
  // motion the dialog opens on the new paper, so the source is never drawn at all.
  const canSlide = parentToken !== null && !reducedMotion;
  // Decided when the dialog opens (reset below) and only ever switched off until the
  // next opening: a source that turns up — or comes back — while it is open must not
  // (re)start the slide and make the form the user is in inert. Losing the source (or
  // turning on reduced motion) stops it for the rest of this opening.
  const [slideOnOpen, setSlideOnOpen] = useState(canSlide);
  if (slideOnOpen && !canSlide) setSlideOnOpen(false);
  const slides = slideOnOpen && canSlide;

  // Layout effect: the measurement lands before paint, so the strip never flashes
  // at the wrong offset. Keyed on isOpen too: reopening during the exit fade keeps
  // the same elements mounted, and must still re-measure. The observer follows
  // later height changes (network/transaction notices) and is absent under jsdom.
  useLayoutEffect(() => {
    if (!isOpen || !newEl) return;
    const measure = () => setSize({ n: newEl.offsetHeight, s: srcEl?.offsetHeight ?? 0 });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(newEl);
    if (srcEl) observer.observe(srcEl);
    return () => observer.disconnect();
  }, [isOpen, newEl, srcEl]);

  // Reset when the dialog opens, not when it closes: the content stays as it was
  // through the exit fade (reset during render, not in an effect)
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setPhase('source');
      setSlideOnOpen(canSlide);
    }
  }

  // Slide on a fixed clock from opening that matches the smoke's reveal (mount →
  // fade-in → color → pause), not on the smoke's own state: a smoke that can't start
  // (no parent color) must not leave the inputs stranded off-screen.
  const measured = size.n > 0;
  useEffect(() => {
    if (!isOpen || !slides) return;
    const start =
      NOROSI_ANIMATION_TIMING.INIT_DELAY_MS +
      NOROSI_ANIMATION_TIMING.GRAYSCALE_DURATION_MS +
      NOROSI_ANIMATION_TIMING.SCROLL_ANIMATION_DELAY_MS;
    // Only the start: the slide ends on its own animation clock (below), so a late first
    // frame never gets cut short or skipped by a separate end timer
    const toSliding = setTimeout(() => setPhase('sliding'), start);
    return () => clearTimeout(toSliding);
  }, [isOpen, slides]);

  // How far the strip is scrolled up (0 = the new paper). Start: the source section
  // centered in the window. While sliding, the animation frame below owns the value.
  const startOffset = size.n + (size.s - size.n) / 2;
  const animating = slides && phase === 'sliding';
  const restOffset = slides && phase === 'source' ? startOffset : 0;

  const stripRef = useRef<HTMLDivElement>(null);
  const norosiRef = useRef<Norosi2DRef>(null);
  const sizeRef = useRef(size);
  const restOffsetRef = useRef(restOffset);
  const animatingRef = useRef(animating);
  useLayoutEffect(() => {
    sizeRef.current = size;
    restOffsetRef.current = restOffset;
    animatingRef.current = animating;
  });
  // The strip's transform and the smoke's view centre, from one offset
  const applyOffset = useCallback((offset: number) => {
    if (stripRef.current) stripRef.current.style.transform = `translateY(${-offset}px)`;
    norosiRef.current?.setViewCenterY(offset + sizeRef.current.n / 2);
  }, []);
  // At rest the strip's transform comes from render; keep the smoke's view on it too
  // (also once the smoke is ready, and when the heights change). Norosi2D calls onReady
  // again whenever its height changes; while sliding the animation frame owns the view.
  const handleNorosiReady = useCallback(() => {
    if (animatingRef.current) return;
    norosiRef.current?.setViewCenterY(restOffsetRef.current + sizeRef.current.n / 2);
  }, []);
  useLayoutEffect(() => {
    if (!animating) handleNorosiReady();
  }, [animating, restOffset, size.n, size.s, handleNorosiReady]);
  // The slide: same duration and easing as before (cubic ease-in-out), started by the
  // phase timer above and timed from its first frame. Layout effect, so its first frame
  // lands before paint.
  useLayoutEffect(() => {
    if (!animating) return;
    const from = startOffset;
    let t0: number | null = null; // the first frame's timestamp
    let raf = 0;
    const step = (now: number) => {
      t0 ??= now;
      const p = Math.min(1, (now - t0) / NOROSI_ANIMATION_TIMING.SCROLL_ANIMATION_DURATION_MS);
      const eased = p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
      applyOffset(from * (1 - eased));
      // The last frame settles the dialog (inputs back in reach). A tab hidden mid-slide
      // comes back past the end and settles at once; one hidden before the first frame
      // plays the slide when it comes back.
      if (p < 1) raf = requestAnimationFrame(step);
      else setPhase('settled');
    };
    applyOffset(from);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // startOffset is read when the slide starts, not followed during it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animating, applyOffset]);
  // Until the slide ends the new section is (partly) off-screen: keep keyboard
  // focus and taps out of it. The close button and Escape still work. Inert from the
  // first render, not once measured: Radix auto-focuses on open, and an inert applied
  // after that would blur the focused control to <body>.
  const inputsInert = slides && phase !== 'settled';
  // Smoke groups, in window heights, follow the strip: index 0 (bottom) = source,
  // 1 (top) = new. Not sliding (reduced motion — without a parent there is no parent
  // color, so no smoke at all): only the new group, as tall as the window.
  const groupHeightRatio = useMemo(
    () => (slides ? [size.s / size.n, 1] : [1]),
    [slides, size.n, size.s],
  );
  const smokeColors = useMemo(
    () => (slides ? gradientColors : gradientColors.slice(-1)),
    [slides, gradientColors],
  );
  const sourceTreeIndex =
    parentToken && isSignalId(parentToken.id) ? undefined : parentToken?.treeIndex;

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
        <DialogTitle className="sr-only">{t('relay.aria.title')}</DialogTitle>

        {/* The location status is announced from out here, by the one live region for this
            dialog: the overlay on the paper sits in the inert section while the strip slides
            (inert leaves the accessibility tree), just as location is being fetched. */}
        <LocationStatus announceOnly />

        {/* Window onto the strip, as tall as the new section. overflow-clip (not
            hidden): a clipped box can't be scrolled, so focusing the textarea while
            it is still above the window can't shift the strip. */}
        <div className="relative w-full overflow-clip" style={{ height: size.n || undefined }}>
          {/* Norosi2D background - a window-sized canvas; its view follows the strip */}
          {/* Two-phase reveal: 1) fade-in with grayscale, 2) transition to color */}
          {/* pointer-events-none ensures close button remains clickable */}
          {shouldMountNorosi && measured && parentToken && (
            <div
              className={cn(
                'absolute inset-0 transition-all duration-500 ease-out pointer-events-none',
                isNorosiVisible ? 'opacity-60' : 'opacity-0',
                isColorReady ? '' : 'grayscale',
              )}
            >
              <LazyNorosi2D
                ref={norosiRef}
                onReady={handleNorosiReady}
                gradientColors={smokeColors}
                gradientPositions={NOROSI_MODAL_DEFAULTS.GRADIENT_POSITIONS}
                groupHeightRatio={groupHeightRatio}
                scrollTargetSelector={null}
                containerized={true}
                disableScroll={true}
                strokeWidth={NOROSI_MODAL_DEFAULTS.STROKE_WIDTH}
                linesCount={newWaveCount} // Phase 1: Both groups use new wave count
                lineSpread={NOROSI_MODAL_DEFAULTS.LINE_SPREAD}
                className="z-0"
              />
            </div>
          )}
          {/* Strip - slides up from the source to the new paper. Hidden until measured.
              While sliding, the animation frame sets its transform (render leaves it). */}
          <div
            ref={stripRef}
            className={cn('relative', !measured && 'invisible')}
            style={{ transform: animating ? undefined : `translateY(${-restOffset}px)` }}
          >
            {/* Body - centered with Genkouyoushi medium width (300px) */}
            {/* z-[1] ensures content is above Norosi2D but below Dialog's close button */}
            <div
              ref={setNewEl}
              inert={inputsInert}
              className="py-6 flex justify-center relative z-[1]"
            >
              <div className="w-[300px] flex flex-col gap-2">
                {/* Reference info */}
                <div className="text-sm text-gray-400">
                  {t.rich('relay.from', {
                    // A temporary beacon's id is an internal sig_ id (same test as signalSlice);
                    // ja names the kind instead of printing it.
                    isSignal: isSignalId(refTokenId) ? 'yes' : 'no',
                    id: refTokenId,
                    mono: (chunks) => <span className="font-mono">{chunks}</span>,
                  })}
                </div>

                {/* Instructions - left aligned */}
                {/* pre-line: the ja copy puts each sentence on its own line */}
                <p
                  id={instructionsId}
                  className="text-base text-gray-500 leading-relaxed pr-6 whitespace-pre-line"
                >
                  {t('relay.instructions')}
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
                      'aria-label': t('form.aria.message'),
                      'aria-describedby': instructionsId,
                    }}
                  />
                  <LocationStatus id="relay-location-status" live={false} />
                </div>

                {/* Screen-reader announcement of the submit lock (Issue #214) */}
                <MintSubmitStatus active={isSubmitting} />

                {transactionStatusMessage && (
                  <div
                    className="rounded-md bg-yellow-100 p-3 text-sm text-yellow-900"
                    role="alert"
                  >
                    <p>{transactionStatusMessage}</p>
                    {onRecheckTransaction && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={onRecheckTransaction}
                        className="mt-2 w-full"
                      >
                        {t('form.checkTransaction')}
                      </Button>
                    )}
                  </div>
                )}

                {/* Privacy disclosure (Issue #61/#312) — disclosed at the point of
                  personal-data collection per GDPR Art. 13. Conditional + shared with
                  MintDialogContent via Mint.privacy.* (en mirrors
                  lib/constants/mintPrivacyDisclosure.ts): on-chain when relaying via
                  ChainMintModal, off-chain (temporary signal) for the NewMintModal
                  "Light to Relay" path — hence the isOnChain prop.
                  The /privacy link was restored in #156 once the redesigned
                  page shipped. */}
                <p
                  data-testid="mint-privacy-disclosure"
                  className="text-xs text-gray-500 leading-snug"
                >
                  {t.rich(isOnChain ? 'privacy.onchain' : 'privacy.offchain', {
                    link: (chunks) => (
                      <Link
                        href="/privacy"
                        // A new tab, so this dialog and the draft stay here: the policy is
                        // a plain page with no way back to them.
                        target="_blank"
                        aria-disabled={isSubmitting ? true : undefined}
                        className={cn(
                          'underline underline-offset-2 rounded-sm hover:text-gray-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500',
                          isSubmitting && 'cursor-not-allowed pointer-events-none',
                        )}
                        onClick={(e) => {
                          // While submitting, block the link — the same invariant as
                          // backdrop/Escape (this also covers keyboard activation, which
                          // pointer-events-none does not).
                          if (isSubmitting) e.preventDefault();
                        }}
                      >
                        {chunks}
                      </Link>
                    ),
                  })}
                </p>

                {/* On-chain only: minting is free, but the wallet asks for gas in POL. */}
                {isOnChain && (
                  <p data-testid="mint-gas-note" className="text-xs text-gray-500 leading-snug">
                    {t('form.gasNote')}
                  </p>
                )}

                {showNetworkSwitchAction && (
                  <p id={wrongNetworkId} className="text-xs text-gray-600 leading-snug">
                    {t('form.wrongNetwork', { chain: getChainName() })}
                  </p>
                )}

                {/* Button Group - 4:6 ratio (Cancel 40%, Submit 60%) */}
                <div className="flex gap-2">
                  <Button
                    className="basis-2/5"
                    variant="outline"
                    size="sm"
                    onClick={onClose}
                    disabled={isSubmitting && !canCancel}
                  >
                    {t('form.cancel')}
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
                    aria-describedby={
                      showNetworkSwitchAction ? wrongNetworkId : 'relay-location-status'
                    }
                    // ja shows a short visible label (it must fit beside the spinner);
                    // the full wording, which contains it, is the accessible name.
                    aria-label={showNetworkSwitchAction ? t('form.aria.switchNetwork') : undefined}
                  >
                    {showNetworkSwitchAction ? t('form.switchNetwork') : submitLabel}
                  </Button>
                </div>
              </div>
            </div>

            {/* Relay source - decorative: relay.from already names it for AT */}
            {slides && parentToken && (
              <div
                ref={setSrcEl}
                aria-hidden="true"
                className="relative z-[1] flex flex-col items-center justify-center"
                style={{ minHeight: size.n }}
              >
                {/* The same card as the post-mint result (#394) */}
                <MintedTokenCard
                  treeIndex={sourceTreeIndex}
                  message={parentToken.message}
                  date={formatMintTimestamp(parentToken.createdAtTimestamp)}
                />
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
