# Polygon Mainnet Deployment Runbook

## Prerequisites

| Item                                   | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Production Owner / Deployer Wallet** | NOROSI Production deployer EOA (separate from dev wallet). On polygon this EOA is the contract `owner` at construction (Ownable(msg.sender)). **Recommended: a Ledger hardware wallet** — set `LEDGER_ACCOUNT` (its public address) so the owner key never enters `.env` (see "Ledger deploy" below). After deployment, keep the key in cold storage or call `transferOwnership` to a Safe multisig — see CLAUDE.md → "Backend signer is NOT the owner".                                                                                                     |
| **`INITIAL_AUTHORIZED_SIGNER`**        | Issue #151: backend warm signer wallet's address. Required for `pnpm deploy:polygon`; must be **distinct** from the deployer EOA so owner and signer are physically separated (`check:polygon` enforces this).                                                                                                                                                                                                                                                                                                                                               |
| **`ROYALTY_RECEIVER` / `ROYALTY_BPS`** | Issue #187: ERC-2981 default royalty payout address (a treasury/Safe, **distinct from `owner()` and the signer**) + basis points (default 250 = 2.5%). `ROYALTY_RECEIVER` is required for `pnpm deploy:polygon` (`check:polygon` enforces it).                                                                                                                                                                                                                                                                                                               |
| **`ENFORCEMENT_DECISION`**             | Issue #188: creator-fee enforcement go/no-go (`enforce` \| `no-enforce`). Required for `pnpm deploy:polygon` — `check:polygon` **and** `deploy:polygon` both validate it (env-only, before gas); `enforce` is blocked until the ERC721-C build lands. Recommended: `no-enforce`. See [`CREATOR_FEE_ENFORCEMENT.md`](CREATOR_FEE_ENFORCEMENT.md).                                                                                                                                                                                                             |
| **POL Tokens**                         | Fund per the live gas price — see **§1.1 Deployment gas baseline** below. The 6-contract deploy is ~**19.1M gas** (V2 estimate); cost = gas × _effective_ gas price (EIP-1559 base+priority). Guideline **≥ 8 POL** (covers ~415 gwei); the V1 Mainnet launch (13.31M gas) needed ~4.18 POL at ~314 gwei, and V2 would need ~6.0 POL at that price. The old "1 POL" floor only covers ~52 gwei. `pnpm check:polygon` **and** `pnpm deploy:polygon` now hard-fail when balance is below the live projected cost (or below 8 POL if the fee can't be fetched). |
| **Alchemy RPC**                        | `POLYGON_RPC_URL` set to Alchemy endpoint (not a keyless public RPC). Required: every `--network polygon` command refuses to run when it is unset; `check:polygon` and `deploy:polygon` warn when the URL has no API key (Issue #438)                                                                                                                                                                                                                                                                                                                        |
| **Etherscan API Key**                  | `ETHERSCAN_API_KEY` set (V2 — works for all chains)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **`.env` configured**                  | Copy `.env.example` to `.env` and fill in mainnet values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 1. Contract Deployment

```bash
cd packages/contracts

# Step 0: Export INITIAL_AUTHORIZED_SIGNER BEFORE any other step (Issue #151).
#   This is the backend warm signer wallet's address — the same wallet whose
#   private key will be in GitHub `production` env's SIGNER_PRIVATE_KEY secret.
#   `check:polygon` validates the env is set, valid, non-zero, and not equal
#   to the deployer EOA. Skipping this means Step 1 fails immediately.
export INITIAL_AUTHORIZED_SIGNER=0x<distinct-warm-signer-address>

# Step 0b: Export the ERC-2981 royalty config (Issue #187). ROYALTY_RECEIVER is
#   the royalty payout address (a treasury/Safe), distinct from owner() and the
#   signer — it is NEVER defaulted to owner(). ROYALTY_BPS defaults to 250 (2.5%).
#   `check:polygon` validates both (receiver set + valid; bps an integer 0..10000).
export ROYALTY_RECEIVER=0x<royalty-treasury-or-safe-address>
export ROYALTY_BPS=250

# Step 0c: Export the creator-fee enforcement decision (Issue #188). The
#   enforce/no-enforce go/no-go MUST be made explicitly at launch — the only
#   low-cost window (the contract cannot be changed after deploy). Recommended:
#   no-enforce (vanilla V1). `check:polygon` AND `deploy:polygon` both validate
#   this env-only and block `enforce` until the ERC721-C build lands. See
#   CREATOR_FEE_ENFORCEMENT.md.
export ENFORCEMENT_DECISION=no-enforce

# Step 1: Pre-flight check (validates balance, RPC, API keys,
# INITIAL_AUTHORIZED_SIGNER, ROYALTY_RECEIVER/BPS, AND ENFORCEMENT_DECISION).
# Runs every env-only guard before any RPC call so a misconfigured env fails
# fast without spending gas. deploy:polygon (Step 2) re-runs these same guards.
pnpm check:polygon

# Step 2: Deploy 6 contracts (DateTime, GeoMath, NOROSIIcons, Fumi, GeoMetadata, GeoRelationalNFT).
# deploy.ts reads INITIAL_AUTHORIZED_SIGNER (Step 0) and ROYALTY_RECEIVER/ROYALTY_BPS
# (Step 0b) and passes them as GeoRelationalNFT constructor args (5 total: GeoMath,
# renderer = GeoMetadata, authorized signer, royalty receiver, royalty bps).
pnpm deploy:polygon

# Step 3: Verify all contracts on Polygonscan (5 args for GeoRelationalNFT, read
# from deployment-polygon-latest.json: `initialRenderer` + `initialAuthorizedSigner` +
# `royaltyReceiver` + `royaltyBps`). Only works for a manifest written by this (V2)
# deploy.ts — the V1 manifests have no `NOROSIIcons` entry.
pnpm verify:polygon
```

Deployment info is saved to `deployments/deployment-polygon-latest.json` (including `creatorFeeEnforcementDecision`, the value exported in Step 0c — Issue #188).

### 1.1 Deployment gas baseline (Issue #227)

The 6-contract deploy is **~19.1M gas**. These are the **real creation receipts of the V2 Polygon deploy** (2026-11-20, 5.98 POL at ~313 gwei; `scripts/deploy-gas.ts` → `DEPLOY_GAS_ONCHAIN`). V2 (Issue #426) replaced `NOROSIFont` with the larger `NOROSIIcons` and moved the tokenURI assembly into `GeoMetadata`. `GeoRelationalNFT` includes ~2.76M gas for the renderer dry run in its constructor (it renders one blank token so a mis-wired renderer / Fumi / icons set fails the deploy instead of every `tokenURI`). `pnpm --filter @geo-nft/contracts gas:baseline` measures the same suite locally (no funds/secrets/RPC): the five smaller contracts match their receipts to the gas, `GeoRelationalNFT` measures 27,125 gas lower than its receipt (V1: 26,064). (V1's real receipts totalled 13,314,897 gas.) The script soft-flags `DRIFT` if the contracts later change by more than ±500 gas versus the pinned local baseline.

| Contract         |     Deploy gas |
| ---------------- | -------------: |
| DateTime         |        208,105 |
| GeoMath          |        378,550 |
| NOROSIIcons      |      3,918,574 |
| Fumi             |      4,670,342 |
| GeoMetadata      |      1,808,363 |
| GeoRelationalNFT |      8,114,512 |
| **Total**        | **19,098,446** |

**Deploy cost = total gas × _effective_ gas price** (EIP-1559 base + priority):

| Effective gas price | Cost (POL) | Context                                 |
| ------------------- | ---------: | --------------------------------------- |
| 25 gwei             |      ~0.48 | Polygon minimum priority-fee floor      |
| 75 gwei             |      ~1.43 | V1 cost ~1 POL at this price            |
| 78 gwei             |      ~1.49 | Observed Amoy V4.1 launch (2026-06-05)  |
| 150 gwei            |      ~2.86 | Moderate congestion                     |
| 313 gwei            |      ~5.98 | Observed V2 Mainnet deploy (2026-11-20) |
| 314 gwei            |      ~6.00 | Observed Mainnet launch (2026-06-08)    |
| 500 gwei            |      ~9.55 | High congestion — fund headroom         |

**Funding guideline: ≥ 8 POL** under normal conditions (covers ~415 gwei, including the 314 gwei seen at the V1 launch). If the live `fast.maxFee` exceeds ~415 gwei, fund **1.5–2× the live projection** or wait for calmer gas — 8 POL does not cover the 500-gwei row. Both `pnpm check:polygon` and `pnpm deploy:polygon` enforce this: they **hard-fail** when the balance is below the live projected cost (or below 8 POL when the fee can't be fetched) and **warn** below 1.5× the projection or below the 8 POL guideline. On a testnet (`pnpm check:amoy` / `pnpm deploy:amoy`) the projection is the only rule: the balance must cover total gas × the live fee (about 0.57 POL at Amoy's usual 30 gwei); there is no guideline and no margin warning. If the fee cannot be fetched there, both commands stop — nothing could be checked — and are simply re-run.

> **Check the live price first.** The Polygon Gas Station (`https://gasstation.polygon.technology/v2`) returns `safeLow`/`standard`/`fast`, each with a `maxPriorityFee` **and** a `maxFee`, plus `estimatedBaseFee` (min priority fee 25 gwei — see the [Polygon docs](https://docs.polygon.technology/tools/gas/polygon-gas-station)). Multiply ~19.1M gas by **`fast.maxFee`** (it already includes the base fee) — **not** `maxPriorityFee`, which omits the base fee and understates the cost ~5×.

> **The deploy is not atomic.** It sends 6 separate transactions; if the wallet runs out of POL mid-sequence the already-deployed contracts are **orphaned** (wasted gas, otherwise harmless) and `pnpm deploy:polygon` must be re-run to deploy a fresh full set. Over-fund to avoid this — the balance guard above is the first line of defense (same partial-deploy class hardened in #142/#151). The sixth contract, `GeoRelationalNFT`, runs the other five in its constructor, so before sending it the script waits until `GeoMetadata` is 5 blocks deep (about 10 seconds; on a real network only): an RPC node one block behind, or a one-block reorg, would otherwise fail that last deploy with `NotAContract` / `InvalidRenderer`.

**After deployment, immediately move the production owner private key OUT of `.env`** into cold storage (hardware wallet), or transfer ownership to a Safe multisig via the **two-step** `Ownable2Step` handoff (Issue #153): the EOA owner sends `transferOwnership(safe)`, then the Safe sends `acceptOwnership()` — ownership only moves after the Safe accepts, so a mistyped address never takes control (the current owner can re-issue `transferOwnership` to the correct address, or cancel with `transferOwnership(address(0))`). Discard the EOA key only after confirming the handoff completed (`owner()` returns the Safe). `renounceOwnership()` is permanently disabled on-chain. Replace the `.env` `PRIVATE_KEY` value with a dev wallet key for local Amoy work. The backend warm signer (`SIGNER_PRIVATE_KEY` in GitHub `production`) is a SEPARATE wallet — see CLAUDE.md → "Backend signer is NOT the owner".

### Secure key generation (production wallets) — Issue #153

Two distinct production wallets, generated separately, never co-mingled:

- **Owner / deployer = Ledger / hardware wallet.** The owner key never leaves the
  device — you only export its **public** address as `LEDGER_ACCOUNT` (see "Ledger
  deploy" below). The Ledger seed is the owner's sole backup: store it on steel,
  geographically separated (cold-key loss is **irrecoverable** — see below).
- **`authorizedSigner` = a NEWLY GENERATED, distinct production warm EOA.** It must
  differ from the owner/deployer EOA (`check:polygon` enforces non-zero +
  not-equal-deployer) and from the dev / Amoy warm key. Generate it **offline —
  pick ONE** method:
  - `cast wallet new` on an offline / air-gapped machine, **or**
  - an **air-gapped MetaMask** account, then export its private key.
- **The warm private key goes ONLY into the GitHub `production` environment secret
  `SIGNER_PRIVATE_KEY`.** Never commit it to the repo, never put it in a local
  `.env`, never echo it into a CI log. (Since Issue #151 this secret is the _warm
  signer_ key, NOT the owner key.)
- **Pair the address at generation:** record the warm wallet's **address** the
  moment it is created and export that same string as `INITIAL_AUTHORIZED_SIGNER`
  for `pnpm deploy:polygon`. The on-chain `authorizedSigner()` then equals the
  wallet behind `SIGNER_PRIVATE_KEY`, so `/api/signature` returns 200 (a **403**
  means they drifted — see `packages/infra/DEPLOYMENT.md` → "Signer rotation").
  The committed `deployments/deployment-polygon-latest.json` `authorizedSigner` is
  also consumed by the prod deploy preflight (Issue #177) as a fallback reference
  when the on-chain RPC read is unavailable — keep it accurate.

> Do **not** add a script that reads `SIGNER_PRIVATE_KEY` from a local `.env` to
> "verify" the pairing — that materializes the warm key on disk. Verify it at
> generation (above) or post-deploy via the live `/api/signature` 200 smoke.

### Ledger (hardware-wallet) deploy — recommended for Mainnet (Issue #153)

Sign the deploy on a Ledger so the owner key never touches disk. Set `LEDGER_ACCOUNT` (the Ledger account's **public** address) instead of `PRIVATE_KEY`; the real networks then sign on the device.

```bash
cd packages/contracts

# 0. One-time: install builds node-hid (allow-listed in pnpm-workspace.yaml) — a
#    plain `pnpm install` is enough, no special flag.
# 1. On the Ledger: unlock, open the Ethereum app, and enable
#    "Blind signing" / "Contract data" (contract-creation txs require it).
# 2. LEDGER_ACCOUNT must be a standard Ledger Live Ethereum account that falls in
#    the plugin's default derivation range (m/44'/60'/0'/0'/0 … m/44'/60'/20'/0'/0).
#    Custom derivation paths are out of scope (would need ledgerOptions.derivationFunction).
export INITIAL_AUTHORIZED_SIGNER=0x<distinct-warm-signer-address>
export LEDGER_ACCOUNT=0x<your-ledger-public-address>   # instead of PRIVATE_KEY

pnpm check:polygon     # env/RPC validation — NO device prompt
pnpm deploy:polygon    # confirm 6 txs on the device (one per contract; ~10 s pause before the 6th)
pnpm verify:polygon
```

Always **rehearse on Amoy first** (`export LEDGER_ACCOUNT=...` then `pnpm check:amoy` → `pnpm deploy:amoy`) — this is the only way to confirm the device actually holds that address on a default derivation path before spending Mainnet POL.

### Cold-key loss — irrecoverable risk (Issue #153)

If the Ledger seed (the owner cold key) is lost or destroyed **before** ownership is handed to a Safe, `owner()` still points at the (now-unusable) Ledger EOA — the contract is **not** "ownerless", but **no owner-only operation can ever be executed again**: `setAuthorizedSigner` rotation is frozen (the backend warm key can never be rotated, even after a compromise), and `mint` / `pause` / `unpause` are locked. `renounceOwnership()` is disabled, so it cannot be reset either. Existing `authorizedSigner` signed-mint **keeps working** as long as that warm key is alive (it does not depend on the owner). Mitigations:

- Back up the seed phrase on steel, geographically separated.
- Hand ownership to a Safe multisig early via the two-step `Ownable2Step` flow so no single seed is a single point of failure.
- Keep a tested recovery procedure.

### Ownership handoff to a Safe — `pnpm transfer-ownership` (Issue #153)

Drive the two-step handoff with the guarded `transfer-ownership` task instead of a raw `cast send`. It is **dry-run by default**, always prints the current `owner()` / `pendingOwner()`, validates the target, requires `--execute` for the destructive step (polygon-only, with a live `chainId === 137` assert), and asserts `pendingOwner()` afterward. On polygon it refuses a non-contract (EOA) `--new-owner` (the owner must be a Safe).

```bash
cd packages/contracts

# 1. Dry-run — review owner()/pendingOwner(); no state change.
pnpm transfer-ownership:polygon --new-owner 0x<safe>

# 2. Execute — signs transferOwnership on the Ledger; asserts pendingOwner == <safe>.
pnpm transfer-ownership:polygon --new-owner 0x<safe> --execute

# 3. The Safe accepts — the Safe calls acceptOwnership() via its Transaction
#    Builder. This tool does NOT do it.

# 4. Verify — confirms owner() == <safe> and pendingOwner() == 0x0.
pnpm transfer-ownership:polygon --new-owner 0x<safe> --verify
```

Notes: dry-run and `--verify` work on any network (use `pnpm exec hardhat transfer-ownership --network amoy …` to rehearse); `--execute` is polygon-only (hardhat/localhost for tests). Cancel a pending transfer with `transferOwnership(address(0))` directly (out of tool scope). `renounceOwnership()` is permanently disabled.

## 2. Post-Deployment Configuration

### 2.1 GitHub Secrets

Update **GitHub production Environment** secrets:

| Secret             | Value                                           |
| ------------------ | ----------------------------------------------- |
| `CONTRACT_ADDRESS` | GeoRelationalNFT address from deployment output |

Already configured (no changes needed):

- `SIGNER_PRIVATE_KEY` — **authorizedSigner** warm wallet's private key (NOT the contract owner; Issue #151). Must equal the private key of the wallet whose address was exported as `INITIAL_AUTHORIZED_SIGNER` at deploy time. See `packages/infra/DEPLOYMENT.md` → "Signer rotation" for the rotation procedure.
- `JWT_SECRET` — Production-specific value

### 2.2 Subgraph

Update `packages/subgraph/config/polygon.json`:

```json
{
  "network": "matic",
  "address": "<DEPLOYED_GeoRelationalNFT_ADDRESS>",
  "startBlock": <DEPLOYMENT_BLOCK_NUMBER>
}
```

Get the start block from the deployment transaction on [Polygonscan](https://polygonscan.com).

Then deploy the subgraph:

```bash
cd packages/subgraph
pnpm deploy:polygon:full
```

After deployment, update GitHub production Environment:

- `SUBGRAPH_URL` — The published subgraph query URL

### 2.3 Infrastructure (SST)

**CI/CD path** (recommended): `deploy-prod.yml` reads secrets from the GitHub `production` Environment — not from `.env`. Ensure the following secrets are up to date (Section 2.1 covers `CONTRACT_ADDRESS`, Section 2.2 covers `SUBGRAPH_URL`):

| Secret             | Value                      |
| ------------------ | -------------------------- |
| `CONTRACT_ADDRESS` | Deployed GeoRelationalNFT  |
| `SUBGRAPH_URL`     | Published Polygon subgraph |

Then trigger production deployment via one of:

- **GitHub Release**: Create a new release → auto-triggers `deploy-prod.yml`
- **Manual dispatch**: Actions > Deploy Production > Run workflow

**Local path** (alternative): If deploying locally with `sst deploy --stage production`, update `packages/infra/.env`:

```bash
POLYGON_CONTRACT_ADDRESS=<DEPLOYED_ADDRESS>
POLYGON_SUBGRAPH_URL=<PUBLISHED_SUBGRAPH_URL>
```

### 2.4 WalletConnect

Before `norosi.xyz` goes live:

1. Add `https://norosi.xyz` to domain allowlist in [Reown dashboard](https://cloud.reown.com/)
2. Set up Verify API domain verification (DNS TXT or `/.well-known/walletconnect.txt`)

### 2.5 Royalty Registry (OpenSea creator earnings)

As of **V4.1 (Issue #187)** `GeoRelationalNFT` implements **ERC-2981** as a cross-market royalty **signal**: `supportsInterface` advertises `0x2a55205a` and `royaltyInfo(tokenId, salePrice)` returns the collection-wide default (recipient + 250 bps). The **Royalty Engine reads this directly from the contract**, so configuring a Manifold Royalty Registry **override below is now OPTIONAL** for Royalty-Engine consumers. `contractURI()` returns **collection-display metadata only** (no royalty fields). OpenSea's [contract-level metadata docs](https://docs.opensea.io/docs/contract-level-metadata) still say to set creator earnings on the Royalty Registry — so the override remains **supported** (verify against current OpenSea docs) but is no longer required for direct-query royalty discovery. **Scope:** ERC-2981 (#187) = on-chain signaling on the NFT contract; Registry override (#186, below) = Manifold discoverability; fee **enforcement** (#188 — see [`CREATOR_FEE_ENFORCEMENT.md`](CREATOR_FEE_ENFORCEMENT.md)) = separate, provided by neither. The on-chain ERC-2981 default and any Registry override **must agree** on recipient + bps. _Keep bps well below 10000 — Manifold's Royalty Engine rejects a royalty amount ≥ the sale price, so a 100% default would be invalid via the Engine (NOROSI uses 250)._

> **Note**: `contractURI()` is **collection metadata only** (ERC-7572: `name`, `description`, `image`, `banner_image`, `featured_image`, `external_link`). It is **not** the creator-earnings source — the legacy `seller_fee_basis_points` / `fee_recipient` fields were removed in #185 / PR #189. Creator earnings are discoverable through **native ERC-2981** (#187) and, optionally, a **matching Royalty Registry override** (configured here). Both only make earnings **discoverable** — neither **enforces** payment (enforcement is tracked separately in #188 — see [`CREATOR_FEE_ENFORCEMENT.md`](CREATOR_FEE_ENFORCEMENT.md)).

**Who performs it:** the final contract `owner()` — the deployer/Ledger EOA, or the Safe after the Issue #153 `transferOwnership` + `acceptOwnership` handoff. **Never** the backend `authorizedSigner` (it has no authority on the registry).

The three identities must not be conflated:

| Role                     | On-chain identity                                                                           | Authorizes registry config? | Receives royalty payout? |
| ------------------------ | ------------------------------------------------------------------------------------------- | --------------------------- | ------------------------ |
| Admin owner              | `owner()` (Ledger EOA / Safe)                                                               | **Yes — only this address** | No                       |
| Backend signer           | `authorizedSigner()` (warm key)                                                             | No                          | No                       |
| Royalty payout recipient | `royaltyReceiver()` (native ERC-2981); mirrored in a Registry override if one is configured | No                          | **Yes**                  |

The payout recipient's primary on-chain source is **native ERC-2981**: `GeoRelationalNFT.royaltyReceiver()`, set at deploy and rotatable via `setDefaultRoyalty` (#187). A Registry override, if configured, holds a **matching copy** of the recipient — the two **must agree**. Either way the recipient is **independent of `owner()`** — choosing a Safe as owner does not make the Safe the recipient. Record the recipient and rate separately (see the Verification Checklist).

> **Decision**: Confirm the royalty rate and recipient **before** configuring — once set they are the public creator-earnings settings. The project's historical intended rate is **250 bps (2.5%)** (hard-coded in `contractURI` before #185); mirror it unless the team decides otherwise.

#### Configure (royaltyregistry.xyz)

```bash
# Polygon mainnet (chainId 137) — Manifold Royalty Registry + Engine
export ROYALTY_REGISTRY=0xe7c9Cb6D966f76f3B5142167088927Bf34966a1f
export ROYALTY_ENGINE=0x28EdFcF0Be7E86b07493466e7631a213bDe8eEF2
```

1. Connect the wallet that is the current `owner()` to [`royaltyregistry.xyz/configure`](https://royaltyregistry.xyz/configure) — an EOA via WalletConnect, **or the Safe via WalletConnect**.
2. Enter the `GeoRelationalNFT` contract address. The UI confirms you may configure (it reads `overrideAllowed(tokenAddress)`, which is **`msg.sender`-dependent** — `true` only when queried as the current `owner()`). To check manually, `export OWNER_ADDR=0x...` (the current owner — EOA or Safe), then:

   ```bash
   cast call "$ROYALTY_REGISTRY" 'overrideAllowed(address)(bool)' "$GRN_ADDRESS" \
     --from "$OWNER_ADDR" --rpc-url "$POLYGON_RPC_URL"
   # expected: true
   ```

3. Click **"Create New Override"** and set the **default (collection-wide) royalty**: recipient = the agreed payout address, rate = agreed bps (`250` = 2.5%). Submit. The UI deploys the override (an EIP-1167 clone, owner = the connecting wallet) and registers it via `setRoyaltyLookupAddress` — both actions authorized by `owner()`.
4. **Safe-owned contract:** each on-chain action above is a **Safe transaction** (propose → sign to threshold → execute, the same shape as the `acceptOwnership()` handoff in §1). The on-chain mechanics permit this (the override deploys via a factory **call**, not a raw `CREATE`), but the configure UI's Safe + WalletConnect support is not guaranteed. **Rehearse the Safe→UI connection first** — e.g. a dry connection on Polygon (walk the flow up to, but not submitting, the transaction), or have the UI build/propose the Safe transaction without signing it to threshold — to confirm the UI can construct Safe transactions. **Do not rehearse on Amoy** (the Royalty Registry is deployed on mainnet chains, not Amoy). If the UI cannot create the Safe transactions, **STOP** and configure via a manual `RoyaltyOverrideFactory.createOverrideAndRegister` → `setRoyaltyLookupAddress` transaction — do not improvise during the mainnet run.

> **Recommended ordering**: configure **after** the Safe handoff completes (`owner()` == Safe), as the Safe. Then the registry lookup _and_ the override owner are both the Safe, so future recipient/rate changes (`onlyOwner` on the override) stay Safe-controlled. If you configure earlier as the deployer EOA, the lookup persists across the handoff (it is keyed by token address), but the **override owner stays the EOA** — `transferOwnership` the override to the Safe afterward if the Safe should control rate changes.
>
> **Note**: Hand-rolling a bespoke override contract from source is out of scope here — use the UI's "Create New Override". Native ERC-2981 (which lets Royalty-Engine consumers read royalties directly, making this override step optional) is **implemented in #187 (V4.1)** — see the section intro above.

**Record in the deployment record:** override address, royalty recipient, bps, override owner (the `onlyOwner` controller of future rate changes), and the registry lookup result.

#### Verify

```bash
export ROYALTY_REGISTRY=0xe7c9Cb6D966f76f3B5142167088927Bf34966a1f
export ROYALTY_ENGINE=0x28EdFcF0Be7E86b07493466e7631a213bDe8eEF2
# The default override lookup does NOT require an existing token — TOKEN_ID=0 is fine for the post-config check.
# After the first mint, optionally re-verify with a real id (NOROSI ids are coordinate-derived, not sequential):
#   export TOKEN_ID=$(cast call "$GRN_ADDRESS" 'tokenByIndex(uint256)(uint256)' 0 --rpc-url "$POLYGON_RPC_URL")
export TOKEN_ID=0

# 1. Royalty lookup. A recorded override means a Registry override is configured.
#    Returning $GRN_ADDRESS itself is OK post-#187 (no override → the Royalty
#    Engine reads native ERC-2981 from the contract). Step 2 is the binding check.
cast call "$ROYALTY_REGISTRY" 'getRoyaltyLookupAddress(address)(address)' \
  "$GRN_ADDRESS" --rpc-url "$POLYGON_RPC_URL"
# expected: the recorded override address, OR $GRN_ADDRESS (native ERC-2981 path).

# 2. BINDING CHECK — resolved recipient + amount for a 10000-wei sale (VIEW
#    resolver), plus the native ERC-2981 signal read directly from the contract.
cast call "$ROYALTY_ENGINE" \
  'getRoyaltyView(address,uint256,uint256)(address[],uint256[])' \
  "$GRN_ADDRESS" "$TOKEN_ID" 10000 --rpc-url "$POLYGON_RPC_URL"
# expected: [recipient] [250]   (250 of 10000 == 2.5%)
cast call "$GRN_ADDRESS" 'supportsInterface(bytes4)(bool)' 0x2a55205a \
  --rpc-url "$POLYGON_RPC_URL"
# expected: true   (native ERC-2981, Issue #187)
cast call "$GRN_ADDRESS" 'royaltyInfo(uint256,uint256)(address,uint256)' 0 10000 \
  --rpc-url "$POLYGON_RPC_URL"
# expected: <recipient> 250
```

Confirm step 2 resolves the recorded recipient + `250` (via the override **or** native ERC-2981), and `owner()` equals the recorded admin (Safe or EOA).

#### Gotchas

- These addresses and this whole step are **Polygon mainnet (chainId 137)**-specific — other chains have different registry addresses.
- `renounceOwnership()` is disabled, so `owner()` always exists to (re)authorize the registry — but a lost cold owner key **before** a Safe handoff also freezes the lookup.
- The override is itself `Ownable`; changing the recipient/bps later is a separate `onlyOwner` transaction (a Safe tx if the Safe owns the override).
- The owner/Safe needs **POL** for gas (override deploy + the registry call).
- This sets **discoverable** earnings only — not enforced payment (#188 — see [`CREATOR_FEE_ENFORCEMENT.md`](CREATOR_FEE_ENFORCEMENT.md)).

#### References

- OpenSea — [contract-level metadata](https://docs.opensea.io/docs/contract-level-metadata) (creator earnings → Royalty Registry).
- Manifold — [royalty-registry-solidity](https://github.com/manifoldxyz/royalty-registry-solidity/blob/main/README.md) (Polygon Registry/Engine addresses; `setRoyaltyLookupAddress` authorized by Ownable `owner()`; `getRoyaltyLookupAddress` returns the `tokenAddress` itself when no override is set, not `0x0`).

## 3. Environment Variable Mapping

| Variable                             | GitHub `dev`                             | GitHub `production`                       |
| ------------------------------------ | ---------------------------------------- | ----------------------------------------- |
| `CONTRACT_ADDRESS`                   | Amoy contract                            | Polygon mainnet contract                  |
| `SUBGRAPH_URL`                       | Amoy subgraph                            | Polygon subgraph                          |
| `SIGNER_PRIVATE_KEY`                 | Dev signer key (may equal owner on Amoy) | **authorizedSigner warm key (NOT owner)** |
| `JWT_SECRET`                         | Dev secret                               | Production secret                         |
| `ALCHEMY_KEY` / `ALCHEMY_PUBLIC_KEY` | Amoy key                                 | Mainnet keys (public + server)            |

See `packages/infra/sst.config.ts` for full stage-based auto-switching logic.

## 4. Verification Checklist

After full deployment:

- [ ] Contract verified on Polygonscan
- [ ] Subgraph syncing and indexed on Polygon
- [ ] `norosi.xyz` loads correctly (SSL, domain)
- [ ] WalletConnect connects successfully
- [ ] Mint transaction works on mainnet
- [ ] `tokenURI()` returns valid metadata with SVG
- [ ] OG image generation works (`/api/og/<tokenId>`)
- [ ] **`GeoRelationalNFT.authorizedSigner()` returns the address recorded in `deployments/deployment-polygon-latest.json` → `authorizedSigner`** (Issue #151 — confirms `INITIAL_AUTHORIZED_SIGNER` was passed correctly at construction). Run `cast call "$GRN_ADDRESS" 'authorizedSigner()(address)' --rpc-url "$POLYGON_RPC_URL"`.
- [ ] **Address derived from GitHub `production` env `SIGNER_PRIVATE_KEY` equals the above `authorizedSigner()`** — the simplest functional check is a successful `/api/signature` POST returning 200 (a 403 `AUTHENTICATION_FAILED` means the warm-key secret does not match the on-chain signer, the #1 post-launch mint failure mode).
- [ ] **`GeoRelationalNFT.owner()` returns the deployer EOA (or the Safe multisig address once the two-step `transferOwnership` + `acceptOwnership` handoff completed), NOT the `authorizedSigner` address** — confirms the owner/signer separation invariant on-chain. Run `cast call "$GRN_ADDRESS" 'owner()(address)' --rpc-url "$POLYGON_RPC_URL"`. During a pending handoff `owner()` is still the deployer and `cast call "$GRN_ADDRESS" 'pendingOwner()(address)'` shows the Safe.
- [ ] **Royalty source resolves** (Issue #186/#187) — `cast call "$ROYALTY_REGISTRY" 'getRoyaltyLookupAddress(address)(address)' "$GRN_ADDRESS" --rpc-url "$POLYGON_RPC_URL"`: a **recorded override address** means a Registry override is set (verify its recipient/bps match the on-chain ERC-2981 values); **`$GRN_ADDRESS` itself is acceptable post-#187** (no override → the Royalty Engine reads native ERC-2981 from the contract). The binding check is the next item (`getRoyaltyView`) plus `supportsInterface(0x2a55205a)`. `ROYALTY_REGISTRY=0xe7c9Cb6D966f76f3B5142167088927Bf34966a1f` (Polygon).
- [ ] **Royalty payout recipient + rate match intent** — with `TOKEN_ID` exported (`0` is fine; the default override lookup does not require an existing token), `cast call "$ROYALTY_ENGINE" 'getRoyaltyView(address,uint256,uint256)(address[],uint256[])' "$GRN_ADDRESS" "$TOKEN_ID" 10000 --rpc-url "$POLYGON_RPC_URL"` returns the recorded recipient and `250` (2.5%); empty arrays == not discoverable. The recipient comes from the Registry override **or native ERC-2981** (both independent of `owner()`) — confirm it is the intended payout address, NOT the `authorizedSigner`. Also confirm `cast call "$GRN_ADDRESS" 'supportsInterface(bytes4)(bool)' 0x2a55205a` → `true` and `cast call "$GRN_ADDRESS" 'royaltyInfo(uint256,uint256)(address,uint256)' 0 10000` → recipient + `250`. `ROYALTY_ENGINE=0x28EdFcF0Be7E86b07493466e7631a213bDe8eEF2` (Polygon).
- [ ] **Royalty Registry config was authorized by `owner()`** (the Safe after the Issue #153 handoff, else the Ledger EOA), NOT the backend `authorizedSigner` — only `owner()` may call `setRoyaltyLookupAddress`.
- [ ] **Override owner + recipient + bps recorded** — the override is `Ownable`; record its owner (controls future rate changes via `onlyOwner`), recipient, and bps in the deployment record. If configured as the EOA before the Safe handoff, decide whether to `transferOwnership` the override to the Safe.
- [ ] **`contractURI()` carries no royalty fields (post-#185)** — `cast call "$GRN_ADDRESS" 'contractURI()(string)' --rpc-url "$POLYGON_RPC_URL" | sed -E 's/^.*base64,//; s/"$//' | base64 -d` prints JSON with collection-display keys only (`name, description, image, banner_image, featured_image, external_link`) and no `seller_fee_basis_points` / `fee_recipient`. Confirms the post-#185 (PR #189) build is deployed — earnings come from native ERC-2981 (and optionally a matching Registry override), **not** `contractURI`.
- [ ] **Creator-fee enforcement decision recorded (Issue #188)** — the launch-gate decision (`enforce` / `no-enforce`) is recorded on the follow-up gate issue and was exported as `ENFORCEMENT_DECISION` at deploy; confirm `deployments/deployment-polygon-latest.json` → `creatorFeeEnforcementDecision` holds the intended value. Recommended `no-enforce` (vanilla V1); `enforce` requires the ERC721-C build first. See [`CREATOR_FEE_ENFORCEMENT.md`](CREATOR_FEE_ENFORCEMENT.md).

> **No separate `pnpm postdeploy:check` script — by design (Issue #227).** A deferred idea was a
> script asserting `Wallet(packages/contracts/.env PRIVATE_KEY).address != owner()` to prove the
> deployer key was rotated out of `.env`. It is intentionally **not** implemented:
>
> - **Owner = Ledger** (`LEDGER_ACCOUNT`; live owner `0x19C5…`): the owner key never enters `.env`,
>   so there is no on-disk key to compare. A `Wallet(PRIVATE_KEY)` check is inapplicable, and making
>   it meaningful would require keeping a private key on disk — reintroducing exactly the posture the
>   Ledger flow removed.
> - **Owner ≠ signer is already a hard pre-deploy gate** — `check:polygon`
>   (`scripts/check-deploy-ready.ts`) blocks the deploy unless `INITIAL_AUTHORIZED_SIGNER` ≠ the
>   deployer EOA (which is `owner()` via `Ownable(msg.sender)`).
> - **It is already verified post-deploy on-chain, key-free** — the `owner()` checklist item above
>   reads `owner()` with `cast call` and confirms it is the deployer/Ledger EOA (or the Safe after the
>   handoff), NOT the `authorizedSigner`. Reading on-chain state beats re-deriving a key from disk.
> - **Moving the owner key out of `.env`** after a non-Ledger deploy is already the documented manual
>   step (see "Secure key generation (production wallets)").
>
> Scope: this concerns the **owner/deployer** key. The separate backend **`SIGNER_PRIVATE_KEY`** drift
> (signer vs on-chain `authorizedSigner()`) is covered independently by `check:prod-secrets` (the
> pre-OIDC production preflight) and `pnpm smoke:production` (a 403 warm-key detector) — not by this
> note. **Accepted residual:** the only thing such a script uniquely caught — a _non-Ledger_ deploy
> leaving the owner key in `.env` afterward — is off the supported Ledger path and is process-managed;
> revisit only if a non-Ledger Mainnet deploy path is ever reintroduced.

## Notes

- **Contracts are immutable.** "Rollback" means deploying new contracts and updating all references. See the consolidated [rollback playbook](../infra/ROLLBACK.md) for the end-to-end roll-forward procedure (contract → manifest commit → subgraph → secret swap → redeploy).
- **Subgraph re-indexing** from a new start block can take time. Use the correct start block.
- **GSI deployment order**: If adding new DynamoDB GSIs, deploy infrastructure first, wait for ACTIVE status, then deploy code using the GSI.
