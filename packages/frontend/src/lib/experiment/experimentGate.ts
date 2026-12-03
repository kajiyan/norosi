/**
 * Experiment (research condition A/B/C) — CLIENT environment gate. Issue #169.
 *
 * `isExperimentEnabled()` decides whether the A/B/C experiment UI/analytics may
 * activate at all. It is a RUNTIME hostname allowlist, deliberately NOT based on
 * build-time `NEXT_PUBLIC_*` env or tree-shaking: a dev/staging bundle mistakenly
 * served on `norosi.xyz` still stays completely inert (production hard-deny).
 *
 * `window` is read INSIDE the function (guarded) — never at module load — so this
 * module is safe to import from SSR/Node and unit tests. Pass `hostname` explicitly
 * to test without a DOM.
 *
 * The server-side mint-override gate lives in `experimentGate.server.ts`.
 */

/** Production hosts — the experiment must NEVER activate here. */
const PROD_HOSTS = ['norosi.xyz', 'www.norosi.xyz'];

/** Hosts where the staging-only experiment may activate. */
const ALLOWED_HOSTS = ['stg.norosi.xyz', 'localhost', '127.0.0.1'];

export function isExperimentEnabled(hostname?: string): boolean {
  const h = hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  if (PROD_HOSTS.includes(h)) return false; // hard deny production
  return ALLOWED_HOSTS.includes(h); // '' (SSR / unknown host) → false (default closed)
}
