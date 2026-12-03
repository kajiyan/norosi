/**
 * Dependency-free env override helper for tests.
 *
 * Kept separate from `apiRoute.ts` (which imports `next/server` and therefore
 * only runs under `@jest-environment node`) so jsdom unit tests can override
 * `process.env` without pulling in the Next.js server runtime.
 */

/**
 * Override (or delete via `undefined`) process.env entries for a single test
 * and return a restore function. Pair with the `restoreFns[]` pattern so
 * multiple overrides per test do not lose each other's restore state.
 */
export function mockEnv(overrides: Record<string, string | undefined>): () => void {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  return () => {
    for (const k of Object.keys(saved)) {
      const previous = saved[k];
      if (previous === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = previous;
      }
    }
  };
}
