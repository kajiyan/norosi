# Subgraph Deployment Guide

This guide provides step-by-step instructions for deploying the GeoRelationalNFT subgraph to The Graph's decentralized network.

## Table of Contents

- [Prerequisites](#prerequisites)
- [Quick Start (Recommended)](#quick-start-recommended)
- [Step-by-Step Deployment](#step-by-step-deployment)
- [Network-Specific Instructions](#network-specific-instructions)
- [Verification and Testing](#verification-and-testing)
- [Troubleshooting](#troubleshooting)
- [Advanced Topics](#advanced-topics)

---

## Prerequisites

### 1. Required Accounts

- **The Graph Studio Account**: Sign up at [thegraph.com/studio](https://thegraph.com/studio/)
- **Wallet**: MetaMask or similar (for authentication)

### 2. Required Information

Before deploying, gather the following information:

| Item             | Where to Find                                 | Example                   |
| ---------------- | --------------------------------------------- | ------------------------- |
| Contract Address | Deployment logs or block explorer             | `0xCF3C96a9...`           |
| Start Block      | Block explorer (contract creation block)      | `33148577`                |
| Network          | Deployment network                            | `polygon-amoy` or `matic` |
| Deploy Key       | The Graph Studio → Your Subgraph → Deploy tab | `abc123...`               |

### 3. Installed Tools

```bash
# Verify installations
node --version  # Should be v18+ (managed by Volta)
pnpm --version  # Should be v10+
```

---

## Quick Start (Recommended)

```bash
# 1. Navigate to subgraph directory
cd packages/subgraph

# 2. Copy environment template
cp .env.example .env

# 3. Edit .env and add your deploy key
# GRAPH_STUDIO_DEPLOY_KEY=your-deploy-key-here

# 4. Verify configuration in config/amoy.json
# - address: "0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0"
# - startBlock: 52641152

# 5. One-command deploy (authenticate + build + deploy)
pnpm deploy:amoy:full
```

That's it! Your subgraph is now deploying. Skip to [Verification and Testing](#verification-and-testing).

---

## Step-by-Step Deployment

For those who want to understand each step or need to debug issues.

### Step 1: Create Subgraph in The Graph Studio

1. Go to [thegraph.com/studio](https://thegraph.com/studio/)
2. Click **"Create a Subgraph"**
3. Enter subgraph details:
   - **Name**: `norosi-dev` (or your preferred name)
   - **Subtitle**: "GeoRelationalNFT on Polygon Amoy"
   - **Description**: "The Graph indexer for GeoRelationalNFT contract"
4. Click **"Create Subgraph"**
5. Copy the **Deploy Key** from the deploy tab

### Step 2: Configure Environment Variables

```bash
cd packages/subgraph

# Create .env file
cp .env.example .env
```

Edit `.env` and add your deploy key:

```bash
GRAPH_STUDIO_DEPLOY_KEY=your-deploy-key-from-graph-studio
```

> **Note**: A single deploy key works for all networks (Amoy and Polygon). Never commit `.env` to git (already in `.gitignore`).

### Step 3: Verify Network Configuration

Network settings are managed via JSON config files. Verify the appropriate config:

**For Amoy testnet** (`config/amoy.json`):

```json
{
  "network": "polygon-amoy",
  "address": "0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0",
  "startBlock": 52641152
}
```

**For Polygon mainnet** (`config/polygon.json`):

```json
{
  "network": "matic",
  "address": "0x0000000000000000000000000000000000000000",
  "startBlock": 1000000
}
```

> **Note**: These configs are used by the Mustache template system to generate `subgraph.yaml` automatically during build/deploy.

#### Finding the Correct Start Block

**Why it matters**: Starting from the deployment block saves indexing time and resources.

**How to find it**:

1. **Amoy (Polygon)**:
   - Go to [OKLink Amoy Explorer](https://www.oklink.com/amoy)
   - Search for contract address: `0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0`
   - Note the **"Created at Block"** number

### Step 4: Install Dependencies

```bash
# From packages/subgraph
pnpm install
```

### Step 5: Generate TypeScript Types

```bash
pnpm codegen:amoy
```

**Expected output**:

```
✔ Generate types for contract ABIs
✔ Generate types for GraphQL schema
```

### Step 6: Build the Subgraph

```bash
pnpm build:amoy
```

**Expected output**:

```
✔ Compile subgraph
✔ Write compiled subgraph to build/
Build completed: build/subgraph.yaml
```

### Step 7: Authenticate with The Graph

```bash
pnpm auth
```

**Expected output**:

```
Deploy key set for https://api.studio.thegraph.com/deploy/
```

### Step 8: Deploy the Subgraph

```bash
pnpm deploy:amoy
```

**Expected output**:

```
✔ Upload subgraph to IPFS
Build completed: QmXXXXXXX...
Deployed to https://thegraph.com/studio/subgraph/norosi-dev
```

### Step 9: Publish to The Graph Network (Optional)

After testing in Studio:

1. Go to your subgraph in [The Graph Studio](https://thegraph.com/studio)
2. Click **"Publish"**
3. Follow the prompts to publish to the decentralized network

---

## Network-Specific Instructions

### Deploying to Amoy (Polygon PoS testnet)

**Recommended for**: Latest contract version with all features

```bash
cd packages/subgraph

# Configure
vim config/amoy.json  # Verify address and startBlock
vim .env              # Add GRAPH_STUDIO_DEPLOY_KEY

# Deploy
pnpm deploy:amoy:full
```

**Current Configuration**:

- Network: `polygon-amoy`
- Contract: `0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0` (V5.0 — the Mainnet V2 code; V4.1 `0xE603…5B83` paused)
- Start Block: `52641152`
- Studio slug: `norosi-dev` (Amoy) / `norosi` (Polygon Mainnet)
- Features: All latest (4-level H3, colorIndex, treeIndex, decimal encoding, maxChildDistance)

### Deploying to Polygon Mainnet

**Recommended for**: Production deployment after thorough testing

> **IMPORTANT**: Mainnet deployment incurs real costs. Test thoroughly on Amoy first.

```bash
cd packages/subgraph

# 1. Ensure contract is deployed to Polygon mainnet
# 2. Update config/polygon.json with actual address and startBlock
vim config/polygon.json

# 3. Configure deploy key
vim .env  # Add GRAPH_STUDIO_DEPLOY_KEY

# 4. Deploy to mainnet
pnpm deploy:polygon:full
```

**Configuration (Update Required)**:

- Network: `matic` (Polygon mainnet)
- Contract: `0x0000...` -- UPDATE REQUIRED - Replace with actual mainnet address
- Start Block: `1000000` -- UPDATE REQUIRED - Replace with actual deployment block
- Studio slug: `norosi`
- Features: All latest (4-level H3, colorIndex, treeIndex, decimal encoding, maxChildDistance)

**Pre-deployment Checklist**:

- [ ] Contract deployed and verified on Polygon mainnet
- [ ] Contract address updated in `config/polygon.json`
- [ ] Start block updated to actual deployment block
- [ ] Subgraph tested thoroughly on Amoy testnet
- [ ] Gas costs and indexing costs understood
- [ ] Backup plan in place

**Finding Mainnet Contract Info**:

1. Go to [PolygonScan](https://polygonscan.com/)
2. Search for your contract address
3. Note the **"Contract Creation"** block number
4. Update `config/polygon.json` accordingly

---

## Verification and Testing

### 1. Check Indexing Status

Go to The Graph Studio -> Your Subgraph -> **"Indexing Status"**

You should see:

- **Synced**: Current block == Latest block
- **Indexing**: Blocks per second > 0
- **Failed**: Check error logs

### 2. Run Test Queries

In The Graph Studio **Playground**, try these queries:

#### Test 1: Global Statistics

```graphql
{
  globalStats(id: "0x676c6f62616c") {
    totalTokens
    totalUsers
    totalTrees
    maxGeneration
    lastUpdated
  }
}
```

**Expected**: Non-zero values if tokens have been minted

#### Test 2: Recent Tokens

```graphql
{
  tokens(first: 5, orderBy: createdAt, orderDirection: desc) {
    tokenId
    owner {
      address
    }
    latitude
    longitude
    h3r6
    h3r8
    h3r10
    h3r12
    maxChildDistance
    createdAt
  }
}
```

**Expected**: List of tokens with H3 values (if any minted)

#### Test 3: Mint Events

```graphql
{
  mintEvents(first: 5, orderBy: timestamp, orderDirection: desc) {
    tokenId
    to {
      address
    }
    tree
    generation
    h3r6
    h3r8
    timestamp
  }
}
```

**Expected**: List of mint events with 4-level H3 data

### 3. Verify Data Accuracy

Pick a known token and verify:

```graphql
query VerifyToken($tokenId: String!) {
  token(id: $tokenId) {
    tokenId
    latitude
    longitude
    elevation
    quadrant
    colorIndex
    tree
    generation
    treeIndex
    h3r6
    h3r8
    h3r10
    h3r12
    totalDistance
    maxChildDistance
  }
}
```

**Variables**:

```json
{
  "tokenId": "0x..."
}
```

Compare with:

- Contract state (via Etherscan/block explorer)
- Expected coordinates from mint transaction

---

## Troubleshooting

### Issue: "Deploy key not found"

**Cause**: Environment variable not loaded or incorrect key

**Solution**:

```bash
# Verify .env file exists
cat .env | grep DEPLOY_KEY

# Re-authenticate
pnpm auth
```

### Issue: "Indexing failed" or "Error in mapping"

**Cause**: Contract ABI mismatch, wrong event signature, or mapping logic error

**Solution**:

1. **Check ABI is up-to-date**:

```bash
# Re-copy ABI from contracts
pnpm copy-abi
pnpm codegen:amoy
pnpm build:amoy
```

2. **Check event signature**:

```bash
# Verify FumiMinted has 8 parameters (not 7)
grep "event FumiMinted" subgraph.template.yaml
# Should be: (indexed uint256,indexed address,indexed address,string,string,string,string,string)
```

3. **Check logs in The Graph Studio**:
   - Go to Logs tab
   - Look for error messages
   - Common issues:
     - "Handler not found" -> Event name mismatch
     - "Revert" -> Contract call failed
     - "Type mismatch" -> Schema/mapping mismatch

### Issue: "No data indexed" or "Synced but no entities"

**Cause**: Start block is too late, or no events emitted yet

**Solution**:

1. **Verify start block**:

```bash
# Should be BEFORE or AT the contract deployment block
# Check config/amoy.json startBlock value
```

2. **Check if events exist**:
   - Go to block explorer
   - Search contract address
   - Check "Events" tab
   - Verify FumiMinted events are emitted

3. **Reindex from earlier block**:

```json
// Edit config/amoy.json
{
  "network": "polygon-amoy",
  "address": "0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0",
  "startBlock": 52000000
}
```

Then redeploy.

### Issue: "Build failed" or "Compilation error"

**Cause**: TypeScript/AssemblyScript syntax error in mapping.ts

**Solution**:

1. **Check mapping.ts syntax**:

```bash
# Look at build output for specific line numbers
pnpm build:amoy 2>&1 | grep "ERROR"
```

2. **Common fixes**:

```typescript
// Wrong: JavaScript number exceeds precision
let MULTIPLIER = BigInt.fromI32(100000000000000000000);

// Correct: Use string for large numbers
let MULTIPLIER = BigInt.fromString('100000000000000000000');
```

### Issue: "Network mismatch"

**Cause**: Manifest network doesn't match The Graph Studio subgraph network

**Solution**:

1. Check config file:

```json
// config/amoy.json
{
  "network": "polygon-amoy" // Must match Studio config
}
```

2. Verify in Studio:
   - Settings -> Network should show "Polygon Amoy"
   - If wrong, create a new subgraph with correct network

### Issue: "Subgraph deployment timed out"

**Cause**: Large contract, slow network, or The Graph infrastructure issue

**Solution**:

1. **Wait and retry**: Sometimes just a temporary issue

```bash
pnpm deploy:amoy
```

2. **Optimize start block**: Start from actual deployment, not earlier

3. **Check The Graph status**: [status.thegraph.com](https://status.thegraph.com)

---

## Advanced Topics

### Multi-Network Template System

This subgraph uses **Mustache templating** for multi-network support:

```
subgraph.template.yaml  +  config/<network>.json  →  subgraph.yaml
```

- `subgraph.template.yaml`: Shared manifest with `{{network}}`, `{{address}}`, `{{startBlock}}` placeholders
- `config/amoy.json` / `config/polygon.json`: Network-specific values
- `scripts/prepare.js`: Renders the template using Mustache

The `prepare:<network>` step runs automatically before `codegen`, `build`, and `deploy` commands.

### Updating the Subgraph

When you need to update the subgraph (schema changes, mapping fixes, etc.):

```bash
# 1. Make your changes to schema.graphql or mapping.ts

# 2. Rebuild
pnpm codegen:amoy
pnpm build:amoy

# 3. Increment version and redeploy
pnpm deploy:amoy
```

**Note**: The Graph Studio automatically versions deployments.

### Monitoring Indexing Performance

**Metrics to watch**:

- **Indexing Speed**: Should be > 100 blocks/second
- **Sync Status**: Should reach latest block within minutes
- **Error Rate**: Should be 0%

**Access metrics**:

- The Graph Studio -> Your Subgraph -> Metrics tab

### Querying from Your App

After deployment, use the query endpoint:

```typescript
import { createClient } from '@urql/core';

const client = createClient({
  // Amoy subgraph endpoint republished against the V4.1 contract (v4.0 indexes the deprecated contract).
  url: 'https://api.studio.thegraph.com/query/1754823/norosi-dev/<version>',
});

const query = `
  {
    tokens(first: 10) {
      tokenId
      latitude
      longitude
      maxChildDistance
    }
  }
`;

const result = await client.query(query).toPromise();
console.log(result.data);
```

### Local Development and Testing

For testing before deploying:

**Terminal 1 — start a local Graph Node (requires Docker; runs in the foreground):**

```bash
git clone https://github.com/graphprotocol/graph-node
cd graph-node/docker
./setup.sh
# IMPORTANT: `pnpm codegen` (below) generates a manifest with
# `network: polygon-amoy` (config/amoy.json). The stock docker-compose.yml only
# registers `mainnet`, so edit its `ethereum:` env to match the manifest, e.g.
#   ethereum: 'polygon-amoy:<AMOY_RPC_URL>'
# Otherwise the deployed subgraph is accepted but never starts indexing.
docker-compose up
```

**Terminal 2 — from `packages/subgraph`, build and deploy to the local node:**

```bash
# subgraph.yaml and generated/ are gitignored, so generate them first
# (prepare:amoy writes the manifest; codegen writes the types).
pnpm codegen

# Register and deploy (no create-local/deploy-local script exists in this repo).
pnpm exec graph create --node http://localhost:8020/ norosi
pnpm exec graph deploy --node http://localhost:8020/ --ipfs http://localhost:5001 --version-label v0.0.1 norosi
```

**Note**: Local node requires significant system resources. There is no `local`
network config; the manifest targets `polygon-amoy` (use `prepare:polygon` for
`matic`), so the Graph Node's `ethereum:` chain must match.

---

## Deployment Checklist

Use this checklist before each deployment:

- [ ] Contract is deployed and verified
- [ ] Contract address is correct in `config/<network>.json`
- [ ] Start block is set to deployment block in `config/<network>.json`
- [ ] Deploy key is added to `.env`
- [ ] `.env` is NOT committed to git
- [ ] ABI is up-to-date (`pnpm copy-abi`)
- [ ] Code generation succeeds (`pnpm codegen`)
- [ ] Build succeeds (`pnpm build`)
- [ ] Event signatures match contract
- [ ] Schema matches contract data structure
- [ ] Test queries prepared

---

## Available Scripts

| Script                     | Description                               |
| -------------------------- | ----------------------------------------- |
| `pnpm prepare:amoy`        | Generate `subgraph.yaml` for Amoy         |
| `pnpm prepare:polygon`     | Generate `subgraph.yaml` for Polygon      |
| `pnpm codegen`             | Generate types (defaults to Amoy)         |
| `pnpm build`               | Build subgraph (defaults to Amoy)         |
| `pnpm auth`                | Authenticate with The Graph Studio        |
| `pnpm deploy:amoy`         | Deploy to Amoy Studio                     |
| `pnpm deploy:polygon`      | Deploy to Polygon Studio                  |
| `pnpm deploy:amoy:full`    | Auth + codegen + build + deploy (Amoy)    |
| `pnpm deploy:polygon:full` | Auth + codegen + build + deploy (Polygon) |
| `pnpm test`                | Run Matchstick tests                      |
| `pnpm clean`               | Remove build artifacts                    |
| `pnpm copy-abi`            | Copy latest ABI from contracts            |

---

## Getting Help

### Resources

- **The Graph Documentation**: [thegraph.com/docs](https://thegraph.com/docs)
- **The Graph Discord**: [discord.gg/thegraph](https://discord.gg/thegraph)
- **GitHub Issues**: Check [graph-node issues](https://github.com/graphprotocol/graph-node/issues)

### Debugging Tips

1. **Enable verbose logging**:

```bash
GRAPH_LOG=debug pnpm deploy:amoy
```

2. **Test queries incrementally**:
   - Start with simple queries (globalStats)
   - Then try entity queries (single token)
   - Finally complex queries (relations, filtering)

3. **Use GraphQL Playground**:
   - The Graph Studio has built-in playground
   - Test queries before integrating into app
   - Use "Docs" tab to explore schema
