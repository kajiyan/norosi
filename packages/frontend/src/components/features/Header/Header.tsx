import { useTranslations } from 'next-intl';
import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/cn';
import { HeaderLogo } from './HeaderLogo';
import { ConnectWalletButton } from './ConnectWalletButton';
import { AccountDropdown } from './AccountDropdown';
import type { HeaderProps } from './types';

/** Red diagonal-stripe fill marking an unsupported network (mirrors NetworkSelector). */
const UNSUPPORTED_STRIPE_PATTERN_STYLE: React.CSSProperties = {
  backgroundImage: `linear-gradient(
    135deg,
    rgba(220, 38, 38, 0.35) 5%,
    transparent 5%,
    transparent 50%,
    rgba(220, 38, 38, 0.35) 50%,
    rgba(220, 38, 38, 0.35) 55%,
    transparent 55%,
    transparent
  )`,
  backgroundSize: '8px 8px',
};

/**
 * Wrong-network recovery button shown in the connected header when the wallet is
 * on an unsupported chain. Tapping it switches the wallet to the app's single
 * target chain (via useTargetChainSwitch). Rendered ALONGSIDE the
 * AccountDropdown (never instead of it) so the disconnect path stays available
 * while stuck — AccountDropdown is the app's only manual disconnect UI.
 *
 * Visible label is the compact "Switch" (constant — the label never changes, so
 * the header width stays stable on 375px viewports next to the address chip);
 * `aria-label="Switch network"` contains the visible label, satisfying WCAG
 * 2.5.3 label-in-name. In-flight state is conveyed via disabled + aria-busy.
 */
const WrongNetworkButton: React.FC<{ onClick?: () => void; isSwitching?: boolean }> = ({
  onClick,
  isSwitching = false,
}) => {
  const t = useTranslations('Shell.header');
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={isSwitching}
      aria-busy={isSwitching || undefined}
      aria-label={t('switchNetwork')}
      className={cn(
        'inline-flex items-center gap-1.5 h-10 px-2.5',
        'border-2 border-stone-600 bg-white',
        'text-sm font-semibold text-red-700 whitespace-nowrap',
        'disabled:opacity-60',
      )}
      style={UNSUPPORTED_STRIPE_PATTERN_STYLE}
    >
      <AlertTriangle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
      <span>{t('switch')}</span>
    </button>
  );
};

/**
 * Header component with brand logo and wallet connection functionality.
 *
 * Each deployment currently supports exactly one application chain, so the
 * connected header shows the AccountDropdown — no network *selector* (there is
 * nothing to select). When the wallet is on the wrong chain a "Switch network"
 * recovery button appears BESIDE the AccountDropdown, which keeps the app's
 * only manual Disconnect reachable (see NetworkSelector, retained for future
 * multi-chain re-introduction, and the mint/relay submit button, which owns the
 * same contextual recovery).
 *
 * @example
 * Disconnected state:
 * ```tsx
 * <Header
 *   buttonText="Connect Wallet"
 *   onConnectWallet={() => console.log('Connect')}
 * />
 * ```
 *
 * Connected state:
 * ```tsx
 * <Header
 *   isConnected
 *   walletAddress="0x1234...5678"
 *   balance="1.234 ETH"
 *   onDisconnect={() => console.log('Disconnect')}
 * />
 * ```
 */
export const Header: React.FC<HeaderProps> = React.memo(
  ({
    isConnected = false,
    buttonText,
    walletAddress,
    ensName,
    balance,
    onConnectWallet,
    onDisconnect,
    showWrongNetwork = false,
    onSwitchNetwork,
    isSwitching = false,
    className,
  }) => {
    const t = useTranslations('Shell.header');
    return (
      // Only the white row is opaque/interactive: the hatched stripe below it is
      // transparent and click-through, so the page shows (and is tappable) under it.
      <header className={cn('pointer-events-none fixed top-0 left-0 right-0 z-40', className)}>
        {/* Safe area padding wrapper */}
        <div className="pointer-events-auto bg-white pt-[env(safe-area-inset-top,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]">
          {/* Main header section.
              min-h は size="sm" ウォレットボタン(40px)+py-2(16px)=56px を常に確保する。 */}
          <div className="bg-white flex items-center justify-between px-6 py-2 min-h-[56px]">
            {/* Logo */}
            <HeaderLogo />

            {/* Wallet Connection UI.
                On a wrong network the recovery button appears BESIDE the
                AccountDropdown — never instead of it. The dropdown holds the
                app's only manual Disconnect, which must stay reachable when the
                switch keeps failing (unsupported connector, dead session). */}
            {!isConnected ? (
              <ConnectWalletButton
                text={buttonText ?? t('connectWallet')}
                onClick={onConnectWallet}
              />
            ) : (
              <div className="flex items-center gap-2">
                {showWrongNetwork && (
                  <WrongNetworkButton onClick={onSwitchNetwork} isSwitching={isSwitching} />
                )}
                <AccountDropdown
                  walletAddress={walletAddress}
                  ensName={ensName}
                  balance={balance}
                  onDisconnect={onDisconnect}
                />
              </div>
            )}
          </div>
        </div>

        {/* Hatched border (diagonal stripes on a transparent ground) */}
        <div
          className="h-2 w-full"
          style={{
            backgroundImage:
              'linear-gradient(45deg, #78716C 5%, transparent 5%, transparent 50%, #78716C 50%, #78716C 55%, transparent 55%, transparent)',
            backgroundSize: '8px 8px',
          }}
        />
      </header>
    );
  },
);

Header.displayName = 'Header';
