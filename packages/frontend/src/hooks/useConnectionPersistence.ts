'use client';

import { useAccount } from 'wagmi';
import { useEffect, useState } from 'react';
import { STORAGE_KEYS, safeStorage } from '@/constants/storage';

interface ConnectionPersistenceState {
  wasConnected: boolean;
  lastConnectorId: string | null;
}

/**
 * @param enabled When false, a connector is NOT persisted (no reconnect hint is written).
 *   Experiment #169 passes `isResolved && !disableWalletAutoConnect` so condition A leaves
 *   no reconnect hint even if briefly connected during the disconnect race. Defaults to true.
 * @param clearOnDisconnect When false, the disconnect cleanup does NOT delete the reconnect
 *   hint (`WALLET_CONNECTOR`/`WALLET_CONNECTED`). Experiment #169 passes `isResolved` here:
 *   with `reconnectOnMount=false` the initial `isConnected=false` frame would otherwise wipe
 *   the hint before the (1-tick-delayed) custom `useWalletReconnect` can read it. After the
 *   condition resolves it clears normally (incl. the condition-A disconnect cleanup).
 *   Defaults to true.
 */
export const useConnectionPersistence = (
  enabled = true,
  clearOnDisconnect = true,
): ConnectionPersistenceState => {
  const { connector, isConnected, isConnecting, isReconnecting } = useAccount();

  // SSR-safe state initialization with default values
  const [connectionState, setConnectionState] = useState<ConnectionPersistenceState>({
    wasConnected: false,
    lastConnectorId: null,
  });

  // Initialize state from localStorage after hydration (client-side only)
  useEffect(() => {
    const wasConnected = safeStorage.getItem(STORAGE_KEYS.WALLET_CONNECTED) === 'true';
    const lastConnectorId = safeStorage.getItem(STORAGE_KEYS.WALLET_CONNECTOR);

    // Issue #100: one-time migration of existing WALLET_CONNECTOR to the
    // sticky LAST_CONNECTOR_HINT. Without this, users who already have
    // `WALLET_CONNECTOR='baseAccount'` from a previous session would lose
    // their hint immediately on the disconnect branch below (which fires
    // when wagmi mount briefly reports isConnected=false). The migration
    // only writes when the hint is empty — never overwrites a user-set hint.
    const existingHint = safeStorage.getItem(STORAGE_KEYS.LAST_CONNECTOR_HINT);
    if (lastConnectorId && !existingHint) {
      safeStorage.setItem(STORAGE_KEYS.LAST_CONNECTOR_HINT, lastConnectorId);
    }

    setConnectionState({
      wasConnected,
      lastConnectorId,
    });
  }, []);

  // Save connector info when connected (#169: skipped when disabled, e.g. condition A)
  useEffect(() => {
    if (!enabled) return;
    if (isConnected && connector) {
      safeStorage.setItem(STORAGE_KEYS.WALLET_CONNECTOR, connector.id);
      safeStorage.setItem(STORAGE_KEYS.WALLET_CONNECTED, 'true');
      // Issue #100: sticky UX hint — never cleared on disconnect (see
      // STORAGE_KEYS.LAST_CONNECTOR_HINT JSDoc). Overwriting here naturally
      // updates the hint whenever the user successfully connects a different
      // wallet, so stale hints self-heal.
      safeStorage.setItem(STORAGE_KEYS.LAST_CONNECTOR_HINT, connector.id);

      setConnectionState((prev) => ({
        ...prev,
        lastConnectorId: connector.id,
        wasConnected: true,
      }));
    }
  }, [enabled, isConnected, connector]);

  // Clear persistence on disconnect.
  // #169: gated by `clearOnDisconnect`. While the experiment condition is unresolved we must
  // NOT delete the reconnect hint, or the 1-tick-delayed custom useWalletReconnect would find
  // nothing to reconnect with (reconnectOnMount=false makes the initial frame report
  // isConnected=false). After resolution this clears normally.
  // #135: also skip while a connect/reconnect is IN FLIGHT. wagmi reports isConnected=false
  // during 'connecting'/'reconnecting', and the custom useWalletReconnect stands down then
  // (its `!isConnecting`/`!isReconnecting` guard). Clearing here would wipe the only connector
  // hint mid-attempt, so if native reconnect then falls back to 'disconnected' the post-failure
  // custom fallback would find nothing and the mint gate would settle into the Light flow even
  // though a stored connector existed at load. Only clear on a genuine terminal disconnect.
  useEffect(() => {
    if (!clearOnDisconnect) return;
    if (!isConnected && !isConnecting && !isReconnecting) {
      safeStorage.removeItem(STORAGE_KEYS.WALLET_CONNECTOR);
      safeStorage.removeItem(STORAGE_KEYS.WALLET_CONNECTED);

      setConnectionState({
        wasConnected: false,
        lastConnectorId: null,
      });
    }
  }, [clearOnDisconnect, isConnected, isConnecting, isReconnecting]);

  return connectionState;
};
