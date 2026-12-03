'use client';

import { ReactNode, useState, useCallback, useRef, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useDisconnect, useAccount } from 'wagmi';
import { Header } from '@/components/features/Header';
import { ReadServiceRetryBanner } from '@/components/features/ReadServiceRetryBanner';
import { Bar, BarItem, BarCenterButton } from '@/components/ui/Bar';
import { HomeIcon, UserIcon } from '@/components/ui/Icons';
import { ErrorBoundary } from '@/components/ui';
import { NewMintModal, ChainMintModal } from '@/components/features/modals';
import { InfoDialogHost } from '@/components/features/InfoDialogHost';
import { useSelectedNFTInRange } from '@/hooks/useSelectedNFTInRange';
import { useSignalCleanup } from '@/hooks/useSignalCleanup';
import { useSessionCutoffBootstrap } from '@/hooks/useSessionCutoffBootstrap';
// Direct import (not via '@/hooks' barrel) so existing `jest.mock('@/hooks')`
// setups don't need to add this hook — mirrors NewMintModal / ChainMintModal.
import { useTargetChainSwitch } from '@/hooks/useTargetChainSwitch';
import { tracker } from '@/lib/analytics';
import { withoutMapPosition } from '@/lib/coordinateUrl';
import { mintsOnChain } from '@/utils/signalId';

interface ModalState {
  newMint: boolean;
  chainMint: boolean;
}

interface ClientLayoutProps {
  children: ReactNode;
}

export function ClientLayout({ children }: ClientLayoutProps) {
  const tBar = useTranslations('Shell.bar');
  const pathname = usePathname();
  const { disconnect } = useDisconnect();
  const [modalState, setModalState] = useState<ModalState>({
    newMint: false,
    chainMint: false,
  });

  // Check if selected NFT is within relay range
  const { isInRange, selectedToken } = useSelectedNFTInRange();
  const { isConnected } = useAccount();
  // Wrong-network recovery for the always-visible header button (the mint/relay
  // submit button shares this same single-flight, WalletConnect-resilient hook).
  const { onSwitchNetwork, isSwitching } = useTargetChainSwitch();
  const isInRangeRef = useRef(isInRange);
  const selectedTokenRef = useRef(selectedToken);
  const isConnectedRef = useRef(isConnected);
  useEffect(() => {
    isInRangeRef.current = isInRange;
    selectedTokenRef.current = selectedToken;
    isConnectedRef.current = isConnected;
  }, [isConnected, isInRange, selectedToken]);

  // (The Issue #100 AR popup-wallet guard that lived here was retired in
  // #286: the ONNX /ar route and its popup-blocking COOP are gone — see the
  // `onnx-skyseg-final` git tag; popups work on /ar8.)

  // Periodically remove expired signals from Redux (every 5 min)
  useSignalCleanup();

  // Issue #323 Phase 2: bootstrap the venue NFT-map session cutoff app-wide (stg only; inert on
  // prod). ClientLayout wraps EVERY route, so the mint modals it renders — reachable from
  // /collection etc. where neither useNFTMapViewport nor useNearbyNFTs mounts — always have a
  // resolved cutoff status; otherwise the on-chain mint gate would stay stuck on `idle`.
  useSessionCutoffBootstrap();

  // The map keeps its position in the URL (`/@lat,lng,zoomz`); that is still Home.
  const isHome = withoutMapPosition(pathname) === '/';
  const isCollection = pathname.startsWith('/collection');

  // Stable handlers with useCallback — use refs to avoid re-renders in BarItem
  const handleOpenNewMint = useCallback(() => {
    const inRange = isInRangeRef.current;
    const token = selectedTokenRef.current;
    const connected = isConnectedRef.current;

    tracker.track('mint_dialog_opened', {
      // The branch NewMintModal submits on: disconnected users and a signal parent
      // in range post signals (Light / signal chaining); everything else mints.
      mint_type: mintsOnChain(connected, token?.id, inRange) ? 'new' : 'signal',
      has_parent_ref: inRange && !!token,
    });
    setModalState((prev) => ({ ...prev, newMint: true }));
  }, []);

  const handleCloseNewMint = useCallback(() => {
    setModalState((prev) => ({ ...prev, newMint: false }));
  }, []);

  const handleOpenChainMint = useCallback(() => {
    tracker.track('mint_dialog_opened', {
      mint_type: 'relay',
      has_parent_ref: true,
    });
    setModalState((prev) => ({ ...prev, chainMint: true }));
  }, []);

  const handleCloseChainMint = useCallback(() => {
    setModalState((prev) => ({ ...prev, chainMint: false }));
  }, []);

  return (
    <div className="font-sans">
      <ConnectButton.Custom>
        {({ account, chain, openConnectModal, mounted }) => {
          const connected = mounted && account && chain;

          // Bar center button: look, label and click target all read wagmi's isConnected,
          // as NewMintModal / ChainMintModal do (RainbowKit's `connected` stays true while
          // wagmi is 'connecting' with an earlier connection's address).
          // onChain = the press mints an NFT; false = it posts a temporary signal.
          const onChain = mintsOnChain(isConnected, selectedToken?.id, isInRange);

          // ChainMintModal is only for on-chain NFT → NFT relay; a signal parent in range
          // goes to NewMintModal (Light post with parent chaining).
          const canChainMint = isInRange && onChain;

          // The label (= accessible name) tracks wallet + relay state;
          // whether the selected smoke is in sight is shown on the map (SightLine).
          const mintLabel = isInRange ? tBar('relay') : isConnected ? tBar('mint') : tBar('light');

          // Wrong-network: connected but the wallet is on a chain the app does
          // not ship (each deployment has a single application chain, so
          // RainbowKit flags every other chain as `unsupported`).
          const wrongNetwork = !!connected && !!chain?.unsupported;

          return (
            <div>
              {/* Single chain per deployment → the header omits a network
                  *selector* (nothing to select). But a wrong-network wallet still
                  needs a recovery path, so when on an unsupported chain the header
                  shows a "Switch network" button. Recovery ALSO lives on the
                  mint/relay submit button (the only place a wrong network breaks a
                  transaction) — see NewMintModal / ChainMintModal +
                  useTargetChainSwitch. Reintroduce NetworkSelector only when a
                  single deployment offers multiple selectable chains. */}
              <Header
                isConnected={!!connected}
                walletAddress={account?.displayName}
                ensName={account?.ensName ?? undefined}
                balance={account?.displayBalance}
                onConnectWallet={openConnectModal}
                onDisconnect={disconnect}
                showWrongNetwork={wrongNetwork}
                onSwitchNetwork={onSwitchNetwork}
                isSwitching={isSwitching}
              />

              <Bar>
                <BarItem
                  icon={<HomeIcon size={24} />}
                  label={tBar('home')}
                  isActive={isHome}
                  asChild
                >
                  <Link href="/" />
                </BarItem>
                <BarCenterButton
                  onChain={onChain}
                  label={mintLabel}
                  onClick={canChainMint ? handleOpenChainMint : handleOpenNewMint}
                />
                {connected && account?.address ? (
                  <BarItem
                    icon={<UserIcon size={24} />}
                    label={tBar('myCollection')}
                    isActive={isCollection}
                    asChild
                  >
                    <Link href={`/collection/${account.address}`} />
                  </BarItem>
                ) : (
                  <BarItem
                    icon={<UserIcon size={24} />}
                    label={tBar('connectWallet')}
                    onClick={openConnectModal}
                  />
                )}
              </Bar>
            </div>
          );
        }}
      </ConnectButton.Custom>

      {children}

      <ReadServiceRetryBanner />

      <ErrorBoundary>
        <NewMintModal
          isOpen={modalState.newMint}
          onClose={handleCloseNewMint}
          selectedToken={selectedToken}
          isParentInRange={isInRange}
        />
        <ChainMintModal isOpen={modalState.chainMint} onClose={handleCloseChainMint} />
        {/* The Information dialog for every page: the map/AR ⓘ buttons dispatch
            `norosi:open-info`, and the first visit opens it once. */}
        <InfoDialogHost />
      </ErrorBoundary>
    </div>
  );
}
