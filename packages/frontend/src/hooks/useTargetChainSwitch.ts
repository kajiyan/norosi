import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useConfig, useSwitchChain } from 'wagmi';
import type { Config } from 'wagmi';
import { getAccount } from '@wagmi/core';
import { BaseError } from 'viem';
import { getChainId } from '@/lib/chain/chainUtils';
import { createExternalStore } from '@/lib/externalStore';
import {
  beginMetaMaskRequest,
  dismissMetaMaskHandoff,
  retryMetaMaskHandoff,
} from '@/lib/wallet/metaMaskHandoff';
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
  /**
   * Longest a switch request may hold the shared lock without the wallet answering or the
   * connection reaching the target (a mobile deep link the browser dropped and the user
   * never completed). Past it the lock opens with a "switch in your wallet" hint; the UI
   * still flips by itself whenever the wallet does switch later.
   */
  WAIT_CEILING_MS: 60_000,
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
const switchFlight = createExternalStore(false);

/**
 * The one wallet request in flight for the app chain, kept across the ceiling: a tap after
 * the ceiling waits on the SAME pending request (and brings the wallet forward again)
 * instead of stacking a second prompt in the wallet.
 */
interface SwitchRequest {
  target: number;
  promise: Promise<unknown>;
  pending: boolean;
  /** MetaMask handoff token (beginMetaMaskRequest): the card for this request is ours to clear. */
  handoff: number;
}
let inflight: SwitchRequest | null = null;

/** @internal Test-only: clear the shared flight state between tests. */
export function __resetSwitchFlightForTests(): void {
  switchFlight.reset();
  inflight = null;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Did the wagmi CONNECTION reach `target` within `windowMs` (polling every POLL_MS while
 * `alive()` holds)? Reads `getAccount(config).chainId` — the same source all wrong-network
 * UI gates read (header `chain.unsupported`, mint submit guard) — so "reached" and "UI
 * recovered" are the same fact. (Never use `getChainId(config)`: that is the app-level
 * `state.chainId`, a CONSTANT equal to the target under this app's single-chain-per-stage
 * config, so comparing it to the target is a tautology.) An infinite window polls until
 * `alive()` turns false. ponytail: 250 ms poll; watchAccount(config) if it ever matters.
 */
async function reachedTarget(
  config: Config,
  target: number,
  alive: () => boolean,
  windowMs: number = TARGET_CHAIN_SWITCH_TIMING.REVERIFY_MS,
): Promise<boolean> {
  const { POLL_MS } = TARGET_CHAIN_SWITCH_TIMING;
  for (let waited = 0; waited < windowMs; waited += POLL_MS) {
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
  const t = useTranslations('Shell.network');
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
    if (switchFlight.getSnapshot()) return;
    const target = getChainId();
    // A stale wrong-network UI (a chainChanged still propagating): nothing to request, and
    // a request now would only stack a second prompt in the wallet.
    if (getAccount(config).chainId === target) return;
    switchFlight.set(true);
    const epoch = ++runEpochRef.current;
    const alive = () => mountedRef.current && epoch === runEpochRef.current;
    let ceilingTimer: ReturnType<typeof setTimeout> | undefined;
    let request: SwitchRequest | null = null;
    try {
      request = inflight && inflight.target === target && inflight.pending ? inflight : null;
      if (request) {
        // Re-tap while the wallet still owes an answer (a dropped mobile deep link): this
        // tap is the gesture the browser wanted, so bring the wallet forward again — for
        // THIS request, not whichever card is in front.
        retryMetaMaskHandoff(request.handoff);
      } else {
        const handoff = beginMetaMaskRequest();
        const next: SwitchRequest = {
          target,
          promise: switchChainAsync({ chainId: target }),
          pending: true,
          handoff,
        };
        const settle = () => {
          next.pending = false;
          if (inflight === next) inflight = null;
        };
        next.promise.then(settle, settle);
        inflight = request = next;
      }
      const switched = request.promise;
      // A dropped mobile deep link can leave the SDK's answer pending forever, whether or
      // not the wallet switched. So the wait ends on whichever comes first: the answer, the
      // connection reaching the target, or the ceiling. Promise.race keeps a handler on
      // `switched`, so an answer arriving later is inert here (a later tap waits on it
      // again and classifies it). The poll stops when the wait does; it deliberately does
      // not stop on unmount — the request, and the shared lock, outlive the instance.
      let waiting = true;
      const stopWaiting = () => {
        waiting = false;
      };
      switched.then(stopWaiting, stopWaiting);
      const outcome = await Promise.race([
        switched.then(() => 'answered' as const),
        // Infinite window: ends only on the target, or once `waiting` is off — by then the
        // race has already settled.
        reachedTarget(config, target, () => waiting, Number.POSITIVE_INFINITY).then(
          () => 'reached' as const,
        ),
        new Promise<'ceiling'>((resolve) => {
          ceilingTimer = setTimeout(
            () => resolve('ceiling'),
            TARGET_CHAIN_SWITCH_TIMING.WAIT_CEILING_MS,
          );
        }),
      ]);
      if (outcome === 'ceiling') {
        stopWaiting();
        if (alive()) addToast({ type: 'warning', message: t('switchInWallet') });
      } else {
        // 'answered' / 'reached' ⇒ the connection chain is the target; UI flips itself. The
        // request is over for us even while the SDK's answer is still to come: a later tap
        // (the wallet moved off the target again) must issue a NEW request, and the card
        // for this one is done.
        if (inflight === request) inflight = null;
        dismissMetaMaskHandoff(request.handoff);
      }
    } catch (err) {
      if (request) dismissMetaMaskHandoff(request.handoff); // answered, with a rejection
      if (hasErrorName(err, 'SwitchChainNotSupportedError')) {
        if (alive()) addToast({ type: 'warning', message: t('switchInWallet') });
        return;
      }
      if (hasErrorName(err, 'UserRejectedRequestError')) return; // user declined — silent

      // Reject-but-succeed guard: the connector's ~1s post-add confirmation can
      // time out on a slow device even though the wallet switched. Only surface
      // an error if the connection genuinely did not reach the target.
      if (await reachedTarget(config, target, alive)) return;
      if (!alive()) return;
      addToast({ type: 'error', message: t('switchFailed') });
    } finally {
      clearTimeout(ceilingTimer);
      switchFlight.set(false);
    }
  }, [config, switchChainAsync, addToast, t]);

  return { onSwitchNetwork, isSwitching };
}
