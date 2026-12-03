/**
 * Minimal module-level store for `useSyncExternalStore`: ONE value shared by every hook
 * instance and every caller (the single-flight lock of useTargetChainSwitch, the MetaMask
 * deep-link handoff). The methods are closures, so they can be passed around unbound.
 */
export function createExternalStore<T>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: (): T => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: T): void {
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    /** @internal Test-only: back to the initial value with no subscribers. */
    reset(): void {
      state = initial;
      listeners.clear();
    },
  };
}
