'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';
import { Button } from '@/components/ui/Button';
import { getBarClearance } from '@/constants/layout';
import {
  dismissMetaMaskHandoff,
  getMetaMaskHandoffSnapshot,
  hideMetaMaskHandoff,
  retryMetaMaskHandoff,
  subscribeMetaMaskHandoff,
} from '@/lib/wallet/metaMaskHandoff';

/**
 * "Approve in MetaMask" card for a pending SDK deep link (see lib/wallet/metaMaskHandoff.ts,
 * which owns the hint timer; the request's owner dismisses the card when the wallet answers).
 * Global on purpose: whatever request the SDK asked to open (connect, chain switch, SIWE
 * signature, mint transaction), this offers the tap the browser demanded.
 *
 * - Above RainbowKit's modal (z-index 2147483646): its mobile "Continue in MetaMask" screen
 *   has no retry control of its own.
 * - `pointer-events-auto`: while a mint dialog (Radix, modal) is open, Radix sets
 *   `pointer-events: none` on <body> and restores it only inside the dialog; the card is
 *   mounted outside that portal, so it restores its own. (Keyboard focus stays trapped in
 *   the dialog; the card is a touch affordance for a phone.)
 * - Just above the floating Bar so the two never share a tap.
 * - Only the sentence is a live region; the buttons stay outside it so a screen reader is
 *   not re-read the controls on every change.
 * - Close only hides the card: the request is still pending, and a re-tap on its own control
 *   (Switch network) or a re-submit brings the card and the app back.
 */
export function MetaMaskHandoffCard() {
  const handoff = useSyncExternalStore(
    subscribeMetaMaskHandoff,
    getMetaMaskHandoffSnapshot,
    () => null,
  );
  const t = useTranslations('Shell.metaMaskHandoff');
  const tCommon = useTranslations('Common');

  // The connect request (eth_requestAccounts) has no app-side owner: a connection appearing
  // is its answer.
  const { isConnected } = useAccount();
  const wasConnected = useRef(isConnected);
  useEffect(() => {
    if (isConnected && !wasConnected.current) dismissMetaMaskHandoff();
    wasConnected.current = isConnected;
  }, [isConnected]);

  if (!handoff?.shown || handoff.hidden) return null;

  return (
    // The frame of the Figma "Paper" component: a 2px outer and a 1px inner stone border,
    // 6px apart, square, no shadow (LocationStatus draws the same frame with a 4px gap).
    <div
      data-testid="metamask-handoff-card"
      className="pointer-events-auto fixed inset-x-4 z-[2147483647] ml-auto max-w-sm border-2 border-stone-600 bg-white p-1.5"
      style={{ bottom: getBarClearance(12) }}
    >
      <div className="border border-stone-600 p-4">
        <p
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="text-sm font-medium text-stone-900"
        >
          {t('waiting')}
        </p>
        <div className="mt-3 flex gap-2">
          <Button
            className="basis-2/5"
            variant="outline"
            size="sm"
            data-testid="metamask-handoff-close"
            onClick={hideMetaMaskHandoff}
          >
            {tCommon('close')}
          </Button>
          <Button
            className="basis-3/5"
            variant="default"
            size="sm"
            data-testid="metamask-handoff-open"
            onClick={() => retryMetaMaskHandoff()}
          >
            {t('open')}
          </Button>
        </div>
      </div>
    </div>
  );
}
