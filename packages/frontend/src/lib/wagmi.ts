import { http, createStorage, type Config } from 'wagmi';
import { polygon, polygonAmoy } from 'wagmi/chains';
import { getDefaultConfig } from '@rainbow-me/rainbowkit';
import {
  safeWallet,
  baseAccount,
  metaMaskWallet,
  walletConnectWallet,
} from '@rainbow-me/rainbowkit/wallets';
import { STORAGE_KEYS, safeStorage } from '@/constants/storage';
import { getChainId } from '@/lib/chain/chainUtils';

// WalletConnect Project IDを設定してください
// https://cloud.walletconnect.com/ で取得できます
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || '';

// Project IDが設定されていない場合の警告
if (!projectId) {
  console.warn(
    '⚠️ WalletConnect Project ID is not configured.',
    '\n1. Create a project at https://cloud.walletconnect.com/',
    '\n2. Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID in .env.local',
    '\n3. Restart the dev server',
  );
}

// Create persistent storage with SSR safety and error handling
const storage = createStorage({
  storage:
    typeof window !== 'undefined'
      ? {
          getItem: safeStorage.getItem,
          setItem: safeStorage.setItem,
          removeItem: safeStorage.removeItem,
        }
      : {
          getItem: () => null,
          setItem: () => {},
          removeItem: () => {},
        },
  key: STORAGE_KEYS.WAGMI_STORAGE,
});

// Alchemy RPC URLs (CORS-enabled for browser access)
const alchemyApiKey = process.env.NEXT_PUBLIC_ALCHEMY_API_KEY || '';
if (!alchemyApiKey) {
  console.warn('NEXT_PUBLIC_ALCHEMY_API_KEY not set — RPC calls will use public endpoints');
}
const amoyRpcUrl = alchemyApiKey
  ? `https://polygon-amoy.g.alchemy.com/v2/${alchemyApiKey}`
  : undefined;
const polygonRpcUrl = alchemyApiKey
  ? `https://polygon-mainnet.g.alchemy.com/v2/${alchemyApiKey}`
  : undefined;

// Discriminate by NEXT_PUBLIC_CHAIN_ID (set per deploy stage in
// packages/infra/sst.config.ts: dev → '80002', production → '137'),
// NOT by NODE_ENV. NODE_ENV === 'production' is true for every Next.js
// production build including staging, which previously made the
// stg.norosi.xyz bundle ship with `chains: [polygon]` only — RainbowKit
// then treated Amoy as unsupported and auto-prompted MetaMask to switch
// to Polygon mainnet, where the dev contract does not exist (every
// mint simulation returned 0x). getChainId() reads the env var that the
// deploy stage already sets correctly.
//
// Each stage ships EXACTLY ONE chain: production → [polygon], everything else
// (staging + local) → [polygonAmoy]. Because each deployment has a single
// application chain, the header omits any network selector, and wrong-network
// recovery is handled contextually by the mint/relay submit button (the only
// place a wrong wallet network breaks anything) via useTargetChainSwitch →
// switchChain({ chainId: getChainId() }). See ClientLayout / NewMintModal /
// ChainMintModal.
const targetChainId = getChainId();
const isMainnetTarget = targetChainId === polygon.id;

// Add-network RPC fix (Issue #328).
//
// On mobile, RainbowKit connects MetaMask via the MetaMask SDK connector, whose
// `switchChain` — when the target chain is NOT yet in the wallet — issues
// `wallet_addEthereumChain` using `chain.rpcUrls.default.http[0]` whenever no
// `addEthereumChainParameter` is supplied (and NEITHER our useTargetChainSwitch
// NOR RainbowKit's ChainModal supplies one). MetaMask validates that RPC with an
// `eth_chainId` call before adding the network. viem's default Amoy RPC
// (`https://rpc-amoy.polygon.technology`) FAILS that validation on mobile
// (`-32603`), so the add — and therefore the whole switch — fails with 4902 and
// the wallet stays on the wrong chain. Confirmed on-device: passing the Alchemy
// Amoy URL makes the add+switch succeed.
//
// So give the CONFIGURED Amoy chain object a reliable `default.http[0]`. This is
// the single-source fix: the connector reads it for EVERY add path (manual
// switch, RainbowKit modal, connect-time initialChain). App READS are unaffected
// — they use the `transports` map below, not `chain.rpcUrls`. The connector only
// sends `http[0]`, so index 0 must be the reliable URL (a fallback array is not
// forwarded to the wallet). Polygon mainnet keeps its viem default public RPC
// (`https://polygon-rpc.com`, which validates fine) — mainnet is pre-added in
// virtually every wallet so the add path rarely fires, and this avoids routing
// users' mainnet wallet traffic through our Alchemy quota.
const amoyChain = amoyRpcUrl
  ? {
      ...polygonAmoy,
      rpcUrls: {
        ...polygonAmoy.rpcUrls,
        default: { http: [amoyRpcUrl] },
      },
    }
  : polygonAmoy; // No Alchemy key → unchanged (same public-RPC behavior as before).

// Configure chains and transports based on the deploy target.
// Always define all transports to satisfy TypeScript, but only use the chains configured.
const allTransports = {
  [polygonAmoy.id]: http(amoyRpcUrl, { timeout: 15_000 }),
  [polygon.id]: http(polygonRpcUrl, { timeout: 15_000 }),
};

// Override RainbowKit's default "Popular" wallet group to remove Rainbow Wallet.
// Order and entries mirror getDefaultConfig's built-in list (v2.2.9) minus rainbowWallet.
// EIP-6963 auto-discovery (wagmi default multiInjectedProviderDiscovery: true) is
// unchanged — installed browser extensions still appear under "Installed".
export const config: Config = getDefaultConfig({
  appName: 'Norosi',
  projectId: projectId || 'dummy-project-id', // 空の場合はダミーIDを使用
  chains: isMainnetTarget ? [polygon] : [amoyChain],
  transports: allTransports,
  storage,
  ssr: true, // SSRサポートを有効化
  wallets: [
    {
      groupName: 'Popular',
      wallets: [safeWallet, baseAccount, metaMaskWallet, walletConnectWallet],
    },
  ],
});
