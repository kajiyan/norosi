# GeoRelationalNFT Subgraph

The Graph Protocol indexer for GeoRelationalNFT (NOROSI) contract.

## Overview

This subgraph indexes on-chain data from the GeoRelationalNFT contract (ERC-721 + ERC-5521) and makes it queryable via GraphQL API.

### Key Features

- **NFT Token Data**: Indexes geographic information (latitude, longitude, elevation), color index, generation, and tree info for each NFT
- **4-Level H3 Geospatial Index**: Multi-resolution hex indexing (r6, r8, r10, r12) for efficient geographic search
- **Reference Relationship Tracking**: Manages bidirectional token references (Referring/Referred) via ERC-5521
- **Distance Metrics**: Tracks `totalDistance` (cumulative sum of all descendant distances) and `maxChildDistance` (maximum distance to any direct child)
- **Text Content**: Stores text messages set for each NFT (included in mint events)
- **Event History**: Records minting, transfer, and metadata update events
- **Statistics**: Global stats including total tokens, users, trees, etc.

## Project Structure

```text
packages/subgraph/
├── abis/
│   └── GeoRelationalNFT.json       # Contract ABI
├── config/
│   ├── amoy.json                   # Amoy testnet network config
│   └── polygon.json                # Polygon mainnet network config
├── scripts/
│   └── prepare.js                  # Mustache template renderer
├── src/
│   └── mapping.ts                  # Event handlers
├── tests/                          # Matchstick tests
├── schema.graphql                  # GraphQL schema definition
├── subgraph.template.yaml          # Mustache template (generates subgraph.yaml)
├── package.json                    # Dependencies and scripts
├── tsconfig.json                   # TypeScript config
└── .gitignore
```

## Setup

### 1. Install Dependencies

From the monorepo root:

```bash
pnpm install --filter @geo-relational-nft/subgraph
```

Or from this directory:

```bash
pnpm install
```

### 2. Configuration

#### Network Config Files

Network settings are managed via JSON config files + Mustache templating. Edit the appropriate config:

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

> **Note**: `subgraph.yaml` is auto-generated from `subgraph.template.yaml` + config JSON. Do not edit `subgraph.yaml` directly.

**Current Deployments:**

> **V5.0 (2026-11-12)** — the Mainnet V2 code on Amoy (Issue #426). The 65 tokens of V4.1 were re-minted 1:1 into it; V4.1 (`0xE603…5B83`) is paused.

- **Amoy (Polygon PoS testnet)**:
  - **Contract**: `0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0` (V5.0 — weather icons drawn as paths, swappable renderer; events and the two functions this subgraph calls are unchanged from V4.1)
  - **Subgraph**: slug **`norosi-dev`**, **`v5.0`** = re-pointed to V5.0 + the #416 schema cleanup (dev cut over 2026-11-12). Studio **archives the previous version** once a new one is deployed (the delay is not documented: `v4.1` answers "Not found", `v4.2` was still answering right after the v5.0 deploy) — so deploy only together with the `SUBGRAPH_URL` switch.
  - **Query Endpoint**: `https://api.studio.thegraph.com/query/1754823/norosi-dev/v5.0`
  - **Start Block**: `52641152`
  - Previous V4.1 contract: `0xE6039D476D85098A61Fc7aB60aB78439852C5B83` (startBlock `39616622`, key-compromise redeploy of V4.0, 2026-06-05; paused 2026-11-12)
  - DEPRECATED V4.0 contract: `0x2D9a01dA93BE573B573067927391be597090BBA0` (startBlock `39393199`, owner key `0x113E971Bf59b8c7F3C276EBf97dd7646D97F22eC` compromised — do not use)
  - Previous V3.9 contract: `0xB8b9F718Ba34B8352b04B754f72291745bf22098` (startBlock `39051876`, Issue #57: EIP-712 mint signature deadline / domain version `"3"`)
  - Previous V3.8.2 contract: `0x906E1b423bB1A81594FAab6A500bDc07e19C1221` (startBlock `38986443`, Issue #58)
  - Previous V3.8.1 contract: `0x9df637a81dD50e183EEF69a123B2998098DA3970` (startBlock `38978553`, Issue #56)
  - Previous V3.8.0 contract: `0xCF3C96a9a7080c5d8bBA706250681A9d27573847` (startBlock `33148577`)
- **Polygon Mainnet**: studio slug **`norosi`** — **v2.0.0** (V2 contract `0x9041a95B7257597eF046E9e9a9fE81CB00F07452`, startBlock `97602982`; deployment `QmbBa1Hao2ikNnz58QjAfc2znXVfjDenSywiM5d6zMTFAp`), **published to The Graph decentralized network** (Arbitrum One, 2026-11-20, Subgraph ID `GkF3coLZH8K8ecJMgEgygN35iWqMCa3HT8r15UoqY4FB`, unchanged since v1.1.0). Prod queries go through the gateway (`https://gateway.thegraph.com/api/<API_KEY>/subgraphs/id/<SUBGRAPH_ID>`, domain-restricted key, `Origin: https://norosi.xyz`). Studio does not index Polygon (since 2026-11-05): a Studio deploy only stores a version for publishing, its Studio query URL never answers, and only independent Indexers serve the published versions — the gateway answers from the newest version an Indexer has synced to near the head (ROLLBACK.md §3.4). The V1 version v1.1.0 (contract `0xCD33d337b5f25f417689E2aB249125DaB8AD90C8`, startBlock `88135415`) is deployment `QmYJFiv46mRDXbwP3Qrkqv3Fg4S96LqMMK8FJDiyer6GkG`. New versions: Studio deploy + on-chain "Publish new version" (owner Ledger signs on Arbitrum One); the gateway URL is version-independent so no frontend redeploy. Version convention: `norosi` follows production releases (v1.x for the V1 contract, v2.x for V2), `norosi-dev` follows the internal test cycle (v4.x, v5.x) — independent lines. For the production rollback procedure (gateway republish vs. a deployment-pinned `SUBGRAPH_URL`), see the consolidated [rollback playbook](../infra/ROLLBACK.md).

### 3. Code Generation

Generate TypeScript types from schema and ABI:

```bash
# Default (Amoy)
pnpm codegen

# Specific network
pnpm codegen:amoy     # Amoy testnet
pnpm codegen:polygon  # Polygon mainnet
```

### 4. Build

Compile the subgraph to WebAssembly:

```bash
# Default (Amoy)
pnpm build

# Specific network
pnpm build:amoy       # Amoy testnet
pnpm build:polygon    # Polygon mainnet
```

### 5. Deploy

#### Deploy to The Graph Studio

**1. Set up environment variables**

Create `.env` file from template:

```bash
cp .env.example .env
# Edit .env and add your deploy key:
# GRAPH_STUDIO_DEPLOY_KEY=your-deploy-key-here
```

**2. One-command deploy (recommended)**

```bash
# Amoy testnet (recommended for testing)
pnpm deploy:amoy:full

# Polygon mainnet (requires real contract deployment first)
pnpm deploy:polygon:full
```

**3. Individual commands**

```bash
# Authenticate (single key for all networks)
pnpm auth

# Build
pnpm build             # Default (Amoy)
pnpm build:polygon     # Polygon mainnet

# Deploy
pnpm deploy:amoy       # Amoy testnet
pnpm deploy:polygon    # Polygon mainnet
```

> **Important**: Before deploying to Polygon mainnet:
>
> 1. Ensure the contract is deployed to Polygon mainnet
> 1. Update `config/polygon.json` with the actual contract address and startBlock
> 1. Mainnet deployments incur real costs - test thoroughly on Amoy first

### 6. Health check (sync gate)

`scripts/health-check.mjs` verifies a live subgraph is healthy and reasonably in
sync before it is relied on. It queries `_meta` (the only health signal the
decentralized **gateway** exposes — `indexingStatusForCurrentVersion` is index-node
only and unavailable on the gateway) and, when an RPC URL is provided, compares the
indexed block to chain head. Exit `0` = healthy, `1` = unhealthy or misconfigured.
The production deploy workflow (`deploy-prod.yml`) runs this as a gate before the SST
deploy, so a broken/lagging subgraph blocks the release.

```bash
# Amoy (Studio URL — no Origin/key required)
SUBGRAPH_QUERY_URL='https://api.studio.thegraph.com/query/1754823/norosi-dev/v5.0' \
  pnpm subgraph:health:amoy

# Polygon (gateway URL — Origin auto-sent; add an RPC for the lag check)
SUBGRAPH_QUERY_URL='<gateway query url>' \
SUBGRAPH_RPC_URL='https://polygon-mainnet.g.alchemy.com/v2/<key>' \
  pnpm subgraph:health:polygon

# Poll until synced (e.g. right after a deploy), bounded by the timeout
SUBGRAPH_QUERY_URL='…' pnpm subgraph:health:polygon -- --wait
```

Environment variables:

| Var                                | Default                                                       | Notes                                                                                                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SUBGRAPH_QUERY_URL`               | —                                                             | Query endpoint. Falls back to `SUBGRAPH_URL` → `POLYGON_SUBGRAPH_URL` → `NEXT_PUBLIC_POLYGON_SUBGRAPH_URL` (each trimmed; whitespace-only is skipped). Required.                                                                     |
| `SUBGRAPH_RPC_URL`                 | —                                                             | Optional. When set, the chain-head **lag** check is authoritative; if the RPC read fails the gate **fails** (it does not silently fall back to the timestamp check). When unset, freshness is judged by `_meta.block.timestamp` age. |
| `SUBGRAPH_ORIGIN`                  | `https://norosi.xyz` for the `gateway.thegraph.com` host only | The gateway API key is domain-restricted, so the `Origin` header is mandatory there; for Studio/other hosts no Origin is sent unless set explicitly.                                                                                 |
| `SUBGRAPH_MAX_BLOCK_LAG`           | `120`                                                         | Max `head − indexed` (≈ tens of blocks / ~4 min on Polygon). Used only with an RPC URL.                                                                                                                                              |
| `SUBGRAPH_MAX_FUTURE_BLOCKS`       | `10`                                                          | `indexed > head + this` ⇒ unhealthy (catches an RPC/subgraph network mismatch).                                                                                                                                                      |
| `SUBGRAPH_MAX_BLOCK_AGE_SEC`       | `900`                                                         | Max age of the latest indexed block, used only when no RPC URL is set.                                                                                                                                                               |
| `SUBGRAPH_FAIL_ON_INDEXING_ERRORS` | `true`                                                        | `hasIndexingErrors=true` ⇒ unhealthy. Set `false` to downgrade to a warning.                                                                                                                                                         |
| `SUBGRAPH_HEALTH_TIMEOUT_MS`       | `300000`                                                      | `--wait` polling budget (15 s interval).                                                                                                                                                                                             |

Thresholds are validated as positive integers; an invalid value fails fast.
**Security:** the gateway URL embeds the API key in its path — the script logs only
the host (never the full URL), and HTTP/RPC/network errors are summarized to
host + status. Unit tests (`pnpm subgraph:test:scripts`, `node:test`) cover the pure
helpers and the I/O redaction/Origin behavior.

> **Post-deploy sync confirmation:** after `deploy:*:full`, run the check in `--wait`
> mode against the just-published version's query URL to confirm it has caught up
> before cutting traffic over.

## GraphQL Schema

### Main Entities

#### Token

NFT token with complete information

| Field            | Type        | Description                                      |
| ---------------- | ----------- | ------------------------------------------------ |
| id               | Bytes!      | Token ID (hex representation)                    |
| tokenId          | BigInt!     | Token ID                                         |
| owner            | User!       | Current owner                                    |
| latitude         | BigDecimal! | Latitude                                         |
| longitude        | BigDecimal! | Longitude                                        |
| elevation        | BigDecimal! | Elevation                                        |
| quadrant         | Int!        | Quadrant (0-3)                                   |
| isBelowSeaLevel  | Boolean!    | Whether below sea level                          |
| h3r6             | String!     | H3 resolution 6 index (~3.2km, city-level)       |
| h3r8             | String!     | H3 resolution 8 index (~0.5km, district-level)   |
| h3r10            | String!     | H3 resolution 10 index (~0.07km, street-level)   |
| h3r12            | String!     | H3 resolution 12 index (~0.01km, building-level) |
| colorIndex       | Int!        | Color/weather index (0-13)                       |
| tree             | BigInt!     | Tree number                                      |
| generation       | BigInt!     | Generation                                       |
| treeIndex        | BigInt      | Tree index (0-999, max 1000 per tree)            |
| totalDistance    | BigInt!     | Sum of all descendant distances                  |
| maxChildDistance | BigInt!     | Maximum distance to any direct child             |
| text             | String      | Message text                                     |
| referringTo      | [Token!]    | Tokens this token references                     |
| referredBy       | [Token!]    | Tokens that reference this token                 |

#### User

User (address) information

| Field   | Type     | Description   |
| ------- | -------- | ------------- |
| id      | Bytes!   | User address  |
| address | Bytes!   | User address  |
| balance | BigInt!  | Token balance |
| tokens  | [Token!] | Owned tokens  |

#### MintEvent

NFT mint event

| Field      | Type    | Description                    |
| ---------- | ------- | ------------------------------ |
| id         | Bytes!  | Event ID (tx hash + log index) |
| tokenId    | BigInt! | Minted token ID                |
| token      | Token!  | Minted token                   |
| to         | User!   | Recipient                      |
| tree       | BigInt! | Tree number                    |
| generation | BigInt! | Generation                     |
| h3r6       | String! | H3 resolution 6                |
| h3r8       | String! | H3 resolution 8                |
| h3r10      | String! | H3 resolution 10               |
| h3r12      | String! | H3 resolution 12               |

#### Transfer, ReferenceUpdate, MetadataUpdate, GlobalStats

See [schema.graphql](schema.graphql) for details.

## Sample Queries

### Get Token Information

```graphql
query GetToken($tokenId: String!) {
  token(id: $tokenId) {
    tokenId
    owner {
      address
    }
    latitude
    longitude
    elevation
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
    text
    referringTo {
      tokenId
    }
    referredBy {
      tokenId
    }
    createdAt
  }
}
```

### User's Tokens

```graphql
query GetUserTokens($userAddress: String!) {
  user(id: $userAddress) {
    address
    balance
    tokens {
      tokenId
      latitude
      longitude
      text
      generation
      treeIndex
    }
  }
}
```

### Recent Mints

```graphql
query RecentMints {
  mintEvents(first: 10, orderBy: timestamp, orderDirection: desc) {
    tokenId
    to {
      address
    }
    tree
    generation
    timestamp
  }
}
```

### Tokens by Generation

```graphql
query TokensByGeneration($generation: BigInt!) {
  tokens(where: { generation: $generation }) {
    tokenId
    owner {
      address
    }
    tree
    treeIndex
    text
  }
}
```

### Global Statistics

```graphql
query GlobalStatistics {
  globalStats(id: "0x676c6f62616c") {
    totalTokens
    totalUsers
    totalTrees
    maxGeneration
    totalTransfers
    totalMints
    lastUpdated
  }
}
```

## H3 Geospatial Search Queries

### Search by H3 Area (City Level)

```graphql
query TokensByH3City($h3Indexes: [String!]!) {
  tokens(where: { h3r6_in: $h3Indexes }) {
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
    text
    createdAt
  }
}
```

### Search by H3 Area (Building Level)

```graphql
query TokensByH3Building($h3r12Indexes: [String!]!) {
  tokens(where: { h3r12_in: $h3r12Indexes }) {
    tokenId
    owner {
      address
    }
    latitude
    longitude
    elevation
    h3r12
    colorIndex
    text
  }
}
```

### Hierarchical H3 Search

```graphql
query HierarchicalH3Search($h3r6: [String!]!, $h3r10: [String!]!) {
  # Wide area search (resolution 6)
  broadArea: tokens(where: { h3r6_in: $h3r6 }, first: 100) {
    tokenId
    h3r6
    latitude
    longitude
  }

  # Detailed search (resolution 10)
  detailedArea: tokens(where: { h3r10_in: $h3r10 }, first: 50) {
    tokenId
    h3r10
    latitude
    longitude
    text
  }
}
```

### Combined H3 and Attribute Search

```graphql
query CombinedH3Search($h3Areas: [String!]!, $minGeneration: BigInt!) {
  tokens(
    where: { h3r8_in: $h3Areas, generation_gte: $minGeneration }
    orderBy: createdAt
    orderDirection: desc
  ) {
    tokenId
    owner {
      address
    }
    generation
    tree
    treeIndex
    h3r8
    latitude
    longitude
    text
    createdAt
  }
}
```

### Recent Mints in H3 Area

```graphql
query RecentMintsInH3Area($h3Areas: [String!]!) {
  mintEvents(where: { h3r6_in: $h3Areas }, first: 20, orderBy: timestamp, orderDirection: desc) {
    tokenId
    to {
      address
    }
    h3r6
    h3r8
    h3r10
    timestamp
    blockNumber
    token {
      latitude
      longitude
      text
    }
  }
}
```

## Event Handlers

### handleFumiMinted

- Creates new Token entity
- Decodes tokenId using new decimal encoding method
- Retrieves additional data (elevation, colorIndex, tree, generation, treeIndex) from contract
- Stores H3 index values (h3r6, h3r8, h3r10, h3r12)
- Initializes `maxChildDistance` to 0
- Updates user info and global stats
- Records H3 info in MintEvent as well

### handleTransfer

- Updates token owner
- Updates user balances
- Creates Transfer event entity

### handleUpdateNode

- Updates ERC-5521 reference relationships
- Creates ReferenceUpdate event entity

### handleReferenceCreated

- Records reference with distance and `isInitialReference` flag
- Updates `maxChildDistance` on direct parent (max of current vs new distance)
- Recursively updates `totalDistance` for parent and all ancestors

### handleMetadataUpdate

- Creates MetadataUpdate event entity
- Records token update timestamp

## Architecture Changes

This subgraph implements the latest GeoRelationalNFT contract with the following key changes:

### 1. Event Name Change

- **Old**: `NoritoMinted`
- **New**: `FumiMinted`

### 2. H3 Levels (3 -> 4 levels)

- **Old**: h3r7, h3r9, h3r12
- **New**: h3r6, h3r8, h3r10, h3r12

### 3. Field Name Change

- **Old**: `weather`
- **New**: `colorIndex`

### 4. New Fields

- **Added**: `treeIndex` (0-999, max 1000 tokens per tree)
- **Added**: `maxChildDistance` (maximum distance to any direct child, in meters)

### 5. TokenID Encoding Change

- **Old**: Bit-packing (all data in tokenId)
- **New**: Decimal encoding (coordinates only) + contract mapping for attributes

The new decimal encoding:

```text
tokenId = quadrant * 10^20 + |latitude| * 10^10 + |longitude|
Quadrant: 0:(+,+), 1:(-,+), 2:(+,-), 3:(-,-)
```

Additional attributes (elevation, colorIndex, tree, generation, treeIndex) are retrieved via contract call.

### 6. Multi-Network Template System

- **Old**: Separate `subgraph.amoy.yaml` / `subgraph.polygon.yaml` files
- **New**: Single `subgraph.template.yaml` + `config/*.json` rendered by Mustache

### 7. Version History

> Note: the subgraph **schema/mapping** version is tracked here. V3.9, V4.0 and V4.1 are
> contract redeploys with **no schema change** — the subgraph was simply re-pointed
> to the new `GeoRelationalNFT` address + startBlock (see "Current Deployments" above).

#### v5.0 (Amoy, 2026-11-12) / v2.0.0 (Polygon, 2026-11-20) — V2 contract re-point (#426) + #416 cleanup

- **Re-pointed**: Amoy `GeoRelationalNFT` V5.0 (`0xFb6F2C0E530cc4D47a84f27eF2bCaF50e27c62C0`, startBlock `52641152`) — the Mainnet V2 code. Polygon v2.0.0: `GeoRelationalNFT` V2 (`0x9041a95B7257597eF046E9e9a9fE81CB00F07452`, startBlock `97602982`), deployment `QmbBa1Hao2ikNnz58QjAfc2znXVfjDenSywiM5d6zMTFAp`, published on Arbitrum One 2026-11-20. No mapping change was needed for V2: the seven handled events and the two called functions (`decodeTokenId`, `tokenTreeIndex`) are identical.
- **Removed** (schema change, #416; full reindex, no grafting): the V3.1 distance records nothing reads any more —
  - the `DistanceRecord` entity (query fields `distanceRecord` / `distanceRecords`);
  - `Tree.distanceRecords` and `Tree.totalDistanceToMaxGen`.

  A query that uses any of them is rejected by the new version — in the selection, in a filter (`distanceRecords_: {…}`, `totalDistanceToMaxGen_gt`, …) or in `orderBy: totalDistanceToMaxGen`.

  What to use instead:
  - `DistanceRecord.distance` → `TokenReference.distance` of the token's reference to its parent (`token.referringTo`, one entry per relayed token).
  - `DistanceRecord.cumulativeDistance` (a token's distance from its root, along its own branch) → no longer stored. Add up `distance` while following `referringTo { distance toToken { … } }` to the root: nest the selection once per generation (`Token.generation` is the depth), or make one request per generation.
  - `Tree.totalDistanceToMaxGen` → no longer stored, and nothing replaces it one-to-one. It was the branch distance above for the most recently relayed token of the tree's deepest generation: find those tokens with `tokens(where: { tree: $tree, generation: $maxGeneration })` and compute it as above.

  The distances the app uses are unchanged: `Token.totalDistance`, `Token.maxChildDistance` and `TokenReference.distance`.

- **Changed**: `handleReferenceCreated` no longer writes `DistanceRecord` or `Tree`. `Tree.maxGeneration` is unaffected — the mint handler already wrote the same value first. Every other handler, entity and field is unchanged.

#### v4.2 (Amoy) / v1.1.0 (Polygon) — #207 data-integrity release (2026-06-11)

- **Fixed** (mapping-only, no schema type changes; full reindex, no grafting):
  - TokenReference entity IDs unified to UTF8 `"{fromTokenId}-{toTokenId}"`; `handleUpdateNode` no longer creates TokenReference entities (single creation site = `handleReferenceCreated`), eliminating the post-mint `setNodeReferring`/`setNode` duplicate-entity + `totalReferences` double-count vector.
  - `User.createdAt` now stamped from the block timestamp (was hardcoded `0`).
  - DistanceRecord IDs now per-branch `"{tree}-{generation}-{fromTokenId}"` (same-generation siblings no longer collide); `cumulativeDistance` follows the token's actual ancestry.
- **Verification exercise note**: to smoke-test the post-mint `setNodeReferring` path on Amoy, the external target must have a _lightweight_ `ownerOf` — the contract probes it with a 5000-gas cap (`EXTERNAL_OWNER_OF_GAS`, Issue #59 DoS guard), and another GeoRelationalNFT deployment exceeds that from cold (~6.8k gas) and reverts `ExternalTokenNotFound` by design. Use `contracts/test/MinimalExternal721Mock.sol` (deployed on Amoy at `0x8fb22cbd23830d3dfa24fda5bf6597b0919494c5`). Expected post-tx state: TokenReference count and `totalReferences` unchanged, ReferenceUpdate +1.

#### V4.1 (subgraph republished as `norosi-dev/v4.1` - 2026-06-09)

- **Re-pointed**: key-compromise redeploy of the Amoy `GeoRelationalNFT` (`0xE6039D476D85098A61Fc7aB60aB78439852C5B83`, startBlock `39616622`). The V4.0 owner key was compromised; all contracts were redeployed under a fresh owner (`0xCdD95C4542BA0954aC412Fbe243C2a6d128d4E80`) and signer (`0xE7313E4a0fF895e19Ea5cC67AD61a2F0Cb4d3b9C`). Schema/mapping unchanged — republished against this V4.1 contract on the clean account as slug `norosi-dev` (`https://api.studio.thegraph.com/query/1754823/norosi-dev/v4.1`), 2026-06-09.

#### V4.0 (2026-06 - DEPRECATED)

- **Re-pointed**: post-#153 Amoy `GeoRelationalNFT` redeploy (`0x2D9a01dA93BE573B573067927391be597090BBA0`, startBlock `39393199`, Issue #153 Phase 1: owner/authorizedSigner separation, Ownable2Step). Schema/mapping unchanged — the new `authorizedSigner()` / `Ownable2Step` events are **not** indexed (deferred to Issue #153 Phase 4). **DEPRECATED**: owner key `0x113E971Bf59b8c7F3C276EBf97dd7646D97F22eC` compromised — superseded by V4.1, do not use.

#### V3.8.0 (2026-03)

- **Added**: `maxChildDistance` field to Token entity (Issue #1)
- **Added**: Multi-network Mustache templating (`subgraph.template.yaml` + `config/*.json`)
- **Simplified**: Single deploy key (`GRAPH_STUDIO_DEPLOY_KEY`) for all networks

#### V3.2.3 (2025-10-31)

- **Fixed**: `DecodedTokenData` array index mismatch - `colorIndex` now correctly retrieved at index 3
- **Improved**: More robust error handling for contract calls

#### V3.2.2 (2025-10-31)

- **Fixed**: `isInitialReference` field missing in `ReferenceCreated` event handler
- **Added**: Proper boolean parsing for initial reference flag

#### V3.2.1 (2025-10-31)

- **Added**: Support for new contract events (`DistanceRecorded`, `RefCountUpdated`, `ReferenceCreated`)
- **Enhanced**: Recursive distance updates for ancestor tokens
- **Improved**: Query performance with indexed `totalDistance` and `isInitialReference` fields

## Development Workflow

### Development and Deploy

**Testnet (Amoy) - Recommended for development:**

```bash
# 1. Verify config/amoy.json has correct address and startBlock
# 2. One-command deploy
pnpm deploy:amoy:full
```

**Mainnet (Polygon) - Production deployment:**

```bash
# 1. Deploy contract to Polygon mainnet first
# 2. Update config/polygon.json with actual address and startBlock
# 3. Test thoroughly on Amoy before mainnet deployment
# 4. Deploy to mainnet
pnpm deploy:polygon:full
```

> **Mainnet Deployment Checklist:**
>
> - [ ] Contract deployed and verified on Polygon mainnet
> - [ ] Contract address updated in `config/polygon.json`
> - [ ] Start block updated in `config/polygon.json`
> - [ ] Thoroughly tested on Amoy testnet
> - [ ] Understand that mainnet incurs real costs

### Update ABI

When the contract is updated:

```bash
# From packages/subgraph/
pnpm copy-abi
```

Or manually:

```bash
cp ../contracts/artifacts/contracts/GeoRelationalNFT.sol/GeoRelationalNFT.json abis/
```

## Testing

Run Matchstick unit tests:

```bash
pnpm test
```

## Troubleshooting

### Indexing Not Progressing

- Verify contract address and start block in `config/<network>.json`
- Check error logs in The Graph Studio

### Slow Queries

- Reduce query complexity
- Use appropriate indexed fields

### Incorrect Data

- Verify mapping logic
- Validate event parameter decoding

## Resources

- [The Graph Documentation](https://thegraph.com/docs)
- [Graph Protocol GitHub](https://github.com/graphprotocol/graph-node)
- [GraphQL Schema Reference](https://thegraph.com/docs/en/developing/creating-a-subgraph/#the-graphql-schema)
- [AssemblyScript Mappings Guide](https://thegraph.com/docs/en/developing/creating-a-subgraph/#writing-assemblyscript-mappings)
- [H3 Geospatial Indexing](https://h3geo.org/)
