'use client';

import { useAccount, useReconnect } from 'wagmi';
import { useEffect, useState, useCallback, useRef } from 'react';
import { STORAGE_KEYS, safeStorage } from '@/constants/storage';

interface WalletReconnectState {
  isReconnecting: boolean;
  hasAttemptedReconnect: boolean;
  reconnectionError: string | null;
}

/**
 * @param enabled When false, no reconnection is attempted. Experiment #169 passes
 *   `isResolved && !disableWalletAutoConnect` so condition A never auto-reconnects
 *   (and reconnect waits until the condition resolves). Defaults to true.
 */
export const useWalletReconnect = (enabled = true): WalletReconnectState => {
  const { isConnected, isReconnecting, isConnecting } = useAccount();
  // `reconnectAsync` (mutateAsync) is awaitable; `reconnect` (mutate) is fire-and-forget
  // and would resolve immediately, flipping hasAttemptedReconnect before the reconnect
  // settles (Issue #135). The await waits until wagmi sets a terminal status.
  const { reconnectAsync, connectors } = useReconnect();

  // Use ref to prevent race conditions with connector dependency
  const connectorsRef = useRef(connectors);
  connectorsRef.current = connectors;

  // Re-entrancy guard: a re-render during the in-flight window (React StrictMode's
  // mount double-invoke, or an `enabled` flip) must not fire a second reconnect. wagmi's
  // module-level guard would resolve the second call as `[]` immediately, and its `finally`
  // would flip hasAttemptedReconnect=true before the first attempt settles (Issue #135).
  const attemptInFlightRef = useRef(false);

  const [hasAttemptedReconnect, setHasAttemptedReconnect] = useState(false);
  const [reconnectionError, setReconnectionError] = useState<string | null>(null);

  const attemptReconnection = useCallback(async () => {
    if (typeof window === 'undefined') return;
    if (attemptInFlightRef.current) return;
    attemptInFlightRef.current = true;

    try {
      setReconnectionError(null);
      const lastConnectorId = safeStorage.getItem(STORAGE_KEYS.WALLET_CONNECTOR);

      if (lastConnectorId) {
        const lastConnector = connectorsRef.current.find(
          (connector) => connector.id === lastConnectorId,
        );

        if (lastConnector) {
          await reconnectAsync({ connectors: [lastConnector] });
        } else {
          // Connector no longer available, clean up
          safeStorage.removeItem(STORAGE_KEYS.WALLET_CONNECTOR);
          safeStorage.removeItem(STORAGE_KEYS.WALLET_CONNECTED);
        }
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reconnection error';
      console.error('Wallet reconnection failed:', errorMessage);
      setReconnectionError(errorMessage);

      // Clear invalid connector data on failure
      safeStorage.removeItem(STORAGE_KEYS.WALLET_CONNECTOR);
      safeStorage.removeItem(STORAGE_KEYS.WALLET_CONNECTED);
    } finally {
      attemptInFlightRef.current = false;
      setHasAttemptedReconnect(true);
    }
  }, [reconnectAsync]);

  // Attempt reconnection on mount if not connected and haven't attempted yet.
  // #169: gated by `enabled` (off for condition A and until the condition resolves).
  // #135: also stand down while wagmi is already `connecting` (native reconnect on mount
  // or a manual connect) — the core sets status='connecting' (not 'reconnecting') when
  // there's no prior `current` connection, which `isReconnecting` alone would miss.
  useEffect(() => {
    if (!enabled) return;
    if (!isConnected && !isReconnecting && !isConnecting && !hasAttemptedReconnect) {
      attemptReconnection();
    }
  }, [
    enabled,
    isConnected,
    isReconnecting,
    isConnecting,
    hasAttemptedReconnect,
    attemptReconnection,
  ]);

  return {
    isReconnecting,
    hasAttemptedReconnect,
    reconnectionError,
  };
};
