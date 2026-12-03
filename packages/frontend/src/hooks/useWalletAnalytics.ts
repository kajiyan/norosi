'use client';

import { useEffect, useRef } from 'react';
import { useAccount } from 'wagmi';
import { tracker } from '@/lib/analytics';

/**
 * Tracks wallet connection and disconnection events.
 *
 * Monitors wagmi useAccount() state changes and fires
 * wallet_connected / wallet_disconnected events.
 *
 * Place in providers.tsx alongside usePageViewTracking.
 */
export function useWalletAnalytics() {
  const { isConnected, chain, connector } = useAccount();
  const prevConnected = useRef<boolean | null>(null);

  useEffect(() => {
    // Skip initial mount (no transition yet)
    if (prevConnected.current === null) {
      prevConnected.current = isConnected;
      return;
    }

    // Connection state changed
    if (isConnected && !prevConnected.current) {
      tracker.track('wallet_connected', {
        wallet_type: connector?.name ?? 'unknown',
        chain_id: chain?.id ?? 0,
        network: chain?.name ?? 'unknown',
      });
    } else if (!isConnected && prevConnected.current) {
      tracker.track('wallet_disconnected', {
        chain_id: chain?.id,
      });
    }

    prevConnected.current = isConnected;
  }, [isConnected, chain, connector]);
}
