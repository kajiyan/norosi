'use client';

import { useEffect, useMemo } from 'react';
import { useAccount, useDisconnect } from 'wagmi';
import { useWalletReconnect } from '@/hooks/useWalletReconnect';
import { useConnectionPersistence } from '@/hooks/useConnectionPersistence';
import { useWalletWeatherSync } from '@/hooks/useWalletWeatherSync';
import { useExperimentCondition } from '@/lib/experiment/useExperimentCondition';
import { WalletReconnectContext } from './walletReconnectStatus';

interface WalletReconnectProviderProps {
  children: React.ReactNode;
}

/**
 * WalletReconnectProvider orchestrates wallet reconnection and connection persistence.
 * SIWE session reconciliation belongs to the wallet-keyed AuthProvider; a display hint here
 * cannot safely authorize a cross-tab server logout. This provider pattern is justified by
 * the need to coordinate multiple hooks at the application root level before any other
 * components need wallet state.
 *
 * Alternative approaches considered:
 * 1. Direct hook calls in _app.tsx - Less modular and harder to test
 * 2. Meaningful context/state provider - Would add unnecessary complexity for simple orchestration
 * 3. Integration into existing providers - Would violate single responsibility principle
 */
export const WalletReconnectProvider = ({ children }: WalletReconnectProviderProps) => {
  // Experiment #169: condition A keeps the participant unconnected.
  // - Reconnect/persistence-save are gated off (and wait until the condition resolves).
  // - persistence-CLEAR is gated by `isResolved` (not walletEnabled): until the condition
  //   resolves we must keep the reconnect hint so the custom useWalletReconnect can read it;
  //   after resolution it clears normally (incl. the condition-A disconnect cleanup).
  // - If somehow already connected when condition A resolves, force a disconnect.
  const { isResolved, disableWalletAutoConnect } = useExperimentCondition();
  const walletEnabled = isResolved && !disableWalletAutoConnect;

  const { isConnected } = useAccount();
  const { disconnect } = useDisconnect();

  useEffect(() => {
    if (isResolved && disableWalletAutoConnect && isConnected) {
      disconnect();
    }
  }, [isResolved, disableWalletAutoConnect, isConnected, disconnect]);

  // Order matters: useWalletReconnect runs before useConnectionPersistence so the reconnect
  // reads the connector hint before any (resolution-time) clear effect.
  const { hasAttemptedReconnect } = useWalletReconnect(walletEnabled);
  useConnectionPersistence(walletEnabled, isResolved);
  useWalletWeatherSync();

  // Issue #135: readiness signal for the Map page's `?action=mint` auto-open. Gate
  // EVERYTHING on `isResolved` so we never auto-open before the experiment condition is
  // known (condition A changes the mint flow; isResolved flips true one frame after mount,
  // so the wait is negligible). Once resolved, the connection state is "settled" when:
  //   - connected (covers native-reconnect success, where hasAttemptedReconnect stays false), OR
  //   - the custom reconnect attempt has completed (success or terminal failure), OR
  //   - reconnect is disabled. Derive that from `walletEnabled` (NOT disableWalletAutoConnect)
  //     so any future disable-reason can't permanently deadlock the modal.
  const reconnectSettled = isResolved && (isConnected || hasAttemptedReconnect || !walletEnabled);
  // Memoize: wagmi re-renders on every block/query settle; an unmemoized object would hand
  // a new reference to consumers each tick and re-run the Map effect needlessly.
  const reconnectStatus = useMemo(() => ({ reconnectSettled }), [reconnectSettled]);

  return (
    <WalletReconnectContext.Provider value={reconnectStatus}>
      {children}
    </WalletReconnectContext.Provider>
  );
};
