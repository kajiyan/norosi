import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useConfig, useSwitchChain } from 'wagmi';
import type { Config } from 'wagmi';
import { getAccount } from '@wagmi/core';
import { BaseError } from 'viem';
import { getChainId } from '@/lib/chain/chainUtils';
import { useToast } from '@/components/ui/Toast';

/**
 * Walk an error and its `cause` chain, returning true if any layer's `name`
 * matches. wagmi/viem wrap connector errors (e.g. a UserRejectedRequestError
 * nested inside a SwitchChainError.cause), and `instanceof` is unreliable
 * across duplicate viem instances — so we classify by `name`, recursively.
 */
function hasErrorName(err: unknown, name: string): boolean {
  if (err instanceof BaseError) {
    return err.walk((e) => (e as { name?: string })?.name === name) != null;
  }
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    if ((cur as { name?: string }).name === name) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Post-rejection re-check window (exported for tests). The add-network RPC fix
 * in wagmi.ts makes the happy path RESOLVE cleanly, so a rejection now means a
 * genuine failure — EXCEPT the MetaMask SDK connector's ~1s `waitForChainIdToSync`
 * can time out (and reject) on a slow device even though the wallet actually
 * switched. A short re-check of the connection chain absorbs exactly that,
 * without the elaborate visibility/round-trip machinery the old (mis-diagnosed)
 * version carried.
 */
export const TARGET_CHAIN_SWITCH_TIMING = {
  REVERIFY_MS: 2_000,
  POLL_MS: 250,
} as const;

/**
 * Module-level single-flight state, shared by EVERY hook instance. The header
 * and the mint/relay modals each mount their own instance; sharing both the
 * lock AND the busy flag across instances (a) prevents a second concurrent
 * wallet round-trip and (b) renders every other "Switch network" affordance as
 * disabled/loading while one is in flight — otherwise the other button looks
 * usable but its tap would be silently swallowed by the lock (Codex review on
 * f30aab4). Exposed to React via useSyncExternalStore.
 */
const switchFlight = {
  active: false,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void): () => void {
    switchFlight.listeners.add(listener);
    return () => switchFlight.listeners.delete(listener);
  },
  getSnapshot(): boolean {
    return switchFlight.active;
  },
  set(active: boolean): void {
    if (switchFlight.active === active) return;
    switchFlight.active = active;
    for (const listener of [...switchFlight.listeners]) listener();
  },
};

/** @internal Test-only: clear the shared flight state between tests. */
export function __resetSwitchFlightForTests(): void {
  switchFlight.active = false;
  switchFlight.listeners.clear();
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Did the wagmi CONNECTION reach `target` within the re-check window? Reads
 * `getAccount(config).chainId` — the same source all wrong-network UI gates read
 * (header `chain.unsupported`, mint submit guard) — so "reached" and "UI
 * recovered" are the same fact. (Never use `getChainId(config)`: that is the
 * app-level `state.chainId`, a CONSTANT equal to the target under this app's
 * single-chain-per-stage config, so comparing it to the target is a tautology.)
 */
async function reachedTarget(
  config: Config,
  target: number,
  alive: () => boolean,
): Promise<boolean> {
  const { REVERIFY_MS, POLL_MS } = TARGET_CHAIN_SWITCH_TIMING;
  for (let waited = 0; waited < REVERIFY_MS; waited += POLL_MS) {
    if (!alive()) return false;
    if (getAccount(config).chainId === target) return true;
    await delay(POLL_MS);
  }
  return alive() && getAccount(config).chainId === target;
}

export interface UseTargetChainSwitchResult {
  /** Request the wallet to switch to the app's target chain (single-flight). */
  onSwitchNetwork: () => Promise<void>;
  /**
   * True while a switch request runs — SHARED across all hook instances (header +
   * mint/relay modals), so every entry point disables while any one is in flight.
   */
  isSwitching: boolean;
}

/**
 * Shared wrong-network recovery for the header button + mint/relay submit
 * button. The app ships exactly one chain per deployment (Amoy on staging,
 * Polygon on production), so there is nothing to "select" — recovery is a
 * single action: switch the connected wallet to `getChainId()`.
 *
 * The real #328 failure was NOT a UI desync but the add-network RPC: switching
 * to a chain the wallet lacks (e.g. Amoy) issues `wallet_addEthereumChain`, and
 * the viem-default public Amoy RPC failed MetaMask's validation, so the whole
 * switch rejected with 4902 and the wallet stayed put. That is fixed at the
 * source in wagmi.ts (the configured chain carries a reliable `default.http[0]`),
 * so `switchChainAsync` now RESOLVES cleanly and the connection chain syncs on
 * its own. This hook therefore stays thin: fire the switch, classify errors, and
 * only briefly re-check the connection to absorb the connector's ~1s
 * confirmation timing before surfacing a real failure. Errors go to the Toast —
 * NOT the MintErrorDialog (no mint was attempted).
 */
export function useTargetChainSwitch(): UseTargetChainSwitchResult {
  const config = useConfig();
  const { switchChainAsync } = useSwitchChain();
  const { addToast } = useToast();
  const isSwitching = useSyncExternalStore(
    switchFlight.subscribe,
    switchFlight.getSnapshot,
    () => false,
  );

  // Epoch invalidates the in-flight re-check on unmount (modals mount/unmount).
  const runEpochRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runEpochRef.current += 1;
    };
  }, []);

  const onSwitchNetwork = useCallback(async () => {
    if (switchFlight.active) return;
    switchFlight.set(true);
    const epoch = ++runEpochRef.current;
    const alive = () => mountedRef.current && epoch === runEpochRef.current;
    const target = getChainId();
    try {
      await switchChainAsync({ chainId: target });
      // Resolved ⇒ the connector has synced the connection chain; UI flips itself.
    } catch (err) {
      if (hasErrorName(err, 'SwitchChainNotSupportedError')) {
        if (alive()) addToast({ type: 'warning', message: 'Switch networks in your wallet.' });
        return;
      }
      if (hasErrorName(err, 'UserRejectedRequestError')) return; // user declined — silent

      // Reject-but-succeed guard: the connector's ~1s post-add confirmation can
      // time out on a slow device even though the wallet switched. Only surface
      // an error if the connection genuinely did not reach the target.
      if (await reachedTarget(config, target, alive)) return;
      if (!alive()) return;
      addToast({
        type: 'error',
        message: 'Could not switch networks. Switch networks in your wallet and try again.',
      });
    } finally {
      switchFlight.set(false);
    }
  }, [config, switchChainAsync, addToast]);

  return { onSwitchNetwork, isSwitching };
}
