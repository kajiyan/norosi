# GeoRelationalNFT (NOROSI)

## このリポジトリについて

NOROSI のソースコードです。スマートコントラクト、Subgraph 定義、Web アプリケーションのソースコードを、非公開の開発リポジトリから取り出して公開しています。

| 対象 | 場所 |
| --- | --- |
| スマートコントラクト | [packages/contracts/contracts/](packages/contracts/contracts/)（GeoRelationalNFT.sol、Fumi.sol ほか） |
| Subgraph 定義 | [packages/subgraph/](packages/subgraph/)（schema.graphql、subgraph.template.yaml、src/mapping.ts） |
| Web アプリケーション | [packages/frontend/](packages/frontend/)（Next.js） |

### 調査時の版と現行の版

- **調査時の版**：タグ [`survey-2026-07`](https://github.com/kajiyan/norosi/tree/survey-2026-07)。2026-07-29 の調査で、実験用サイト stg.norosi.xyz に配備されていた版です（開発リポジトリの 1c9bb8a、2026-07-28）。7/15・7/24・7/28 の回は、これより前の版で行いました。
  - 3 条件の切り替え（`?cond=A|B|C`）は、このタグの [packages/frontend/src/lib/experiment/readCondition.ts](https://github.com/kajiyan/norosi/blob/survey-2026-07/packages/frontend/src/lib/experiment/readCondition.ts) にあります。現行の版にはありません。
  - 調査のコントラクトは、Polygon Amoy の [`0xE6039D476D85098A61Fc7aB60aB78439852C5B83`](https://amoy.polygonscan.com/address/0xE6039D476D85098A61Fc7aB60aB78439852C5B83) です（2026-11-12 に停止）。
  - LICENSE（MIT）は、タグ survey-2026-07 の版にも適用します。
- **現行の版**：main。公開作品 [norosi.xyz](https://norosi.xyz) の版です（開発リポジトリの 828f0fa、2026-11-26）。Polygon メインネットの V2 [`0x9041a95B7257597eF046E9e9a9fE81CB00F07452`](https://polygonscan.com/address/0x9041a95B7257597eF046E9e9a9fE81CB00F07452) で動いています。

### このリポジトリに含めていないもの

- 調査データ（回答、追跡調査、GA4 の書き出し）
- 8th Wall の XR Engine などの本体（packages/frontend/public/vendor/8thwall/ と、調査時の版（タグ survey-2026-07）にだけある packages/frontend/public/ar8-poc/assets/）。Git LFS のポインタだけを置いています。
- packages/infra（AWS への配備）、.github（CI と配備のワークフロー）、docs/、CLAUDE.md などの開発用の文書

そのため、次のものはこのリポジトリだけでは動きません。

- AR 表示（/ar8）。8th Wall の本体がありません。
- packages/frontend の `src/lib/analytics/__tests__/gtmSpec.test.ts` と、ルートの `pnpm gtm:setup:test`。調査データと同じ場所にある GTM の設定を読みます。
- 配備。packages/infra と .github がありません。pnpm-lock.yaml には packages/infra の記録が残っています。

git-lfs を入れた環境で clone すると、LFS の本体を取りに行って失敗します。`GIT_LFS_SKIP_SMUDGE=1 git clone https://github.com/kajiyan/norosi.git` で clone してください。

---

A cutting-edge NFT system combining geographic location, H3 spatial indexing, and advanced on-chain features with a modular pnpm monorepo architecture.

## 🌟 Features

### Core Functionality

- **4-Level H3 Geospatial Indexing**: Multi-resolution hex indexing (r6: ~3.2km, r8: ~0.5km, r10: ~0.07km, r12: ~0.01km) for multi-scale geographic discovery
- **ERC-5521 (Referable NFT) references**: implements the specification's `IERC_5521` interface (ERC-165 id `0x74342b55`). Each child's mint-time parent reference is recorded on both the child and the parent, and the parent–child distance is computed at mint. The specification's `TargetContract` half (other contracts writing inbound references) is deliberately not implemented
  - Self-contract references during mint for tree integrity; external NFTs via post-mint updates (one-way: recorded on the referring token only; the external contract is not notified)
  - Permission model: TokenA owner controls references (TokenB permission not required)
- **ERC-721 Enumerable**: Full token enumeration support for efficient querying
- **EIP-712 Signed Minting**: Gasless minting with structured data signing and replay protection
- **Hybrid Text Storage**: Threshold-based optimization (≤54 bytes inline, ≥55 bytes SSTORE2)
- **On-chain SVG Generation**: Dynamic 9-12KB SVG with sine wave animations
- **Modular Architecture**: Separated logic for distance calculation (GeoMath) and metadata formatting (GeoMetadata)
- **Simplified TokenID Encoding**: Decimal-based encoding for easy coordinate extraction

### Technical Highlights

- **Smart Contracts**: ERC-721 with geographical metadata + advanced features
- **Type-Safe Frontend**: End-to-end typed contract access via Viem + wagmi
- **Modern Tooling**: Hardhat, Viem, TypeScript, PNPM monorepo, Jest, Vitest
- **Gas Optimized**: Modular design, SSTORE2, decimal encoding, viaIR compilation
- **Security**: OpenZeppelin v5.x, EIP-712, pausable functionality, safe external calls
- **Test Coverage**: Hardhat (contracts), Jest (frontend), Vitest (infra) and Matchstick (subgraph) test suites

**Brand**: NOROSI | **Domain**: norosi.xyz

## 🌐 Deployed Contracts

### Polygon Mainnet (V2, production)

Live at [norosi.xyz](https://norosi.xyz) (Chain ID: 137). Deployed 2026-11-20, replacing V1 (production since 2026-06-08):

- **GeoRelationalNFT**: [`0x9041a95B7257597eF046E9e9a9fE81CB00F07452`](https://polygonscan.com/address/0x9041a95B7257597eF046E9e9a9fE81CB00F07452)
- **DateTime**: [`0xc91759f8aADccf0506b1C897731b7BF10817918f`](https://polygonscan.com/address/0xc91759f8aADccf0506b1C897731b7BF10817918f)
- **GeoMath**: [`0x4b55fAaEeAb6D795bc7a8C751769e06c5CA6642F`](https://polygonscan.com/address/0x4b55fAaEeAb6D795bc7a8C751769e06c5CA6642F)
- **NOROSIIcons**: [`0x6BbeAF9e29CDDc17B23CFc957f820c0B9972F6F6`](https://polygonscan.com/address/0x6BbeAF9e29CDDc17B23CFc957f820c0B9972F6F6)
- **Fumi**: [`0x2C0ecD496e819476678c84327B89695dadaC3e40`](https://polygonscan.com/address/0x2C0ecD496e819476678c84327B89695dadaC3e40)
- **GeoMetadata**: [`0x8ff39A12018b3CBb72863A8dacC53a07872040cc`](https://polygonscan.com/address/0x8ff39A12018b3CBb72863A8dacC53a07872040cc) (active renderer)

> **V2 (2026-11-20)** — the 490 tokens of V1 ([`0xCD33…90C8`](https://polygonscan.com/address/0xCD33d337b5f25f417689E2aB249125DaB8AD90C8), now paused) were re-minted 1:1 into this contract; V1 item URLs redirect here. V1 differs from the code in this repository: it does not implement the ERC-5521 interface (`supportsInterface(0x74342b55)` is `false`), measures distance on a flat plane, has a `Rarity` attribute and no `Waves` / `Weather`, its weather icon does not render (#426), and its image contracts cannot be replaced.

Owner, authorized signer and royalty receiver are three separate accounts.

### Amoy Testnet (V5.0)

All contracts deployed on Amoy (Chain ID: 80002):

- **DateTime**: [`0x2cFF9Fcf49398D5E30b1d68bF07aC51634e8289D`](https://amoy.polygonscan.com/address/0x2cFF9Fcf49398D5E30b1d68bF07aC51634e8289D)
- **GeoMath**: [`0xDda92e03c44c60C890d9171A618a74Bb2004E66D`](https://amoy.polygonscan.com/address/0xDda92e03c44c60C890d9171A618a74Bb2004E66D)
- **NOROSIIcons**: [`0xF94b7e7ED92c48d52E18d8C0fEfFFaBA019889d1`](https://amoy.polygonscan.com/address/0xF94b7e7ED92c48d52E18d8C0fEfFFaBA019889d1)
- **Fumi**: [`0xA0eD60c81544c73bD2bF88C224095d2A73Cb7983`](https://amoy.polygonscan.com/address/0xA0eD60c81544c73bD2bF88C224095d2A73Cb7983)
- **GeoMetadata**: [`0x8e029862eFEF961ef53924cB16b964F31c627a6c`](https://amoy.polygonscan.com/address/0x8e029862eFEF961ef53924cB16b964F31c627a6c) (active renderer)
- **GeoRelationalNFT**: [`0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0`](https://amoy.polygonscan.com/address/0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0)

**Network**: Amoy (Polygon PoS testnet) | **Deployed**: 2026-11-12 | **Contract Version**: V5.0 (the Mainnet V2 code, Issue #426: weather icons drawn as paths, swappable renderer)

> **V5.0 (2026-11-12)** — rehearsal of the Mainnet V1 → V2 cutover. The 65 tokens of V4.1 (`0xE603…5B83`, now paused) were re-minted 1:1 into this contract; V4.1 item URLs redirect here.

**Subgraph**: [v5.0](https://api.studio.thegraph.com/query/1754823/norosi-dev/v5.0) — slug `norosi-dev`, indexes the V5.0 contract (dev cut over 2026-11-12). Studio archives earlier versions once a new one is deployed (`v4.1` already answers "Not found"; `v4.2` will follow), so do not point anything at them.

See [packages/contracts/DEPLOYMENT_GUIDE.md](packages/contracts/DEPLOYMENT_GUIDE.md) for detailed **testnet** deployment information. For **Polygon Mainnet**, use [packages/contracts/DEPLOYMENT.md](packages/contracts/DEPLOYMENT.md) (Ledger flow — owner key never in `.env`).

## 📦 Monorepo Structure

This project is organized as a pnpm workspace monorepo:

```
packages/
├── contracts/      # Smart contracts (Hardhat + Solidity)
├── subgraph/       # The Graph indexer for on-chain data
└── frontend/       # Next.js web application (React + wagmi)
```

Each package is independently buildable and testable, with shared dependencies managed at the workspace root.

## 🚀 Quick Start

### Prerequisites

- Node.js >= 22.20.0 (Recommended: Use Volta)
- pnpm >= 10.18.2 (Auto-managed via Corepack)

### Installation

```bash
# Install Volta (recommended)
curl https://get.volta.sh | bash
volta install node@22

# Enable Corepack and install dependencies
corepack enable
pnpm install
```

### Build All Packages

```bash
# Build every package that defines a build script (e.g. frontend)
pnpm build

# Compile the smart contracts (contracts has no build script — use compile)
pnpm contracts:compile

# Build a specific package
pnpm --filter @geo-nft/frontend build
```

### Development Workflow

```bash
# Compile smart contracts
pnpm contracts:compile

# Run all tests (contracts + frontend + infra + subgraph)
pnpm test

# Start frontend development server
pnpm frontend:dev
```

## 💡 Usage Example

Inside `packages/frontend`, read on-chain data with Viem (the project uses Viem, never
ethers.js; the `@/…` import aliases below resolve only within the frontend package):

```typescript
import { createPublicClient, http } from 'viem';
import { getChain } from '@/lib/chain/chainUtils';
import { NOROSI_ADDRESS, NOROSI_ABI } from '@/contracts';

// Server-side read. Take the chain from chainUtils (not from viem/chains) and pass the RPC
// URL explicitly; in the browser, read through the wagmi config instead.
const publicClient = createPublicClient({
  chain: getChain(),
  transport: http(process.env.RPC_URL),
});
const contract = { address: NOROSI_ADDRESS, abi: NOROSI_ABI } as const;
const tokenId = 0n;

// Viem returns Solidity structs by property name — never by index.
const decoded = await publicClient.readContract({
  ...contract,
  functionName: 'decodeTokenId',
  args: [tokenId],
});
// latitude/longitude are signed int256 millionths of a degree (35.6789° === 35678900).
// Sign comes from the tokenId quadrant (bit 0 = lat < 0, bit 1 = lon < 0); 0 is
// non-negative and sets neither sign bit. Divide by 1e6 to get degrees.
const latitude = Number(decoded.latitude) / 1e6;
const longitude = Number(decoded.longitude) / 1e6;

// The message getter is textOf() (there is no getMessage()).
const message = await publicClient.readContract({
  ...contract,
  functionName: 'textOf',
  args: [tokenId],
});

// tokenURI() returns a data: URI containing the fully on-chain SVG.
const tokenURI = await publicClient.readContract({
  ...contract,
  functionName: 'tokenURI',
  args: [tokenId],
});

console.log('Latitude:', latitude, 'Longitude:', longitude);
console.log('Message:', message);
```

> **End-user minting** is gasless via EIP-712: the frontend requests an authorized
> signature from `/api/signature`, then submits it through the contract's
> `signedMint(to, latitude, longitude, elevation, colorIndex, message, h3, deadline, signature)`,
> where `h3` is an `H3Params` struct (r6/r8/r10/r12) and `colorIndex` is `0–13`. (A separate
> flat `mint(...)` entry point exists but is **owner-only**.) The implementation authority is
> [`packages/frontend/src/hooks/useNorosi.ts`](packages/frontend/src/hooks/useNorosi.ts).
> The four H3 indices are not exposed by a getter — they are emitted in the `FumiMinted`
> event log (read via RPC `getLogs`, or the subgraph in this app).

More examples in [packages/contracts/test/](packages/contracts/test/) directory.

## 🏗️ Architecture

### Contract Hierarchy

```
GeoRelationalNFT
  ├─ ERC721 (base NFT)
  ├─ ERC721Enumerable (token enumeration)
  ├─ IERC5521 (identical to the ERC-5521 specification's IERC_5521)
  ├─ IERC4906 (metadata update events)
  ├─ Ownable (access control)
  ├─ Pausable (emergency stop)
  └─ EIP712 (signed data)
```

### Key Features

1. **Decimal-Encoded TokenID**: Simple encoding (quadrant × 10^20 + |lat| × 10^10 + |lon|)
2. **4-Level H3 Geospatial Indexing**: Four resolutions (r6, r8, r10, r12) for multi-scale discovery
3. **Modular Architecture**: Separated GeoMath and GeoMetadata contracts
4. **Hybrid Text Storage**: Inline + SSTORE2 optimization
5. **ERC-5521 references (`IERC_5521`)**: mint-time parent–child references recorded on both tokens, one-way references to external NFTs, and the parent–child distance computed at mint. Inbound notification from other contracts (`TargetContract`) is deliberately not implemented
6. **On-chain SVG**: Dynamic generation via Fumi.sol with enhanced parameters

### Contract Specifications

- **GeoRelationalNFT**: ~23 KB (under 24KB limit ✅)
- **GeoMath**: ~2 KB (great-circle distance, Haversine; within 1 m of a floating-point Haversine anywhere on the globe)
- **GeoMetadata**: ~8 KB (renderer: tokenURI / contractURI JSON, coordinate formatting, attributes)
- **Fumi (SVG)**: ~22 KB (waves, message layout on the 9×6 grid and its XML escaping, 2703-byte sine LUT)
- **NOROSIIcons**: ~18 KB (weather icon outlines)
- **DateTime**: ~1 KB (Rata Die algorithm)
- **SSTORE2**: ~0.5 KB (bytecode storage)

## 🧪 Testing

Run the contract test suite:

```bash
# Run all tests
pnpm test

# With coverage
pnpm --filter @geo-nft/contracts test:coverage

# Specific test
pnpm test -- --grep "should mint with H3"
```

Test coverage includes:

- ✅ Core minting functions
- ✅ 4-level H3 parameter integration
- ✅ EIP-712 signatures
- ✅ References (ERC-5521 `IERC_5521`)
- ✅ Distance calculations via GeoMath
- ✅ SSTORE2 storage
- ✅ TokenURI generation with Fumi and GeoMetadata
- ✅ Decimal tokenId encoding/decoding
- ✅ ERC721Enumerable functionality

## 📜 Available Scripts

### Root Level (Workspace Commands)

```bash
# Build & Test
pnpm build              # Build all packages
pnpm test               # Run all tests
pnpm clean              # Clean all build artifacts
pnpm typecheck          # Type-check all packages
pnpm lint               # Lint all packages
pnpm format             # Format all code
pnpm format:check       # Check formatting

# Package-specific shortcuts
pnpm contracts:compile  # Compile smart contracts
pnpm contracts:test     # Run contract tests
pnpm frontend:dev       # Start frontend dev server
pnpm frontend:build     # Build frontend for production
pnpm frontend:test      # Run frontend tests
```

### Contracts (`packages/contracts/`)

```bash
pnpm compile          # Compile Solidity contracts
pnpm test             # Run Hardhat tests
pnpm test:coverage    # Run tests with coverage
pnpm deploy:amoy      # Deploy to Amoy (testnet)
pnpm deploy:polygon   # Deploy to Polygon Mainnet (see DEPLOYMENT.md, Ledger flow)
pnpm node             # Start local Hardhat node
pnpm clean            # Clean artifacts
```

### Frontend (`packages/frontend/`)

```bash
pnpm dev              # Start dev server (Turbopack)
pnpm dev:ssl          # Start HTTPS dev server (for MetaMask)
pnpm generate:certs   # Generate SSL certificates for HTTPS
pnpm build            # Build for production
pnpm start            # Start production server
pnpm test             # Run Jest tests
pnpm test:watch       # Run tests in watch mode
pnpm test:coverage    # Run tests with coverage
pnpm lint             # Lint code
pnpm typecheck        # Type check
pnpm clean            # Clean build artifacts
```

#### HTTPS Development Setup (Recommended for Web3)

For MetaMask and other Web3 wallet integration, HTTPS is recommended:

```bash
# 1. Install mkcert (one-time setup)
brew install mkcert        # macOS
brew install nss           # Firefox support

# 2. Generate SSL certificates
cd packages/frontend
pnpm generate:certs

# 3. Start HTTPS development server
pnpm dev:ssl

# 4. Open https://localhost:3443 in your browser
```

See [packages/frontend/README.md](packages/frontend/README.md) for detailed setup instructions and troubleshooting.

### Subgraph (`packages/subgraph/`)

```bash
pnpm codegen              # Generate types from schema
pnpm codegen:amoy         # Generate for Amoy
pnpm codegen:polygon      # Generate for Polygon
pnpm build                # Build subgraph (Amoy)
pnpm build:polygon        # Build for Polygon
pnpm deploy:amoy:full     # Deploy to Amoy (auth + codegen + build + deploy)
pnpm deploy:polygon:full  # Deploy to Polygon
pnpm test                 # Run Matchstick tests
pnpm copy-abi             # Copy ABI from contracts package
```

## ⚙️ Configuration

### Environment Variables

Create `packages/contracts/.env`:

```bash
AMOY_RPC_URL=https://polygon-amoy.g.alchemy.com/v2/YOUR-API-KEY
PRIVATE_KEY=0x...
ETHERSCAN_API_KEY=your_key
POLYGONSCAN_API_KEY=your_key
```

⚠️ **Never commit `.env` file!**

### Hardhat Config

- Solidity 0.8.24, optimizer 200 runs, viaIR enabled
- Networks: hardhat, localhost, amoy, polygon
- TypeChain: ethers-v6 types auto-generated

## 🔧 Deployment

**Testnet (Amoy)** — a throwaway dev key in `.env` is fine here:

```bash
cd packages/contracts

# Deploy to Amoy (latest)
AMOY_RPC_URL=<url> PRIVATE_KEY=<dev-key> POLYGONSCAN_API_KEY=<key> \
  npx hardhat run scripts/deploy.ts --network amoy

# Verify contracts
npx hardhat verify --network amoy <address> [constructorArgs...]
```

📖 **テストネット詳細手順**: [packages/contracts/DEPLOYMENT_GUIDE.md](packages/contracts/DEPLOYMENT_GUIDE.md)。
**Polygon Mainnet** は [packages/contracts/DEPLOYMENT.md](packages/contracts/DEPLOYMENT.md)（Ledger ハードウェアウォレット署名 — owner 鍵を `.env` に置かない。Issue #153）を使用してください。

- 環境構築からデプロイ、検証まで完全ガイド
- トラブルシューティング
- テストミントの実行方法

## 📚 Documentation

### Main Documentation

- **[README.md](README.md)**: This file - project overview and quick start

### Package Documentation

- **[packages/contracts/](packages/contracts/)**: Smart contracts
  - [DEPLOYMENT.md](packages/contracts/DEPLOYMENT.md): **Polygon Mainnet** runbook (Ledger flow)
  - [DEPLOYMENT_GUIDE.md](packages/contracts/DEPLOYMENT_GUIDE.md): Contract deployment guide (testnet)
  - [contracts/README.md](packages/contracts/contracts/README.md): Contract architecture
- **[packages/frontend/README.md](packages/frontend/README.md)**: Frontend setup and development
- **[packages/subgraph/README.md](packages/subgraph/README.md)**: The Graph subgraph documentation
  - [DEPLOYMENT_GUIDE.md](packages/subgraph/DEPLOYMENT_GUIDE.md): Subgraph deployment

## 🔒 Security

- OpenZeppelin v5.x battle-tested contracts
- Pausable emergency stop functionality
- EIP-712 replay protection
- Comprehensive input validation
- Gas limit protections
- Safe external call library

## 🚦 Recent Updates

Complete architectural improvements:

### Brand Update

- ✅ Symbol changed from "GRNFT" to "NOROSI"
- ✅ Domain: norosi.xyz

### Architecture Improvements

- ✅ **Modular Design**: Separated GeoMath and GeoMetadata contracts
- ✅ **Simplified TokenID**: Decimal encoding instead of bit-packing
- ✅ **4-Level H3**: Added h3r6 and h3r8 (changed from 3-level to 4-level)
- ✅ **Enhanced Metadata**: Richer attributes and formatting via GeoMetadata
- ✅ **Safe External Calls**: Added SafeExternalCall library
- ✅ **ERC721Enumerable**: Full token enumeration support
- ✅ **ERC4906**: Metadata update event support

### Field Name Changes

- ✅ weather → colorIndex
- ✅ NoritoMinted → FumiMinted event

### SVG Enhancements

- ✅ Updated parameters and padding handling
- ✅ Distance display in km with decimals
- ✅ Removed elevation-based background color logic

## 📈 Performance

- **Contract Size**: 23.4 KB (about 5% under the 24,576-byte limit)
- **Test Success**: All tests passing
- **Gas Efficiency**: Modular design + SSTORE2 + decimal encoding
- **Type Safety**: Full TypeScript coverage

## 🛠️ Troubleshooting

### H3 Parameters

Mints carry **4 H3 resolutions** (r6/r8/r10/r12), passed to `signedMint` as a single
`H3Params` struct — not as positional arguments:

```typescript
// H3Params (r6 ~3.2km, r8 ~0.5km, r10 ~0.07km, r12 ~0.01km)
const h3 = {
  h3r6: '861f9d7ffffffff',
  h3r8: '881f9d7ffffffff',
  h3r10: '8a1f9d7ffffffff',
  h3r12: '8c1f9d7ffffffff',
};
```

### Viem Type Errors

Access Solidity struct returns by property name, never by array index:

```typescript
// ✅ Correct
const decoded = await publicClient.readContract({
  ...contract,
  functionName: 'decodeTokenId',
  args: [tokenId],
});
console.log(decoded.latitude);

// ❌ Wrong
console.log(decoded[0]); // Type error!
```

## 🤝 Contributing

1. Fork the repository
2. Create feature branch
3. Make changes
4. Run tests: `pnpm test`
5. Format: `pnpm format`
6. Submit pull request

## 📄 License

MIT — see [LICENSE](LICENSE). Third-party files under `packages/frontend/public/vendor/` keep their own licenses (see [packages/frontend/THIRD_PARTY_NOTICES](packages/frontend/THIRD_PARTY_NOTICES)).

LICENSE（MIT）はソースコードに適用します。packages/frontend/public/ などの画像（イラスト、写真、ロゴ）は MIT の対象外で、著作権は各権利者に帰属します。packages/frontend/src/lib/og/fonts.embedded.json は Noto Sans JP（SIL Open Font License 1.1）を含みます。

## 🔗 Resources

- [Amoy PolygonScan](https://amoy.polygonscan.com/)
- [PolygonScan](https://polygonscan.com/)
- [Hardhat Docs](https://hardhat.org/docs)
- [Viem Docs](https://viem.sh/)
- [OpenZeppelin](https://docs.openzeppelin.com/contracts)
- [H3 Geo](https://h3geo.org/)

---

**Built with**: Hardhat + Viem + OpenZeppelin v5.x + H3 Indexing

**Status**: ✅ Polygon Mainnet V2 (since 2026-11-20; V1 since 2026-06-08) | ✅ Amoy Testnet V5.0
