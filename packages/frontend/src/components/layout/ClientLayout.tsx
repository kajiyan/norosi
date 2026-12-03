'use client';

import { ReactNode, useState, useCallback, useRef, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useDisconnect, useAccount } from 'wagmi';
import { Header } from '@/components/features/Header';
import { ReadServiceRetryBanner } from '@/components/features/ReadServiceRetryBanner';
import { Bar, BarItem } from '@/components/ui/Bar';
import {
  HomeIcon,
  PlusIcon,
  PlusLineIcon,
  UserIcon,
  RerayIcon,
  RerayLineIcon,
} from '@/components/ui/Icons';
import { ErrorBoundary } from '@/components/ui';
import { NewMintModal, ChainMintModal } from '@/components/features/modals';
import { useSelectedNFTInRange } from '@/hooks/useSelectedNFTInRange';
import { useSignalCleanup } from '@/hooks/useSignalCleanup';
import { useSessionCutoffBootstrap } from '@/hooks/useSessionCutoffBootstrap';
// Direct import (not via '@/hooks' barrel) so existing `jest.mock('@/hooks')`
// setups don't need to add this hook — mirrors NewMintModal / ChainMintModal.
import { useTargetChainSwitch } from '@/hooks/useTargetChainSwitch';
import { tracker } from '@/lib/analytics';
import { useExperimentCondition } from '@/lib/experiment/useExperimentCondition';

interface ModalState {
  newMint: boolean;
  chainMint: boolean;
}

interface ClientLayoutProps {
  children: ReactNode;
}

export function ClientLayout({ children }: ClientLayoutProps) {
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

  // Experiment #169: in conditions A/B the mint affordances change.
  // - A (disableWalletAutoConnect): force temporary (Light) posts, hide Connect/My Collection.
  // - A/B (!showReferenceVisualization): no relay/chain mint, ignore parent → standalone mint.
  // `effectiveInRange` also requires `isResolved` to avoid a "Relay" flash before resolution.
  const { isResolved, showReferenceVisualization, disableWalletAutoConnect } =
    useExperimentCondition();
  const experimentReferencesActive = isResolved && showReferenceVisualization;
  // Refs so the stable (useCallback([])) handlers can read current experiment state.
  const disableWalletAutoConnectRef = useRef(disableWalletAutoConnect);
  const experimentReferencesActiveRef = useRef(experimentReferencesActive);
  useEffect(() => {
    disableWalletAutoConnectRef.current = disableWalletAutoConnect;
    experimentReferencesActiveRef.current = experimentReferencesActive;
  }, [disableWalletAutoConnect, experimentReferencesActive]);

  // Periodically remove expired signals from Redux (every 5 min)
  useSignalCleanup();

  // Issue #323 Phase 2: bootstrap the venue NFT-map session cutoff app-wide (stg only; inert on
  // prod). ClientLayout wraps EVERY route, so the mint modals it renders — reachable from
  // /collection etc. where neither useNFTMapViewport nor useNearbyNFTs mounts — always have a
  // resolved cutoff status; otherwise the on-chain mint gate would stay stuck on `idle`.
  useSessionCutoffBootstrap();

  const isHome = pathname === '/';
  const isCollection = pathname.startsWith('/collection');

  // Stable handlers with useCallback — use refs to avoid re-renders in BarItem
  const handleOpenNewMint = useCallback(() => {
    const inRange = isInRangeRef.current;
    const token = selectedTokenRef.current;
    const connected = isConnectedRef.current;

    // Experiment #169: never depend on raw connected/inRange. In A force temporary
    // (no on-chain signing); in A/B ignore the parent so no chain reference is recorded.
    const forceTemporary = disableWalletAutoConnectRef.current;
    const effectiveConnected = !forceTemporary && connected;
    const effectiveInRange = experimentReferencesActiveRef.current && inRange;

    tracker.track('mint_dialog_opened', {
      // Disconnected users can only post signals (Light); connected users
      // with a signal parent in range also post signals (signal chaining).
      // #169: effective* so A is recorded as 'signal' and B never as a chained signal.
      mint_type: !effectiveConnected ? 'signal' : effectiveInRange && token ? 'signal' : 'new',
      has_parent_ref: effectiveInRange && !!token,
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

  // Listener for the `?action=mint` deep link: the Map page consumes the
  // query param exactly once and dispatches this event (rAF-deferred), and we
  // open the normal mint dialog. Listener is registered once on mount so the
  // deferred dispatch is always caught. (The other producer — the retired
  // Issue #100 popup-wallet guard's sessionStorage handoff — left in #286.)
  useEffect(() => {
    const handler = () => {
      tracker.track('mint_dialog_opened', {
        // #169: A forces temporary post → record as 'signal'.
        mint_type: disableWalletAutoConnectRef.current ? 'signal' : 'new',
        has_parent_ref: false,
      });
      setModalState((prev) => ({ ...prev, newMint: true }));
    };
    window.addEventListener('norosi:open-new-mint', handler as EventListener);
    return () => {
      window.removeEventListener('norosi:open-new-mint', handler as EventListener);
    };
  }, []);

  const handleCloseChainMint = useCallback(() => {
    setModalState((prev) => ({ ...prev, chainMint: false }));
  }, []);

  return (
    <div className="font-sans">
      <ConnectButton.Custom>
        {({ account, chain, openConnectModal, mounted }) => {
          const connected = mounted && account && chain;
          const isSelectedSignal = selectedToken?.id.startsWith('sig_') ?? false;

          // Experiment #169: corrected values so A/B never depend on raw connected/inRange.
          // A → effectiveConnected false (label "Light"); A/B → effectiveInRange false (no "Relay").
          const effectiveConnected = !disableWalletAutoConnect && !!connected;
          const effectiveInRange = experimentReferencesActive && isInRange;

          // ChainMintModal is only for on-chain NFT → NFT relay
          // Signal selected → always NewMintModal (Light post with parent chaining)
          const canChainMint = effectiveInRange && effectiveConnected && !isSelectedSignal;

          // Bar center button: icon and label vary by wallet + relay state
          const mintIcon = effectiveInRange ? (
            canChainMint ? (
              <RerayIcon size={24} />
            ) : (
              <RerayLineIcon size={24} />
            )
          ) : effectiveConnected ? (
            <PlusIcon size={24} />
          ) : (
            <PlusLineIcon size={24} />
          );
          const mintLabel = effectiveInRange ? 'Relay' : effectiveConnected ? 'Mint' : 'Light';

          // Wrong-network: connected but the wallet is on a chain the app does
          // not ship (each deployment has a single application chain, so
          // RainbowKit flags every other chain as `unsupported`). #169: never
          // surface it in condition A (all wallet controls are hidden there).
          const wrongNetwork = !disableWalletAutoConnect && !!connected && !!chain?.unsupported;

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
                // #169: condition A hides all wallet controls (Connect + AccountDropdown).
                hideWalletControls={disableWalletAutoConnect}
              />

              <Bar>
                <BarItem
                  icon={<HomeIcon size={24} />}
                  label="Home"
                  isActive={isHome}
                  isFirst
                  asChild
                >
                  <Link href="/" />
                </BarItem>
                <BarItem
                  icon={mintIcon}
                  label={mintLabel}
                  showLeftBorder
                  onClick={canChainMint ? handleOpenChainMint : handleOpenNewMint}
                />
                {/* #169: condition A hides both "My Collection" and "Connect wallet"
                    so the participant stays unconnected (ephemeral Light only). */}
                {disableWalletAutoConnect ? null : effectiveConnected && account?.address ? (
                  <BarItem
                    icon={<UserIcon size={24} />}
                    label="My Collection"
                    isActive={isCollection}
                    showLeftBorder
                    isLast
                    asChild
                  >
                    <Link href={`/collection/${account.address}`} />
                  </BarItem>
                ) : (
                  <BarItem
                    icon={<UserIcon size={24} />}
                    label="Connect wallet"
                    showLeftBorder
                    isLast
                    onClick={openConnectModal}
                    className="opacity-50"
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
          // #169: A forces temporary (Light) even if briefly connected; A/B ignore the
          // parent so no chain reference is recorded (basic mint / standalone Light).
          forceTemporaryPost={disableWalletAutoConnect}
          ignoreParent={!showReferenceVisualization}
        />
        <ChainMintModal isOpen={modalState.chainMint} onClose={handleCloseChainMint} />
      </ErrorBoundary>
    </div>
  );
}
