# Creator-Fee Enforcement — Decision Record (Issue #188)

**Status: DEFER ENFORCEMENT (gated to mainnet launch) — 2026-06-05, Issue #188**

NOROSI ships **ERC-2981 royalty signaling** (#187) plus an optional **Manifold Royalty
Registry override** (#186). Neither _enforces_ payment. This record decides we **defer**
creator-fee enforcement and bind the enforce / no-enforce go/no-go to a **fail-fast gate at
the mainnet-launch deploy** — the only low-cost window. The recommended answer is
**`no-enforce`** (ship vanilla V1).

## Decision

**DEFER.** Keep ERC-2981 (#187) + the optional Registry override (#186) as _signaling_. The
enforce / no-enforce decision is made **at the mainnet-launch deploy** and recorded as the
`ENFORCEMENT_DECISION` env var, which [`scripts/check-deploy-ready.ts`](scripts/check-deploy-ready.ts)
**and** [`scripts/deploy.ts`](scripts/deploy.ts) both validate env-only (before any gas). A
mainnet deploy cannot proceed without an explicit, valid decision; `enforce` is **blocked**
until the ERC721-C build (the future "Issue B") lands, so we never ship a contract that
claims enforcement it cannot perform. **Recommended value: `no-enforce`.**

## Scope / non-goals

> **Scope:** ERC-2981 (#187) = on-chain signaling on the NFT contract; Registry override
> (#186) = Manifold discoverability; fee **enforcement** (#188) = separate, provided by neither.

This record does **not** implement ERC721-C or Seaport Hooks, does **not** change transfer
behavior, and does **not** conflate enforcement with `contractURI()`, the Royalty Registry, or
ERC-2981. It only documents the decision and makes the launch gate real.

## Why the mainnet-launch deploy is the only cheap window

| Fact                                                                                                 | Consequence                                                                               |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Contract is **immutable** (no proxy/UUPS)                                                            | Any enforcement = a **new deploy at a new address**, never a patch.                       |
| **457 bytes** of size headroom (24,119 / 24,576)                                                     | ERC721-C wiring + storage cannot fit; needs a structural refactor on top of the redeploy. |
| **No committed Polygon-mainnet deploy** yet                                                          | Adopting enforcement at the launch deploy migrates **zero** tokens — essentially free.    |
| `_update` is a bare passthrough ([GeoRelationalNFT.sol#L1683](contracts/GeoRelationalNFT.sol#L1683)) | The enforcement insertion point is known and isolated, but empty today.                   |

Post-launch retrofit is expensive: either an **ERC721CW wrapper** (holders opt-in
stake/unstake into a new contract, fracturing the collection) or a full **redeploy + re-mint**
of tokens and their ERC-5521 graph. This asymmetry is why the decision is bound to launch.

## Options considered

| Dimension                               | (a) ERC-2981 + Royalty Registry **[status quo]** | (b) ERC721-C / transfer validator                           | (c) Seaport zones / restricted orders                              | (d) Marketplace allow/blocklist (operator filter) |
| --------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------- |
| Enforcement strength                    | None — pure signaling                            | **Strong** — transfer reverts unless policy passes          | Order-layer only — not direct transfers                            | Weak/brittle; **deprecated**                      |
| Retrofit to current immutable contract? | Already in (#187)                                | **No** — hook is in deployed bytecode → new deploy/wrapper  | Partial — zone off-contract, but OpenSea ties earnings to ERC721-C | **No** — needs overrides not present              |
| Size / redeploy impact                  | 0 bytes (shipped)                                | Exceeds 457B → **refactor + fresh deploy**                  | ~0 on NFT contract; zone hosted by OpenSea                         | Override > headroom → refactor + deploy           |
| Marketplace coverage                    | Discoverable everywhere; **forced nowhere**      | OpenSea honors enforced earnings for ERC721-C               | Seaport/OpenSea only; not P2P, not Blur-direct                     | Effectively none today (sunset)                   |
| UX / transfer friction                  | None                                             | **Higher** — transfers can revert; operator must be allowed | Friction at listing/fulfillment, not raw transfers                 | Approval friction; user confusion                 |
| Ongoing ops burden                      | Low                                              | **High** — policy/validator mgmt, OpenSea config            | High — relies on SignedZone + SIP-7 flow                           | High; deprecated                                  |

If enforcement is ever pursued, the only viable vehicle is **(b) ERC721-C at the
mainnet-launch deploy**, with the OpenSea/Seaport order-side path verified, not assumed.

## Risks (documented for the launch decision)

1. **OpenSea listing/offer compat** — royalties are optional and the Operator Filter Registry
   was sunset (~Aug/Sep 2023); ERC-2981 / Registry are non-binding signals. Adopting ERC721-C
   _enables_ enforced OpenSea earnings, but enforcement is **not automatic**: it needs OpenSea
   Studio "enforced earnings" config + a signed message, Seaport **restricted order types** +
   OpenSea's **SignedZone** + **SIP-7 `extraData`**, and the OpenSea Seaport operator/conduit
   must be **authorized in the validator's security policy** — else listings revert at
   fulfillment. The legacy `seller_fee_basis_points` / `fee_recipient` fields were removed from
   **`contractURI()` / contract-level metadata** in #185 (distinct from the Registry override
   #186, which still holds a matching recipient/bps copy).
2. **Direct ERC-721 transfer UX** — today transfers always succeed (`_update` passthrough).
   ERC721-C makes them _conditionally revert_; wallets surface opaque failures (gifting, cold
   storage, any future in-app transfer).
3. **Pause behavior** — `whenNotPaused` gates only mint / reference setters; transfers are
   unaffected. Enforcement adds logic to `_update`, newly coupling transfers to extra state — a
   future design must decide pause/validator composition to avoid an unintended transfer freeze.
4. **ERC-5521 relationship state** — references live in mappings; `_update` does not touch
   them; transfers don't mutate references; burning is blocked. A reverting validator is
   _consistent_ with the 5521 model, but a future design must confirm validator reverts can't
   desync a 5521 invariant or interact with the `address(0)` guard.
5. **Frontend / subgraph** — low blast radius: no Seaport/listing/offer/approve/transfer UI
   ([`../frontend/src/lib/openSeaUrl.ts`](../frontend/src/lib/openSeaUrl.ts) is an external link
   only). The subgraph indexes `Transfer` + 5521 and assumes
   success — a reverted validator transfer emits no event (index stays correct), but any future
   optimistic transfer UI must handle reverts.
6. **Contract size** — 457B headroom; `viaIR` + `runs:75` levers largely spent → enforcement
   requires a structural refactor (component externalization), i.e. a redeploy regardless. See
   [`check-size.js`](check-size.js).
7. **Redeploy / migration** — not upgradeable → enforcement = new address. Pre-mainnet (today):
   free. Post-mainnet: expensive (wrapper opt-in migration, or redeploy + re-mint of tokens and
   the 5521 graph).

## OpenSea listing/offer implications

OpenSea no longer forces royalties and sunset the Operator Filter Registry; ERC-2981 + the
Royalty Registry only make earnings **discoverable**. **Enforced** creator earnings on OpenSea
require an **ERC721-C / ERC1155-C** contract plus OpenSea Studio config and the Seaport
restricted-order / SignedZone / SIP-7 path — none of which exist in the current build. See:

- OpenSea — [Creator Fee Enforcement](https://docs.opensea.io/docs/creator-fee-enforcement)
- OpenSea — [Seaport Hooks](https://docs.opensea.io/docs/seaport-hooks)
- OpenSea — [Contract-level metadata](https://docs.opensea.io/docs/contract-level-metadata)

## The launch gate

The decision is **mandatory and fail-fast**:

- The chosen value is exported as `ENFORCEMENT_DECISION` (`enforce` | `no-enforce`) and validated
  env-only — before any gas — by [`scripts/check-deploy-ready.ts`](scripts/check-deploy-ready.ts)
  (`pnpm check:polygon`) and by [`scripts/deploy.ts`](scripts/deploy.ts) (`pnpm deploy:polygon`,
  which bypasses the readiness script). `enforce` is rejected until the ERC721-C build lands.
- The value is captured in the generated `deployments/deployment-polygon-latest.json` as
  `creatorFeeEnforcementDecision`.
- The human decision + rationale is recorded on the launch-gate follow-up issue and confirmed at
  [`DEPLOYMENT.md`](DEPLOYMENT.md) §1 Step 0c before the deploy.

## If "pursue enforcement" is chosen later

This is a **new contract build + size refactor**, not a patch. Note the integration constraint:
Limit Break's `creator-token-standards` is pinned to **OpenZeppelin v4.8.3** and hooks via the
removed `_beforeTokenTransfer`, while NOROSI is **OpenZeppelin v5.0.1** (`_update`). The realistic
path is to **hand-implement `ICreatorToken`** and call the transfer validator from our own
`_update` override ([`contracts/GeoRelationalNFT.sol#L1683`](contracts/GeoRelationalNFT.sol#L1683)),
not to inherit `ERC721C`. The full scope (validator placement, `msg.sender` as operator,
mint/burn skip, zero-validator no-op, OpenSea/Seaport order-side verification on testnet, size
refactor) belongs in the enforcement follow-up issue.

## References

- ERC-2981 royalty signaling: this repo, [`contracts/GeoRelationalNFT.sol`](contracts/GeoRelationalNFT.sol) (#187), and `DEPLOYMENT.md` §2.5 (#186).
- Limit Break creator-token-standards (ERC721-C / `ICreatorToken` / `CreatorTokenTransferValidator` / ERC721CW): <https://github.com/limitbreakinc/creator-token-standards>
- OpenSea: [Creator Fee Enforcement](https://docs.opensea.io/docs/creator-fee-enforcement), [Seaport Hooks](https://docs.opensea.io/docs/seaport-hooks), [Contract-level metadata](https://docs.opensea.io/docs/contract-level-metadata)
- Manifold Royalty Registry (signaling/lookup only): <https://docs.manifold.xyz/manifold-for-developers/smart-contracts/royalty-registry>
