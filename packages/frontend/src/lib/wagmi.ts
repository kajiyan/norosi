import { http, createStorage, type Config } from 'wagmi';
import { getDefaultConfig } from '@rainbow-me/rainbowkit';
import { safeWallet, baseAccount, metaMaskWallet } from '@rainbow-me/rainbowkit/wallets';
import { STORAGE_KEYS, safeStorage } from '@/constants/storage';
import { getChainId, polygonAmoyChain, polygonChain, withRpcUrl } from '@/lib/chain/chainUtils';
import { openMetaMaskDeeplink } from '@/lib/wallet/metaMaskHandoff';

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
const isMainnetTarget = targetChainId === polygonChain.id;

// Add-network RPC fix (Issue #328 / #438).
//
// On mobile, RainbowKit connects MetaMask via the MetaMask SDK connector, whose
// `switchChain` — when the target chain is NOT yet in the wallet — issues
// `wallet_addEthereumChain` using `chain.rpcUrls.default.http[0]` whenever no
// `addEthereumChainParameter` is supplied (and NEITHER our useTargetChainSwitch
// NOR RainbowKit's ChainModal supplies one). MetaMask validates that RPC with an
// `eth_chainId` call before adding the network. A URL that does not answer FAILS
// that validation (`-32603`), so the add — and therefore the whole switch — fails
// with 4902 and the wallet stays on the wrong chain. That is what viem's default
// Amoy RPC did in #328, and both viem defaults were retired outright in 2026-07
// (#438), so neither chain object here carries a viem default any more.
//
// Amoy gets the Alchemy URL as its `default.http[0]` (confirmed on-device in #328).
// This is the single-source fix: the connector reads it for EVERY add path (manual
// switch, RainbowKit modal, connect-time initialChain). App READS are unaffected
// — they use the `transports` map below, not `chain.rpcUrls`. The connector only
// sends `http[0]`, so index 0 must be the reliable URL (a fallback array is not
// forwarded to the wallet). Polygon mainnet keeps a keyless public RPC
// (PUBLIC_RPC_URLS), and must: the production Alchemy key is restricted to the
// norosi.xyz origin, so a wallet app (which sends no Origin) gets 403 from it and the
// add would fail (the stg key did work from a wallet in #328). It also keeps users' mainnet
// wallet traffic off our Alchemy quota. MetaMask ships Polygon built in, so the add
// path fires only for a wallet that does not know the chain; that path has NOT been
// exercised on a device with this URL (it answers `eth_chainId` to wallet-like clients).
// No Alchemy key → the keyless public RPC (local setups only; stg is guarded in sst.config.ts).
const amoyChain = amoyRpcUrl ? withRpcUrl(polygonAmoyChain, amoyRpcUrl) : polygonAmoyChain;

// Configure chains and transports based on the deploy target.
// Always define all transports to satisfy TypeScript, but only use the chains configured.
// `http(undefined)` reads through the chain's default RPC, i.e. PUBLIC_RPC_URLS — a local
// setup without a key only (hosted stages cannot be deployed without one, sst.config.ts),
// and the CSP reports each such read as a violation: see PUBLIC_RPC_URLS.
const allTransports = {
  [polygonAmoyChain.id]: http(amoyRpcUrl, { timeout: 15_000 }),
  [polygonChain.id]: http(polygonRpcUrl, { timeout: 15_000 }),
};

// No wallet SDK may phone home on page load. The Base Account SDK sends usage telemetry
// (device ID, page path) to Coinbase unless this is off; RainbowKit spreads the wallet
// function's own properties into wagmi's baseAccount connector.
baseAccount.preference = { telemetry: false };

// Mobile deep-link handoff (lib/wallet/metaMaskHandoff.ts). RainbowKit 2.2.10+ forwards this
// to the MetaMask SDK as `preferredOpenLink`, so the SDK hands us its `metamask://` link
// instead of navigating itself, and a launch the browser drops (no user activation after an
// await) gets a retry tap. Only the mobile SDK lane calls it: the desktop extension, the
// WalletConnect QR and MetaMask's in-app browser (injected provider) never do.
metaMaskWallet.openDeeplink = openMetaMaskDeeplink;

// Override RainbowKit's default "Popular" wallet group. Order mirrors getDefaultConfig's
// built-in list (v2.2.11) minus rainbowWallet and walletConnectWallet. walletConnectWallet
// builds Reown's AppKit modal at startup, which posts the full page URL (coordinates,
// token IDs, wallet addresses) to pulse.walletconnect.org on every load with no opt-out.
// MetaMask's own QR (desktop without the extension) still connects over the WalletConnect relay.
// EIP-6963 auto-discovery (wagmi default multiInjectedProviderDiscovery: true) is
// unchanged — installed browser extensions still appear under "Installed".
export const config: Config = getDefaultConfig({
  appName: 'Norosi',
  projectId: projectId || 'dummy-project-id', // 空の場合はダミーIDを使用
  chains: isMainnetTarget ? [polygonChain] : [amoyChain],
  transports: allTransports,
  storage,
  ssr: true, // SSRサポートを有効化
  wallets: [
    {
      groupName: 'Popular',
      wallets: [safeWallet, baseAccount, metaMaskWallet],
    },
  ],
});
