'use client';

import { createContext, useContext } from 'react';

/**
 * Readiness signal published by {@link WalletReconnectProvider} so the Map page can
 * defer the `?action=mint` auto-open until the wallet connection state has settled
 * (Issue #135). Without this, the modal can open while a reconnect is still imminent
 * (`status='disconnected'` but the custom `useWalletReconnect` is about to run), and a
 * submit silently routes to the off-chain Light flow.
 */
export interface WalletReconnectStatus {
  /** True once the wallet connection state won't imminently flip to connected. */
  reconnectSettled: boolean;
}

// Default = "settled" so reading outside the provider degrades to pre-fix behaviour
// (the gate becomes a no-op) rather than deadlocking — the provider always wraps the
// app in production, but unit tests render pages bare.
export const WalletReconnectContext = createContext<WalletReconnectStatus>({
  reconnectSettled: true,
});

export const useWalletReconnectStatus = (): WalletReconnectStatus =>
  useContext(WalletReconnectContext);
