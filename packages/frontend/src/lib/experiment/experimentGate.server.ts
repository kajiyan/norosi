import 'server-only';

/**
 * Experiment (research condition A/B/C) — SERVER mint-override gate. Issue #169.
 *
 * `isMintOverrideAllowed()` gates the condition-B on-chain `colorIndex = 13`
 * signature override in `/api/signature`. It is FAIL-CLOSED and STAGE-authoritative:
 *
 * - When SST injects `STAGE` (server-only; 'dev' on staging, 'production' on prod),
 *   that value is absolute — `STAGE='production'` returns false regardless of NODE_ENV.
 * - Only when `STAGE` is unset do we fall back to `NODE_ENV === 'development'` (local).
 *
 * `process.env` is read at call time via default params (not at module load).
 */
export function isMintOverrideAllowed(
  stage: string | undefined = process.env.STAGE,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  if (stage) return stage === 'dev'; // STAGE set → authoritative (production → false)
  return nodeEnv === 'development'; // STAGE unset → local only
}
