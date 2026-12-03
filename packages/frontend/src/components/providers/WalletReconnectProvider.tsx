'use client';

import { useEffect, useState } from 'react';
import { useWalletReconnect } from '@/hooks/useWalletReconnect';
import { useConnectionPersistence } from '@/hooks/useConnectionPersistence';
import { useWalletWeatherSync } from '@/hooks/useWalletWeatherSync';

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
  // Hold reconnect + persistence for the first commit. With wagmi `ssr: true`, wagmi's own
  // reconnect starts in Hydrate's parent effect — AFTER these child effects — so the custom
  // reconnect (and the disconnect-time hint clear) must wait one render to stand down behind
  // it instead of racing it / wiping the hint it reads (#135).
  const [mounted, setMounted] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the one-render hold IS the point
  useEffect(() => setMounted(true), []);

  // Order matters: useWalletReconnect runs before useConnectionPersistence so the reconnect
  // reads the connector hint before any clear effect.
  useWalletReconnect(mounted);
  useConnectionPersistence(mounted, mounted);
  useWalletWeatherSync();

  return <>{children}</>;
};
