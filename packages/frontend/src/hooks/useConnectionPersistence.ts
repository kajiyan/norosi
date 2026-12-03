'use client';

import { useAccount } from 'wagmi';
import { useEffect } from 'react';
import { STORAGE_KEYS, safeStorage } from '@/constants/storage';

/**
 * Persists the connected connector id (`WALLET_CONNECTOR`), which useWalletReconnect reads to
 * reconnect on the next load, and clears it on a genuine disconnect.
 *
 * @param enabled When false, a connector is NOT persisted (no reconnect hint is written).
 *   Defaults to true.
 * @param clearOnDisconnect When false, the disconnect cleanup does NOT delete the reconnect
 *   hint. WalletReconnectProvider passes `mounted`: the initial `isConnected=false` frame
 *   would otherwise wipe the hint before the (1-render-delayed) custom `useWalletReconnect`
 *   can read it. Defaults to true.
 */
export const useConnectionPersistence = (enabled = true, clearOnDisconnect = true): void => {
  const { connector, isConnected, isConnecting, isReconnecting } = useAccount();

  // Save connector info when connected (skipped while disabled — the first render)
  useEffect(() => {
    if (!enabled) return;
    if (isConnected && connector) {
      safeStorage.setItem(STORAGE_KEYS.WALLET_CONNECTOR, connector.id);
    }
  }, [enabled, isConnected, connector]);

  // Clear persistence on disconnect.
  // Gated by `clearOnDisconnect`: during the first render we must NOT delete the reconnect
  // hint, or the 1-render-delayed custom useWalletReconnect would find nothing to reconnect
  // with (the initial frame reports isConnected=false).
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
    }
  }, [clearOnDisconnect, isConnected, isConnecting, isReconnecting]);
};
