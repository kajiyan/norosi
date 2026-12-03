import { baseAccount, metaMaskWallet } from '@rainbow-me/rainbowkit/wallets';
import { config } from '../wagmi';
import { getChainId } from '@/lib/chain/chainUtils';
import { openMetaMaskDeeplink } from '@/lib/wallet/metaMaskHandoff';

// Mock wagmi
jest.mock('wagmi', () => ({
  createConfig: jest.fn((config) => config),
  http: jest.fn((url) => ({ url })),
  createStorage: jest.fn((config) => config),
}));

// The chain objects are the real ones from chainUtils (viem/chains + PUBLIC_RPC_URLS),
// so the add-network RPC (#328 / #438) is asserted against what a wallet would receive.

// Mock @rainbow-me/rainbowkit
jest.mock('@rainbow-me/rainbowkit', () => ({
  getDefaultConfig: jest.fn((config) => config),
}));

// Mock storage constants
jest.mock('@/constants/storage', () => ({
  STORAGE_KEYS: {
    WAGMI_STORAGE: 'norosi-wagmi',
  },
  safeStorage: {
    getItem: jest.fn(() => null),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  },
}));

describe('Wagmi設定', () => {
  it('configが定義されている', () => {
    expect(config).toBeDefined();
  });

  it('正しいアプリ名が設定されている', () => {
    expect((config as unknown as { appName: string }).appName).toBe('Norosi');
  });

  it('正しいプロジェクトIDが設定されている', () => {
    expect((config as unknown as { projectId: string }).projectId).toBe('dummy-project-id');
  });

  // NEXT_PUBLIC_CHAIN_ID is unset in the Jest env → getChainId() returns the
  // default 80002 → non-mainnet (staging/local) branch. Each stage ships
  // exactly one chain, so staging must expose ONLY polygonAmoy.
  it('非 mainnet ステージでは polygonAmoy のみをサポートしている', () => {
    expect(config.chains).toBeDefined();
    expect(config.chains).toHaveLength(1);

    const chainIds = config.chains.map((chain: { id: number }) => chain.id);
    expect(chainIds).toContain(80002); // polygonAmoy
    expect(chainIds).not.toContain(137); // polygon は staging に出さない
  });

  // Invariant the mint/relay switch action relies on: the single configured chain
  // IS the app's target chain, so switchChain({ chainId: getChainId() }) targets
  // exactly config.chains[0]. Guards the getChainId()/wagmi-config drift (e.g.
  // getChainId() accepting a chain id that wagmi.ts does not configure).
  it('不変条件: config.chains[0].id === getChainId()（非 mainnet / 80002）', () => {
    expect(config.chains).toHaveLength(1);
    expect(config.chains[0].id).toBe(getChainId());
    expect(getChainId()).toBe(80002);
  });

  it('mainnet ステージ (NEXT_PUBLIC_CHAIN_ID=137) では polygon のみをサポートしている', () => {
    const prev = process.env.NEXT_PUBLIC_CHAIN_ID;
    process.env.NEXT_PUBLIC_CHAIN_ID = '137';
    try {
      let mainnetConfig!: typeof config;
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        mainnetConfig = require('../wagmi').config;
      });

      expect(mainnetConfig.chains).toHaveLength(1);
      const chainIds = mainnetConfig.chains.map((chain: { id: number }) => chain.id);
      expect(chainIds).toContain(137); // polygon
      expect(chainIds).not.toContain(80002); // polygonAmoy は production に出さない
      // Invariant: production's single chain IS getChainId() (137).
      expect(mainnetConfig.chains[0].id).toBe(getChainId());
      expect(getChainId()).toBe(137);
    } finally {
      if (prev === undefined) {
        delete process.env.NEXT_PUBLIC_CHAIN_ID;
      } else {
        process.env.NEXT_PUBLIC_CHAIN_ID = prev;
      }
    }
  });
});

// Issue #328 root fix: the CONFIGURED Amoy chain object must carry a reliable
// `rpcUrls.default.http[0]` (Alchemy) so the MetaMask connector's
// wallet_addEthereumChain uses it — the public Amoy RPC that was viem's default
// then failed MetaMask's validation on mobile (4902), and Alchemy is the URL
// confirmed on-device. Without a key both chains fall back to the keyless public
// RPC of chainUtils (#438). These directly exercise the override
// branch so deleting/breaking it fails a test (the module-level `config` above
// runs with NO key, so it never covers this branch on its own).
describe('#328 add-network RPC 上書き', () => {
  const reimportConfig = (): typeof config => {
    let cfg!: typeof config;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cfg = require('../wagmi').config;
    });
    return cfg;
  };

  const withEnv = (overrides: Record<string, string | undefined>, fn: () => void) => {
    const prev: Record<string, string | undefined> = {};
    for (const key of Object.keys(overrides)) {
      prev[key] = process.env[key];
      const value = overrides[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      fn();
    } finally {
      for (const key of Object.keys(overrides)) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    }
  };

  const rpc0 = (cfg: typeof config) =>
    (cfg.chains[0] as unknown as { rpcUrls: { default: { http: string[] } } }).rpcUrls.default
      .http[0];

  it('stg + Alchemy キー: Amoy の default RPC が Alchemy に上書きされる', () => {
    withEnv(
      { NEXT_PUBLIC_ALCHEMY_API_KEY: 'fake-key-123', NEXT_PUBLIC_CHAIN_ID: undefined },
      () => {
        const cfg = reimportConfig();
        expect(cfg.chains[0].id).toBe(80002);
        expect(rpc0(cfg)).toBe('https://polygon-amoy.g.alchemy.com/v2/fake-key-123');
      },
    );
  });

  it('stg + Alchemy キー未設定: Amoy は公開 RPC のまま（fallback。fail-fast は infra ガード側）', () => {
    withEnv({ NEXT_PUBLIC_ALCHEMY_API_KEY: undefined, NEXT_PUBLIC_CHAIN_ID: undefined }, () => {
      const cfg = reimportConfig();
      expect(cfg.chains[0].id).toBe(80002);
      expect(rpc0(cfg)).toBe('https://polygon-amoy-bor-rpc.publicnode.com');
    });
  });

  it('本番 + Alchemy キー: Polygon は上書きしない（公開 RPC 据え置き・Amoy に化けない）', () => {
    withEnv({ NEXT_PUBLIC_ALCHEMY_API_KEY: 'fake-key-123', NEXT_PUBLIC_CHAIN_ID: '137' }, () => {
      const cfg = reimportConfig();
      expect(cfg.chains[0].id).toBe(137);
      expect(rpc0(cfg)).toBe('https://polygon-bor-rpc.publicnode.com');
    });
  });
});

describe('ウォレットピッカーから Rainbow を除外', () => {
  type ConfigWithWallets = {
    wallets?: Array<{ groupName: string; wallets: Array<{ id?: string }> }>;
  };

  it('Popular グループが定義されている', () => {
    const wallets = (config as unknown as ConfigWithWallets).wallets;
    expect(Array.isArray(wallets)).toBe(true);
    expect(wallets).toHaveLength(1);
    expect(wallets![0].groupName).toBe('Popular');
  });

  it('rainbowWallet は含まれない', () => {
    const wallets = (config as unknown as ConfigWithWallets).wallets;
    const ids = wallets![0].wallets.map((w) => w.id);
    expect(ids).not.toContain('rainbow');
  });

  it('walletConnectWallet は含まれない（Reown の AppKit が読込時に完全な URL を送るため）', () => {
    const wallets = (config as unknown as ConfigWithWallets).wallets;
    const ids = wallets![0].wallets.map((w) => w.id);
    expect(ids).not.toContain('walletConnect');
  });

  it('現在 curated している safe / baseAccount / metaMask を順序維持で含む', () => {
    const wallets = (config as unknown as ConfigWithWallets).wallets;
    const ids = wallets![0].wallets.map((w) => w.id);
    expect(ids).toEqual(['safe', 'baseAccount', 'metaMask']);
  });
});

describe('ウォレット SDK のテレメトリ', () => {
  it('Base Account SDK のテレメトリを止める（RainbowKit がコネクタの preference に渡す）', () => {
    expect(baseAccount.preference).toEqual({ telemetry: false });
  });
});

describe('モバイルのディープリンク受け渡し', () => {
  it('metaMaskWallet.openDeeplink にアプリ側のランチャーを渡す（RainbowKit 2.2.10+ が SDK の preferredOpenLink へ展開）', () => {
    expect(metaMaskWallet.openDeeplink).toBe(openMetaMaskDeeplink);
  });
});
