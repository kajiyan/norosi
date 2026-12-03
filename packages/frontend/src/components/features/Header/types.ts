import type React from 'react';

/**
 * Network interface for multi-chain support
 * Compatible with wagmi chain configuration and RainbowKit.
 *
 * Retained as a future asset: the connected Header currently omits the network
 * selector because each deployment ships a single chain. This type + the
 * NetworkSelector component are kept for a future multi-chain re-introduction.
 */
export interface Network {
  /** Network ID (chain ID) */
  id: number;
  /** Network name (e.g., "Ethereum", "Polygon") */
  name: string;
  /** Network icon component or URL */
  icon: React.ReactNode;
  /** Network icon URL (from RainbowKit chain.iconUrl) */
  iconUrl?: string;
  /** Network icon background color (from RainbowKit chain.iconBackground) */
  iconBackground?: string;
  /** Whether this is a testnet */
  testnet?: boolean;
  /** Whether the network is unsupported (from RainbowKit chain.unsupported) */
  unsupported?: boolean;
}

/**
 * Header component props with Radix UI integration
 */
export interface HeaderProps {
  /** Wallet connection state */
  isConnected?: boolean;

  /** Connect wallet button text (disconnected state) */
  buttonText?: string;

  /** Wallet address (connected state) */
  walletAddress?: string;

  /** ENS name (connected state) */
  ensName?: string;

  /** Wallet balance (connected state) */
  balance?: string;

  /** Connect wallet button click handler */
  onConnectWallet?: () => void;

  /** Disconnect wallet handler (connected state) */
  onDisconnect?: () => void;

  /**
   * Wrong-network recovery: true when connected but the wallet is on a chain the
   * app does not support (the app ships one chain per deployment). When set, the
   * connected header shows a "Switch network" button BESIDE the AccountDropdown
   * (never instead of it — the dropdown holds the app's only manual Disconnect),
   * wired to `onSwitchNetwork`. Recovery ALSO lives on the mint/relay submit
   * button — this header affordance is the always-visible escape hatch so a
   * wrong-network wallet is never stuck behind a modal. Defaults to false.
   */
  showWrongNetwork?: boolean;

  /** Switch the wallet to the app's target chain (single-flight; from useTargetChainSwitch). */
  onSwitchNetwork?: () => void;

  /** True while the chain switch (and its verification) is in flight. */
  isSwitching?: boolean;

  /** Custom CSS class name */
  className?: string;

  /**
   * Experiment #169: when true, hide ALL wallet controls (Connect button AND the
   * connected AccountDropdown). Used by research condition A to keep the
   * participant unconnected. Defaults to false (normal app).
   */
  hideWalletControls?: boolean;
}
