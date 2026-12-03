'use client';

import { store } from './store';
import { Provider } from 'react-redux';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { RainbowKitProvider, type Locale as RainbowKitLocale } from '@rainbow-me/rainbowkit';
import { useLocale } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { config } from './wagmi';
import { getChainId } from '@/lib/chain/chainUtils';
import { ApolloProviderWrapper } from './apollo-provider';
import { ToastProvider } from '@/components/ui';
import { WalletReconnectProvider } from '@/components/providers/WalletReconnectProvider';
import { AuthProvider } from '@/components/providers/AuthProvider';
import { MetaMaskHandoffCard } from '@/components/features/MetaMaskHandoffCard';
import { usePageViewTracking } from '@/hooks/usePageViewTracking';
import { useWalletAnalytics } from '@/hooks/useWalletAnalytics';
import { useAnalytics } from '@/hooks/useAnalytics';
import '@rainbow-me/rainbowkit/styles.css';

/** RainbowKit's built-in copy for each app locale (its connect, account and chain modals). */
const RAINBOWKIT_LOCALE: Record<Locale, RainbowKitLocale> = { ja: 'ja-JP', en: 'en-US' };

// QueryClient factory function with proper defaults
function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Prevent refetching immediately on SSR hydration
        staleTime: 60 * 1000,
      },
    },
  });
}

// Browser-side singleton to survive HMR (Hot Module Replacement)
// This prevents QueryClient recreation during Turbopack HMR,
// which would cause wagmi state inconsistency and lost pending transactions
let browserQueryClient: QueryClient | undefined = undefined;

function getQueryClient() {
  if (typeof window === 'undefined') {
    // Server: always create a new query client
    return makeQueryClient();
  } else {
    // Browser: reuse existing client to maintain state across HMR
    if (!browserQueryClient) browserQueryClient = makeQueryClient();
    return browserQueryClient;
  }
}

/**
 * Analytics hooks that require wagmi context (useAccount).
 * Must be rendered as a child of WagmiProvider.
 */
function AnalyticsBootstrap({ children }: { children: React.ReactNode }) {
  useAnalytics();
  usePageViewTracking();
  useWalletAnalytics();
  return <>{children}</>;
}

export function Providers({ children }: { children: React.ReactNode }) {
  // getQueryClient ensures HMR stability by returning the same instance
  const queryClient = getQueryClient();
  const locale = useLocale();

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        {/* initialChain targets the deploy's single chain (stg → Amoy, prod →
            Polygon) so a fresh connect prompts add+switch to it inside the one
            "Connect Wallet" flow — the user no longer has to make a separate
            manual switch afterwards (Issue #328). This only works together with
            the reliable add-network RPC in wagmi.ts (initialChain cannot carry a
            custom RPC). It does NOT cover reconnect restores or post-connect
            manual chain changes, so the header/mint "Switch network" recovery
            (useTargetChainSwitch) remains. Passing the numeric id avoids
            Chain-object identity concerns and is SSR-stable (build-time env). */}
        <RainbowKitProvider locale={RAINBOWKIT_LOCALE[locale]} initialChain={getChainId()}>
          <Provider store={store}>
            <WalletReconnectProvider>
              <ApolloProviderWrapper>
                <AnalyticsBootstrap>
                  <ToastProvider>
                    <AuthProvider>{children}</AuthProvider>
                    {/* Global "Open MetaMask" retry for a dropped mobile deep link; renders
                        nothing until the SDK's launch leaves the page visible. */}
                    <MetaMaskHandoffCard />
                  </ToastProvider>
                </AnalyticsBootstrap>
              </ApolloProviderWrapper>
            </WalletReconnectProvider>
          </Provider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
