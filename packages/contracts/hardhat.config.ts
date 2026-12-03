import { HardhatUserConfig } from 'hardhat/config';
import '@nomicfoundation/hardhat-toolbox';
import '@nomicfoundation/hardhat-ignition-ethers';
import 'hardhat-gas-reporter';
import 'solidity-coverage';
import { isAddress, getAddress, ZeroAddress } from 'ethers';
// Issue #153: register the `transfer-ownership` task (Safe two-step handoff).
import './tasks/transfer-ownership';

// Load env with per-network layering for robust testnet/mainnet separation
// (Issue #153). dotenv does NOT override already-set vars, so the FIRST file
// loaded wins: we load the network-specific `.env.<network>` FIRST, then the
// shared base `.env`. This keeps Mainnet-only, Ledger-owner config
// (LEDGER_ACCOUNT / INITIAL_AUTHORIZED_SIGNER / ROYALTY_RECEIVER / ROYALTY_BPS /
// ENFORCEMENT_DECISION) in `.env.polygon` and OUT of the shared `.env`, so a
// `--network amoy` (testnet) deploy never inherits Ledger mode or Mainnet
// addresses. Missing overlay files are a silent no-op — with no `.env.<network>`
// only `.env` loads, exactly as before (backward compatible). Shell-exported
// vars still win over both (dotenv no-override).
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const dotenv = require('dotenv');
  const argv = process.argv;
  let targetNetwork = process.env.HARDHAT_NETWORK || '';
  const nIdx = argv.indexOf('--network');
  if (nIdx !== -1 && argv[nIdx + 1]) {
    targetNetwork = argv[nIdx + 1];
  } else {
    const eqArg = argv.find((a) => a.startsWith('--network='));
    if (eqArg) targetNetwork = eqArg.slice('--network='.length);
  }
  if (targetNetwork) {
    dotenv.config({ path: `.env.${targetNetwork}` }); // network overlay (loaded first = wins)
  }
  dotenv.config(); // shared base `.env`
} catch (e) {
  // dotenv not required if env vars are set directly
}

// Issue #153: optional Ledger (hardware-wallet) signing for the Mainnet deploy.
// When LEDGER_ACCOUNT (a *public* address) is set, the PRIVATE_KEY-authoritative
// networks (sepolia / amoy / polygon) sign via the Ledger device instead of a
// plaintext key in `.env`. Validate HERE — the config is evaluated before any
// script runs, and the plugin throws a cryptic error on a malformed
// `ledgerAccounts` entry, so we want the clear [NOROSI] message first. This runs
// AFTER dotenv.config() above so `.env` is already loaded.
const ledgerAccountRaw = (process.env.LEDGER_ACCOUNT || '').trim();
const useLedger = ledgerAccountRaw !== '';
let ledgerAccount = '';
if (useLedger) {
  if (!isAddress(ledgerAccountRaw) || ledgerAccountRaw === ZeroAddress) {
    throw new Error(
      `[NOROSI] LEDGER_ACCOUNT must be a valid non-zero address. Got: '${ledgerAccountRaw}'`,
    );
  }
  ledgerAccount = getAddress(ledgerAccountRaw); // checksummed
  // Loaded ONLY on the deploy machine (LEDGER_ACCOUNT set). Never in CI/tests,
  // so node-hid is fetched but the plugin is never loaded there.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@nomicfoundation/hardhat-ledger');
}

// Signing config spread into every PRIVATE_KEY-authoritative network. In Ledger
// mode `accounts` is OMITTED so the remote RPC's eth_accounts ([]) merges with
// [ledgerAccount] → getSigners()[0] is the Ledger signer (the plugin routes
// eth_sendTransaction to the device at deploy time).
const signingConfig = useLedger
  ? { ledgerAccounts: [ledgerAccount] }
  : { accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [] };

const config: HardhatUserConfig = {
  solidity: {
    version: '0.8.24',
    settings: {
      optimizer: {
        enabled: true,
        // Issue #58: lowered from 200 to 75 for ReentrancyGuardTransient.
        // Issue #59: the original bool-isMintContext approach forced runs=1
        // and still overshot EIP-170. The Codex-refined structural rewrite
        // (mint single-parent path + post-mint external-only setters + retired
        // generic machinery) frees enough headroom to keep runs at 75 — the
        // same setting the pre-#59 baseline used.
        runs: 75,
      },
      // Issue #58: bumped to 'cancun' so OpenZeppelin's ReentrancyGuardTransient
      // (EIP-1153 tload/tstore) compiles. Polygon (mainnet + Amoy) supports
      // Cancun opcodes via the Bhilai upgrade (2024-04). No effect on existing
      // logic — Cancun is a strict superset of Shanghai.
      evmVersion: 'cancun',
      viaIR: true,
      metadata: {
        bytecodeHash: 'none',
      },
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
      blockGasLimit: 30_000_000, // Increased for SSTORE2 tests
    },
    localhost: {
      url: 'http://127.0.0.1:8545',
    },
    sepolia: {
      url: process.env.SEPOLIA_RPC_URL || '',
      ...signingConfig,
      chainId: 11155111,
    },
    // Polygon networks
    polygon: {
      url: process.env.POLYGON_RPC_URL || 'https://polygon-rpc.com',
      ...signingConfig,
      chainId: 137,
    },
    amoy: {
      url: process.env.AMOY_RPC_URL || 'https://rpc-amoy.polygon.technology',
      ...signingConfig,
      chainId: 80002,
    },
    // MAINNET REMOVED - Testnet deployment only (except Polygon)
  },
  gasReporter: {
    enabled: process.env.REPORT_GAS === 'true',
    currency: 'USD',
    coinmarketcap: process.env.COINMARKETCAP_API_KEY,
  },
  etherscan: {
    // Etherscan API V2 - Single API key for all chains
    apiKey: process.env.ETHERSCAN_API_KEY || '',
    customChains: [
      {
        network: 'polygonAmoy',
        chainId: 80002,
        urls: {
          apiURL: 'https://api.etherscan.io/v2/api?chainid=80002',
          browserURL: 'https://amoy.polygonscan.com',
        },
      },
      {
        network: 'polygon',
        chainId: 137,
        urls: {
          apiURL: 'https://api.etherscan.io/v2/api?chainid=137',
          browserURL: 'https://polygonscan.com',
        },
      },
    ],
  },
  paths: {
    sources: './contracts',
    tests: './test',
    cache: './cache',
    artifacts: './artifacts',
  },
  typechain: {
    outDir: 'typechain-types',
    target: 'ethers-v6',
  },
};

export default config;
