# GeoRelationalNFT (NOROSI)

A cutting-edge NFT system combining geographic location, H3 spatial indexing, and advanced on-chain features with a modular pnpm monorepo architecture.

## 🌟 Features

### Core Functionality

- **4-Level H3 Geospatial Indexing**: Multi-resolution hex indexing (r6: ~3.2km, r8: ~0.5km, r10: ~0.07km, r12: ~0.01km) for multi-scale geographic discovery
- **ERC-5521 Referable NFT**: Bidirectional token reference relationships with automatic distance tracking
  - Self-contract references during mint for tree integrity; external NFTs via post-mint updates
  - Permission model: TokenA owner controls references (TokenB permission not required)
- **ERC-721 Enumerable**: Full token enumeration support for efficient querying
- **EIP-712 Signed Minting**: Gasless minting with structured data signing and replay protection
- **Hybrid Text Storage**: Threshold-based optimization (≤54 bytes inline, ≥55 bytes SSTORE2)
- **On-chain SVG Generation**: Dynamic 9-12KB SVG with sine wave animations
- **Modular Architecture**: Separated logic for distance calculation (GeoMath) and metadata formatting (GeoMetadata)
- **Simplified TokenID Encoding**: Decimal-based encoding for easy coordinate extraction

### Technical Highlights

- **Smart Contracts**: ERC-721 with geographical metadata + advanced features
- **Type-Safe Frontend**: End-to-end typed contract access via Viem + wagmi, with shared types from `@norosi/types`
- **Modern Tooling**: Hardhat, Viem, TypeScript, PNPM monorepo, Vitest
- **Gas Optimized**: Modular design, SSTORE2, decimal encoding, viaIR compilation
- **Security**: OpenZeppelin v5.x, EIP-712, pausable functionality, safe external calls
- **Test Coverage**: Comprehensive Hardhat + Vitest test suites

**Brand**: NOROSI | **Domain**: norosi.xyz

## 🌐 Deployed Contracts

### Amoy Testnet (Polygon zkEVM - Latest Version V3.7.0)

All contracts deployed on Amoy (Chain ID: 80002):

- **DateTime**: [`0xcc46A4e032D4ad80e20776cF3Ac6ce6F364a2223`](https://amoy.polygonscan.com/address/0xcc46A4e032D4ad80e20776cF3Ac6ce6F364a2223)
- **GeoMath**: [`0x9280d4356a73C5C34ba859c82790D65D68679Cfb`](https://amoy.polygonscan.com/address/0x9280d4356a73C5C34ba859c82790D65D68679Cfb)
- **GeoMetadata**: [`0xe5C71d552C567C11859057A58Ee173453D16cF91`](https://amoy.polygonscan.com/address/0xe5C71d552C567C11859057A58Ee173453D16cF91)
- **NOROSIFont**: [`0x9db9dC5CDf0138B94Fa8a96DD70fb067b4cB9413`](https://amoy.polygonscan.com/address/0x9db9dC5CDf0138B94Fa8a96DD70fb067b4cB9413)
- **Fumi**: [`0xE6f46AF8C6bB8e359F77185ccC8ad94EbD2989ED`](https://amoy.polygonscan.com/address/0xE6f46AF8C6bB8e359F77185ccC8ad94EbD2989ED)
- **GeoRelationalNFT**: [`0xE6039D476D85098A61Fc7aB60aB78439852C5B83`](https://amoy.polygonscan.com/address/0xE6039D476D85098A61Fc7aB60aB78439852C5B83)

**Network**: Amoy (Polygon zkEVM Testnet) | **Deployed**: 2026-06-05 | **Contract Version**: V4.1 (Issue #153 Phase 1: owner/authorizedSigner separation, Ownable2Step)

> ⚠️ **V4.1 (2026-06-05) — key-compromise redeploy.** The V4.0 owner key `0x113E…F22eC` was compromised; all contracts were redeployed under a fresh owner (`0xCdD9…`) and signer (`0xE731…`). V4.0 (`0x2D9a…BBA0`) is **DEPRECATED** — do not use or send funds.

**Subgraph**: [v4.2](https://api.studio.thegraph.com/query/1754823/norosi-dev/v4.2) — clean-account slug `norosi-dev`, indexes the V4.1 contract (dev cut over 2026-06-09). The old `…/112389/geo-relational-nft-amoy/v4.0` endpoint (compromised account) is deprecated.

### Sepolia Testnet (Legacy Version)

⚠️ **Note**: Sepolia deployment uses an older architecture (3-level H3, no GeoMath/GeoMetadata). For latest features, use Amoy deployment.

- **DateTime**: [`0x896D253F8d5cc6E6A6f968F2E96cC1961Fe81119`](https://sepolia.etherscan.io/address/0x896D253F8d5cc6E6A6f968F2E96cC1961Fe81119#code) ✅
- **Fumi**: [`0xc97efD70f1B0563FC4f09f64001639d6d1CE10fd`](https://sepolia.etherscan.io/address/0xc97efD70f1B0563FC4f09f64001639d6d1CE10fd#code) ✅
- **GeoRelationalNFT**: [`0x7b05Ae982330Ab9C3dBbaE47ec1AE8e7a32458b5`](https://sepolia.etherscan.io/address/0x7b05Ae982330Ab9C3dBbaE47ec1AE8e7a32458b5#code) ✅

See [packages/contracts/DEPLOYMENT_GUIDE.md](packages/contracts/DEPLOYMENT_GUIDE.md) for detailed **testnet** deployment information. For **Polygon Mainnet**, use [packages/contracts/DEPLOYMENT.md](packages/contracts/DEPLOYMENT.md) (Ledger flow — owner key never in `.env`).

## 📦 Monorepo Structure

This project is organized as a pnpm workspace monorepo:

```
packages/
├── contracts/      # Smart contracts (Hardhat + Solidity)
├── types/          # Shared TypeScript types for all packages
├── subgraph/       # The Graph indexer for on-chain data
├── frontend/       # Next.js web application (React + wagmi)
└── infra/          # SST v4 (DynamoDB, Lambda, CloudFront deployment)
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
# Build every package that defines a build script (e.g. types, frontend)
pnpm build

# Compile the smart contracts (contracts has no build script — use compile)
pnpm contracts:compile

# Build a specific package
pnpm --filter @norosi/types build
```

### Development Workflow

```bash
# Compile smart contracts
pnpm contracts:compile

# Run all tests (contracts + frontend + infra + subgraph; types has no test script)
pnpm test

# Start frontend development server
pnpm frontend:dev

# Generate TypeScript types from contracts
pnpm types:generate
```

## 💡 Usage Example

Inside `packages/frontend`, read on-chain data with Viem (the project uses Viem, never
ethers.js; the `@/…` import aliases below resolve only within the frontend package):

```typescript
import { createPublicClient, http } from 'viem';
import { polygonAmoy } from 'viem/chains';
import { NOROSI_ADDRESS, NOROSI_ABI } from '@/contracts';
import { contractToDegrees } from '@norosi/types';

const publicClient = createPublicClient({ chain: polygonAmoy, transport: http() });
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
// non-negative and sets neither sign bit. Convert to degrees with contractToDegrees().
const latitude = contractToDegrees(decoded.latitude);
const longitude = contractToDegrees(decoded.longitude);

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
  ├─ IERC5521 (referable NFT)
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
5. **ERC-5521**: Bidirectional reference tracking with automatic distance calculation
6. **On-chain SVG**: Dynamic generation via Fumi.sol with enhanced parameters

### Contract Specifications

- **GeoRelationalNFT**: ~23 KB (under 24KB limit ✅)
- **GeoMath**: ~2 KB (distance calculations with Taylor series approximation)
- **GeoMetadata**: ~8 KB (coordinate formatting, attributes, rarity calculation)
- **Fumi (SVG)**: ~12 KB with 2703-byte sine LUT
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
- ✅ ERC-5521 references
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
pnpm types:build        # Build types package
pnpm types:generate     # Generate types from contracts & subgraph
pnpm frontend:dev       # Start frontend dev server
pnpm frontend:build     # Build frontend for production
pnpm frontend:test      # Run frontend tests
```

### Contracts (`packages/contracts/`)

```bash
pnpm compile          # Compile Solidity contracts
pnpm test             # Run Hardhat tests
pnpm test:coverage    # Run tests with coverage
pnpm deploy:sepolia   # Deploy to Sepolia (legacy)
pnpm deploy:amoy      # Deploy to Amoy (latest)
pnpm node             # Start local Hardhat node
pnpm clean            # Clean artifacts
```

### Types (`packages/types/`)

```bash
pnpm build              # Build types package
pnpm generate           # Generate types from contracts & subgraph
pnpm generate:contract  # Generate contract types
pnpm generate:subgraph  # Generate subgraph types
pnpm typecheck          # Type check
pnpm dev                # Watch mode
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
SEPOLIA_RPC_URL=https://eth-sepolia.g.alchemy.com/v2/YOUR-API-KEY
AMOY_RPC_URL=https://polygon-amoy.g.alchemy.com/v2/YOUR-API-KEY
PRIVATE_KEY=0x...
ETHERSCAN_API_KEY=your_key
POLYGONSCAN_API_KEY=your_key
```

⚠️ **Never commit `.env` file!**

### Hardhat Config

- Solidity 0.8.24, optimizer 200 runs, viaIR enabled
- Networks: hardhat, localhost, sepolia, amoy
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

📖 **テストネット詳細手順** (testnet/legacy): [packages/contracts/DEPLOYMENT_GUIDE.md](packages/contracts/DEPLOYMENT_GUIDE.md)。
**Polygon Mainnet** は [packages/contracts/DEPLOYMENT.md](packages/contracts/DEPLOYMENT.md)（Ledger ハードウェアウォレット署名 — owner 鍵を `.env` に置かない。Issue #153）を使用してください。

- 環境構築からデプロイ、検証まで完全ガイド
- トラブルシューティング
- テストミントの実行方法

## 📚 Documentation

### Main Documentation

- **[CLAUDE.md](CLAUDE.md)**: Comprehensive technical documentation and AI assistant guidance
- **[README.md](README.md)**: This file - project overview and quick start

### Package Documentation

- **[packages/contracts/](packages/contracts/)**: Smart contracts
  - [DEPLOYMENT.md](packages/contracts/DEPLOYMENT.md): **Polygon Mainnet** runbook (Ledger flow)
  - [DEPLOYMENT_GUIDE.md](packages/contracts/DEPLOYMENT_GUIDE.md): Contract deployment guide (testnet/legacy)
  - [contracts/README.md](packages/contracts/contracts/README.md): Contract architecture
- **[packages/types/README.md](packages/types/README.md)**: Shared types documentation
- **[packages/frontend/README.md](packages/frontend/README.md)**: Frontend setup and development
  - [ARCHITECTURE.md](packages/frontend/ARCHITECTURE.md): Frontend architecture
- **[packages/subgraph/README.md](packages/subgraph/README.md)**: The Graph subgraph documentation
  - [DEPLOYMENT_GUIDE.md](packages/subgraph/DEPLOYMENT_GUIDE.md): Subgraph deployment
  - [INTEGRATION_STATUS.md](packages/subgraph/INTEGRATION_STATUS.md): Integration status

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

- **Contract Size**: 23 KB (4.2% under limit)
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

MIT

## 🔗 Resources

- [Amoy PolygonScan](https://amoy.polygonscan.com/)
- [Sepolia Etherscan](https://sepolia.etherscan.io/)
- [Hardhat Docs](https://hardhat.org/docs)
- [Viem Docs](https://viem.sh/)
- [OpenZeppelin](https://docs.openzeppelin.com/contracts)
- [H3 Geo](https://h3geo.org/)

---

**Built with**: Hardhat + Viem + OpenZeppelin v5.x + H3 Indexing

**Status**: ✅ Amoy Testnet (Latest) | ✅ 187 Tests Passing | ✅ Production Ready
