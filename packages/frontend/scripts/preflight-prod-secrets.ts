import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { privateKeyToAccount } from 'viem/accounts';
import {
  evaluateSigner,
  jwtSecretSchema,
  polygonSubgraphUrlSchema,
  signerPrivateKeySchema,
  upstashTokenSchema,
  upstashUrlSchema,
} from '../src/lib/config/envFieldSchemas';
import { resolveExpectedSigner as defaultResolveExpectedSigner } from './lib/resolveExpectedSigner';

/**
 * Production deploy preflight (Issue #177): hard-fail on empty / whitespace / malformed
 * runtime secrets that are otherwise passed straight to the SST deploy step. Wired into
 * .github/workflows/deploy-prod.yml BEFORE the AWS OIDC credential exchange so a deploy
 * that is guaranteed to ship a partial outage never burns an OIDC token.
 *
 * SECURITY: this script NEVER prints secret values. It emits only `<VAR>: <static rule
 * message>` and masked (public) addresses. The Zod issue messages are static strings and
 * never interpolate the input value.
 */

export interface PreflightDeps {
  resolveExpectedSigner: typeof defaultResolveExpectedSigner;
}

export interface PreflightResult {
  code: number;
  errors: string[];
  warnings: string[];
  /** errors followed by warnings — convenient for assertions / aggregate display. */
  messages: string[];
}

function maskAddr(a: string): string {
  return a.length >= 10 ? `${a.slice(0, 6)}…${a.slice(-4)}` : '***';
}

function collect(name: string, schema: z.ZodType, value: unknown, errors: string[]): void {
  const result = schema.safeParse(value);
  if (!result.success) {
    for (const issue of result.error.issues) errors.push(`${name}: ${issue.message}`);
  }
}

export async function runPreflight(
  env: Record<string, string | undefined>,
  deps: PreflightDeps = { resolveExpectedSigner: defaultResolveExpectedSigner },
): Promise<PreflightResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Validate every field independently and collect ALL issues (no first-fail abort),
  // so a deployer sees every misconfiguration in one run.
  collect('POLYGON_SUBGRAPH_URL', polygonSubgraphUrlSchema, env.POLYGON_SUBGRAPH_URL ?? '', errors);
  collect('JWT_SECRET', jwtSecretSchema, env.JWT_SECRET ?? '', errors);
  collect('SIGNER_PRIVATE_KEY', signerPrivateKeySchema, env.SIGNER_PRIVATE_KEY ?? '', errors);
  collect('UPSTASH_REDIS_REST_URL', upstashUrlSchema, env.UPSTASH_REDIS_REST_URL ?? '', errors);
  collect(
    'UPSTASH_REDIS_REST_TOKEN',
    upstashTokenSchema,
    env.UPSTASH_REDIS_REST_TOKEN ?? '',
    errors,
  );

  // Signer derivation + expected-address comparison — only when the key passed format
  // validation (otherwise the resolver/RPC path is skipped: manifest/RPC-independent).
  const pk = env.SIGNER_PRIVATE_KEY ?? '';
  if (signerPrivateKeySchema.safeParse(pk).success) {
    let derived: string | null = null;
    try {
      derived = privateKeyToAccount(pk as `0x${string}`).address;
    } catch {
      // Catches cryptographically-invalid keys the regex can't (zero / out-of-range).
      // FIXED message — viem's exception text includes the key's DECIMAL value, which
      // GitHub secret masking (hex-only) would NOT redact, so it must never be emitted.
      errors.push(
        'SIGNER_PRIVATE_KEY: could not derive an address; key must be a valid secp256k1 private key',
      );
    }

    if (derived) {
      const resolution = await deps.resolveExpectedSigner(env);
      const v = evaluateSigner(derived, resolution);
      if (v.verdict === 'mismatch') {
        // HARD FAIL: on-chain authorizedSigner is authoritative and disagrees.
        errors.push(
          `SIGNER_PRIVATE_KEY: derived signer ${maskAddr(v.derived)} != on-chain authorizedSigner ${maskAddr(v.expected)}`,
        );
      } else if (v.verdict === 'missing-function') {
        // HARD FAIL (#155 review finding): the contract categorically lacks
        // authorizedSigner() — pre-#151 deployment or wrong POLYGON_CONTRACT_ADDRESS.
        // Post-#155 the runtime 503s EVERY /api/signature request against such a
        // contract, and the deploy smoke classifies 503s as transient, so this
        // preflight is the only gate that can block an unmintable deploy.
        errors.push(
          `POLYGON_CONTRACT_ADDRESS: contract has no authorizedSigner() (${v.reason}); ` +
            'a deploy against it would 503 every mint — point it at the post-#151 GeoRelationalNFT',
        );
      } else if (v.verdict === 'skipped') {
        warnings.push(`SIGNER_PRIVATE_KEY signer-address check skipped — ${v.reason}`);
      } else {
        // 'match' / 'match-fallback' / 'mismatch-fallback' → warnings only (exit 0).
        for (const w of v.warnings) warnings.push(`SIGNER_PRIVATE_KEY: ${w}`);
      }
    }
  }

  return { code: errors.length ? 1 : 0, errors, warnings, messages: [...errors, ...warnings] };
}

// ─── Thin entry (runs only when executed directly, not when imported by Jest) ──
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  } catch {
    return false;
  }
})();

if (isMain) {
  runPreflight(process.env)
    .then(({ code, errors, warnings }) => {
      for (const w of warnings) console.warn(`::warning::${w}`);
      for (const e of errors) console.error(`::error::${e}`);
      if (code === 0) {
        console.log('Production secret preflight: all required secrets valid.');
      } else {
        console.error(
          `::error::Production secret preflight FAILED with ${errors.length} error(s).`,
        );
      }
      process.exit(code);
    })
    .catch((e: unknown) => {
      // Safe to print the message here: runPreflight never lets a secret-bearing error
      // propagate — resolveExpectedSigner catches the viem RPC error (whose message holds
      // the Alchemy-key URL) and returns a sanitized rpcError, and the privateKeyToAccount
      // throw (whose message holds the key's decimal) is caught above. Keep that invariant
      // if refactoring, or this crash handler becomes a leak path (Issue #177).
      console.error(`::error::preflight crashed: ${(e as Error).message}`);
      process.exit(1);
    });
}
