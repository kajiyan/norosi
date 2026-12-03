'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { useSelector } from 'react-redux';
import { cn } from '@/lib/cn';
import { getChainName } from '@/lib/chain/chainUtils';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/Dialog/Dialog';
import { Button } from '@/components/ui/Button';
import { Genkouyoushi, type GenkouyoushiHandle } from '@/components/features/Genkouyoushi';
import { LazyNorosi2D } from '@/components/features/Norosi2D/lazy';
import { LocationStatus } from '@/components/features/LocationStatus';
import { MintSubmitStatus } from '@/components/features/MintSubmitStatus';
import { selectLocationUiStatus } from '@/lib/slices/sensorSlice';
import { useNorosiDialogAnimation, useEffectiveWeatherColorIndex } from '@/hooks';
import { NOROSI_MODAL_DEFAULTS, NOROSI_GROUP_HEIGHT_RATIOS } from '@/lib/constants/norosiAnimation';

interface MintDialogContentProps {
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
  isWalletConnected: boolean;
  /**
   * Wrong-network recovery: when true (on-chain mint on the wrong wallet chain),
   * the primary button becomes "Switch network" and calls onSwitchNetwork instead
   * of onSubmit. Submitting always takes priority over the switch action.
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
 * MintDialogContent Component
 *
 * Main mint form dialog based on Figma design (node 220983-6976).
 * Features:
 * - Video area at top (200px height)
 * - Instructions text
 * - Genkouyoushi input (medium size)
 * - Cancel and Mint buttons (small)
 *
 * This component should NOT display mint/transaction errors - those are shown
 * in a separate MintErrorDialog. Location-acquisition status (incl. permission
 * denial) IS shown inline via LocationStatus, since it gates the submit button.
 */
export function MintDialogContent({
  isOpen,
  onClose,
  text,
  onTextChange,
  onSubmit,
  canSubmit,
  isSubmitting,
  canCancel = false,
  isWalletConnected,
  showSwitchNetwork,
  onSwitchNetwork,
  isSwitching,
  transactionStatusMessage,
  onRecheckTransaction,
  genkouyoushiRef,
  onDraftStateChange,
}: MintDialogContentProps) {
  const t = useTranslations('Mint');

  // Location gates the input: no fresh position → the paper is overlaid and
  // the textarea is disabled (typing into it would only be rejected at submit)
  const locationReady = useSelector(selectLocationUiStatus) === 'ready';

  // Stable, instance-unique id linking the textarea to its instruction copy
  // (aria-describedby). useId() avoids a duplicate-id collision if this dialog
  // and ChainMintModal's relay dialog are open at once (Issue #214).
  const instructionsId = useId();
  // Says why the primary button switches networks (its short ja label has no object).
  const wrongNetworkId = useId();

  // Centralized hook handles wallet state + weather fetch status
  const effectiveColorIndex = useEffectiveWeatherColorIndex();

  // Norosi2D animation state management via shared hook
  const { shouldMountNorosi, isNorosiVisible, isColorReady, gradientColors } =
    useNorosiDialogAnimation({
      isOpen,
      colorConfig: { variant: 'single', colorIndex: effectiveColorIndex },
    });

  // Prevent closing while submitting
  const handleOpenChange = (open: boolean) => {
    if (!open && !isSubmitting) {
      onClose();
    }
  };

  // Button label based on wallet connection
  const buttonLabel = isWalletConnected ? t('dialog.submit.mint') : t('dialog.submit.light');

  // Primary-button priority: submitting > network switch > normal submit. A
  // wrong-network state only surfaces the switch action while NOT submitting, so
  // an in-flight mint keeps its spinner and can't be replaced mid-flight.
  const showNetworkSwitchAction = showSwitchNetwork && !isSubmitting;

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={!isSubmitting}
        className="p-0"
        onPointerDownOutside={(e) => {
          // Prevent backdrop click from closing during submitting
          if (isSubmitting) {
            e.preventDefault();
          }
        }}
        onEscapeKeyDown={(e) => {
          // Prevent escape key from closing during submitting
          if (isSubmitting) {
            e.preventDefault();
          }
        }}
      >
        {/* Hidden title for accessibility */}
        <DialogTitle className="sr-only">
          {isWalletConnected ? t('dialog.aria.titleMint') : t('dialog.aria.titleLight')}
        </DialogTitle>

        {/* Internal wrapper - establishes containing block for Norosi2D */}
        <div className="relative w-full overflow-hidden">
          {/* Body - centered with Genkouyoushi medium width (300px) */}
          {/* z-[1] ensures content is above Norosi2D but below Dialog's close button */}
          <div className="py-6 flex justify-center relative z-[1]">
            <div className="w-[300px] flex flex-col gap-2">
              {/* Instructions - left aligned */}
              {/* pre-line: the ja copy puts each sentence on its own line */}
              <p
                id={instructionsId}
                className="text-base text-gray-500 leading-relaxed pr-6 whitespace-pre-line"
              >
                {t('dialog.instructions')}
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
                <LocationStatus id="mint-location-status" />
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
                      {t('form.checkTransaction')}
                    </Button>
                  )}
                </div>
              )}

              {/* Privacy disclosure (Issue #61) — disclosed at the point of
                  personal-data collection per GDPR Art. 13. Wording is
                  conditional because this modal is reused for two flows:
                  - Wallet connected → on-chain Mint (data is immutable)
                  - Wallet disconnected → off-chain Light post (ephemeral signal)
                  The /privacy link was restored in #156 once the redesigned
                  page shipped. Copy: Mint.privacy.* (en mirrors lib/constants/mintPrivacyDisclosure.ts). */}
              <p
                data-testid="mint-privacy-disclosure"
                className="text-xs text-gray-500 leading-snug"
              >
                {t.rich(isWalletConnected ? 'privacy.onchain' : 'privacy.offchain', {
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
              {isWalletConnected && (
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
                    showNetworkSwitchAction ? wrongNetworkId : 'mint-location-status'
                  }
                  // ja shows a short visible label (it must fit beside the spinner);
                  // the full wording, which contains it, is the accessible name.
                  aria-label={showNetworkSwitchAction ? t('form.aria.switchNetwork') : undefined}
                >
                  {showNetworkSwitchAction ? t('form.switchNetwork') : buttonLabel}
                </Button>
              </div>
            </div>
          </div>

          {/* Norosi2D background - wave animation with weather-based colors */}
          {/* Two-phase animation: 1) fade-in with grayscale, 2) transition to color */}
          {/* pointer-events-none ensures close button remains clickable */}
          {shouldMountNorosi && (
            <div
              className={cn(
                'absolute inset-0 transition-all duration-500 ease-out pointer-events-none',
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
      </DialogContent>
    </Dialog>
  );
}
