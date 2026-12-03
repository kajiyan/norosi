import { z } from 'zod';

/**
 * Single source of truth for environment-variable field validation (Issue #177).
 *
 * These per-field Zod schemas are imported by BOTH:
 *   - the runtime validators (EnvironmentValidator.ts, walletAuth.ts, hmacNonce.ts), and
 *   - the production deploy preflight CLI (scripts/preflight-prod-secrets.ts)
 * so the rules can never drift between "what runtime enforces" and "what CI checks".
 *
 * The module is intentionally dependency-light: it imports only `zod` (no `@/`
 * aliases, no Next.js, no network, no fs) so it resolves identically under
 * Next.js, Jest, and a raw `tsx` script.
 */

/** Backend warm-signer key: 0x + 64 hex chars. The previous `startsWith('0x').length(66)`
 *  rule accepted non-hex bodies (e.g. `0x` + 64×'z'); the regex rejects those. */
export const signerPrivateKeySchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'SIGNER_PRIVATE_KEY must be 0x followed by 64 hex characters');

/** 20-byte EVM address: 0x + 40 hex chars (checksum-agnostic). Stricter than the
 *  previous `startsWith('0x').length(42)`, which accepted non-hex bodies. */
export const contractAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'NEXT_PUBLIC_CONTRACT_ADDRESS must be a valid 20-byte hex address');

/** HMAC-SHA256 JWT secret. min 32 chars, non-whitespace, and not the doc placeholder.
 *  The placeholder rejection matches the legacy guards in walletAuth.ts / hmacNonce.ts. */
export const jwtSecretSchema = z
  .string()
  .min(32, 'JWT_SECRET must be at least 32 characters for HMAC-SHA256 security')
  .refine((s) => s.trim().length > 0, 'JWT_SECRET must not be empty or whitespace-only')
  .refine((s) => s !== 'your-secret-key-here', 'JWT_SECRET must not be the placeholder value');

/** Reusable non-empty https URL validator. */
const httpsUrl = (label: string) =>
  z
    .string()
    .refine((s) => s.trim().length > 0, `${label} must not be empty or whitespace-only`)
    .refine((s) => {
      try {
        return new URL(s.trim()).protocol === 'https:';
      } catch {
        return false;
      }
    }, `${label} must be a valid https URL`);

/** Production Polygon subgraph URL: non-empty https, and NOT a testnet OR dev
 *  endpoint (Issue #177: prod must never read Amoy/testnet/dev subgraph data).
 *  `norosi-dev` catches the documented dev Studio slug (…/norosi-dev/v5.0), which
 *  contains none of the testnet tokens; the prod Studio rollback slug `norosi`
 *  (…/norosi/v1.x) is NOT matched. Keep in sync with the sst.config.ts guard. */
export const polygonSubgraphUrlSchema = httpsUrl('POLYGON_SUBGRAPH_URL').refine(
  (s) => !/amoy|sepolia|mumbai|testnet|norosi-dev/i.test(s),
  'POLYGON_SUBGRAPH_URL must not point at a testnet/dev subgraph (amoy/sepolia/mumbai/testnet/norosi-dev)',
);

/** Upstash REST URL (token-bearing). */
export const upstashUrlSchema = httpsUrl('UPSTASH_REDIS_REST_URL');

/** Upstash REST token. */
export const upstashTokenSchema = z
  .string()
  .refine(
    (s) => s.trim().length > 0,
    'UPSTASH_REDIS_REST_TOKEN must not be empty or whitespace-only',
  );

// ─── Signer-address evaluation (pure; no network / viem / fs) ──────────────────
// The CLI derives the address from SIGNER_PRIVATE_KEY (viem) and resolves the
// expected on-chain / manifest values (scripts/lib/resolveExpectedSigner.ts);
// this pure function decides the verdict so it stays trivially unit-testable.

export interface SignerResolution {
  /** On-chain authorizedSigner(). Null if RPC unreadable/disabled. */
  onChain: string | null;
  /** authorizedSigner from the committed deployment-polygon-latest.json. Null if absent. */
  manifest: string | null;
  /** Why the on-chain read failed/was skipped, for warning context. */
  rpcError?: string;
  /**
   * True when the contract categorically LACKS authorizedSigner() (viem
   * ContractFunctionZeroDataError — pre-#151 deployment or a wrong contract
   * address). Unlike a transient RPC failure this is deterministic: the
   * runtime /api/signature would 503 EVERY mint (post-#155 fail-closed), so
   * the verdict must be a hard deploy block, never a manifest fallback.
   */
  functionMissing?: boolean;
}

export type SignerVerdict =
  | { verdict: 'match'; authoritative: 'rpc'; warnings: string[] }
  | { verdict: 'mismatch'; authoritative: 'rpc'; derived: string; expected: string }
  | { verdict: 'missing-function'; reason: string }
  | { verdict: 'match-fallback'; authoritative: 'manifest'; warnings: string[] }
  | { verdict: 'mismatch-fallback'; warnings: string[] }
  | { verdict: 'skipped'; reason: string };

/**
 * Decide whether the derived signer address is acceptable for a production deploy.
 *
 * HARD FAIL on exactly two verdicts:
 *  - 'mismatch': on-chain is readable AND derived != on-chain — mirrors the runtime
 *    /api/signature warm-key check; this deploy would 403 every mint.
 *  - 'missing-function': the contract has no authorizedSigner() at all (#155 review
 *    finding) — post-#155 the runtime fail-closes with a 503 on every mint, and the
 *    deploy smoke classifies 503s as transient, so only this preflight can catch it.
 * When on-chain cannot be read for TRANSIENT reasons, the committed manifest is a
 * best-effort reference only: a disagreement there is a WARNING (never a deploy block),
 * so a planned signer rotation's pre-staged recovery deploy is not blocked while the
 * manifest is briefly stale (see infra/DEPLOYMENT.md → "Signer rotation").
 */
export function evaluateSigner(derived: string, res: SignerResolution): SignerVerdict {
  const d = derived.toLowerCase();

  if (res.functionMissing) {
    return {
      verdict: 'missing-function',
      reason:
        res.rpcError ??
        'contract has no authorizedSigner() — pre-#151 deployment or wrong contract address',
    };
  }

  if (res.onChain) {
    const oc = res.onChain.toLowerCase();
    if (d !== oc) {
      return { verdict: 'mismatch', authoritative: 'rpc', derived, expected: res.onChain };
    }
    const warnings: string[] = [];
    if (res.manifest && res.manifest.toLowerCase() !== oc) {
      warnings.push(
        `manifest-stale: committed deployment-polygon-latest.json authorizedSigner (${res.manifest}) ` +
          `!= on-chain authorizedSigner (${res.onChain}); update the manifest`,
      );
    }
    return { verdict: 'match', authoritative: 'rpc', warnings };
  }

  // On-chain unreadable (RPC disabled or errored) — manifest is a reference only.
  const rpcNote = res.rpcError
    ? ` (on-chain unverified: ${res.rpcError})`
    : ' (on-chain unverified)';
  if (res.manifest) {
    if (d === res.manifest.toLowerCase()) {
      return {
        verdict: 'match-fallback',
        authoritative: 'manifest',
        warnings: [`used committed manifest as fallback${rpcNote}`],
      };
    }
    return {
      verdict: 'mismatch-fallback',
      warnings: [
        `derived signer != committed manifest authorizedSigner AND on-chain could not be read${rpcNote}; ` +
          `verify SIGNER_PRIVATE_KEY`,
      ],
    };
  }

  return {
    verdict: 'skipped',
    reason: `no on-chain RPC and no committed manifest${res.rpcError ? ` (${res.rpcError})` : ''}`,
  };
}
