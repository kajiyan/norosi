/**
 * Issue #323 Phase 2 — build-time gate for the venue NFT-map session cutoff.
 *
 * Enabled ONLY on staging (Amoy, chain id `80002`). On production (Polygon, `137`) it is
 * false, so the whole feature is inert: no `/api/config` fetch, `selectSessionVisibleTokens`
 * passes through, `sinceTime='0'`, and mint gating is off — the map/AR behave exactly as
 * before (only the GraphQL query shape gains a no-op `createdAt_gte:"0"`).
 *
 * Exposed as a FUNCTION (not a `const`) so Jest can vary `NEXT_PUBLIC_CHAIN_ID` per test.
 * Next.js still statically inlines `process.env.NEXT_PUBLIC_CHAIN_ID` at build time, so
 * production tree-shakes to `'137' === '80002'` → false.
 */
export function isCutoffEnabled(): boolean {
  return process.env.NEXT_PUBLIC_CHAIN_ID === '80002';
}
