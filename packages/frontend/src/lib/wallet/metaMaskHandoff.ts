/**
 * MetaMask SDK deep-link handoff for mobile browsers (RainbowKit's `metaMaskWallet` lane).
 *
 * On a phone without the extension, wagmi's MetaMask SDK connector brings the MetaMask
 * app forward for every request that needs approval (eth_requestAccounts, personal_sign,
 * wallet_switchEthereumChain / wallet_addEthereumChain, eth_sendTransaction) by navigating
 * the page to `metamask://connect?...`. Requests fired after an await — the connect-time
 * chain switch, the SIWE signature after the nonce fetch, the mint transaction after the
 * signature API and the simulation — can lack user activation: Android Chrome then only
 * shows "Continue to MetaMask?" (or blocks past 15 s from the last gesture), iOS Safari
 * shows a confirm sheet, and in-app WKWebViews drop the launch. The request itself is
 * already queued in MetaMask through the relay, so bringing the app forward from a user
 * tap resolves it.
 *
 * `openMetaMaskDeeplink` is assigned to `metaMaskWallet.openDeeplink` (lib/wagmi.ts), which
 * RainbowKit 2.2.10+ forwards to the SDK as `preferredOpenLink`: the SDK then calls it
 * instead of navigating itself. It navigates exactly like the SDK and watches the page: if
 * the document is still visible after HINT_DELAY_MS, MetaMaskHandoffCard shows "approve in
 * MetaMask" with a button that opens the app from a user tap. The card never claims the
 * launch failed — the page cannot tell iOS Safari's "Open in MetaMask?" sheet (page still
 * visible, launch fine) from a launch Android Chrome dropped — it states what is true in
 * every case: the wallet holds a request. Desktop (extension / the WalletConnect QR) and
 * MetaMask's in-app browser (injected provider) never call it.
 *
 * Ownership: the card lives as long as its request. An owner calls `beginMetaMaskRequest()`
 * right before asking the wallet; the launch the SDK performs next is tagged with that
 * token, and `dismissMetaMaskHandoff(token)` from the owner (AuthProvider for the SIWE
 * signature, useNorosi for the transaction, useTargetChainSwitch for the chain switch)
 * clears only its own card — never a newer request's. Untagged dismissals (the user's
 * Close, a successful connect, a mint recovered without the wallet's answer) clear
 * whatever is current. Entries are kept per token: a request superseded by a newer one
 * gets its card back once the newer owner dismisses its own. Page hides are deliberately
 * not a signal: locking the phone or
 * switching apps says nothing about MetaMask, and the request is still waiting on return.
 *
 * Nothing touches window/document at module scope, so importing it on the server is inert.
 */

import { createExternalStore } from '@/lib/externalStore';

export const METAMASK_HANDOFF_TIMING = {
  /**
   * How long the page may stay visible after the navigation before the "approve in MetaMask"
   * hint is shown. Long enough for the user to answer iOS Safari's "Open in MetaMask?" sheet
   * (the page stays visible under it), short enough that a launch Android Chrome dropped
   * without a trace is not a long wait.
   */
  HINT_DELAY_MS: 2_500,
} as const;

export interface MetaMaskHandoff {
  /** The `metamask://` link the SDK asked to open; the card's button re-fires it (minus `rpc`). */
  link: string;
  /** True once the page stayed visible past HINT_DELAY_MS: the card is shown. */
  shown: boolean;
  /** Token of the owner request this launch belongs to (`beginMetaMaskRequest`), 0 if none. */
  request: number;
  /** The user closed the card; the entry stays so a later retry for this request can bring it back. */
  hidden: boolean;
}

/**
 * One entry per request token, in insertion order (= recency). The published snapshot is the
 * most recent entry, so a request superseded by a newer one (a parked SIWE signature while a
 * chain switch runs) gets its card back once the newer owner dismisses its own.
 */
const entries = new Map<number, MetaMaskHandoff>();
const hintTimers = new Map<number, ReturnType<typeof setTimeout>>();
const handoff = createExternalStore<MetaMaskHandoff | null>(null);
let lastRequest = 0;
/** Token the next SDK launch is attributed to: the most recent `beginMetaMaskRequest()`. */
let expecting = 0;

function publish(): void {
  let latest: MetaMaskHandoff | null = null;
  for (const entry of entries.values()) latest = entry;
  handoff.set(latest);
}

function clearHintTimer(request: number): void {
  const timer = hintTimers.get(request);
  if (timer !== undefined) {
    clearTimeout(timer);
    hintTimers.delete(request);
  }
}

function navigate(link: string): void {
  // The same navigation the SDK performs itself with useDeeplink=true (wagmi's default),
  // guarded like the SDK's own openDeeplink: a throwing assignment (sandboxed or unusual
  // WebViews) must not reject the SDK request that already travelled over the relay.
  try {
    window.location.href = link;
  } catch {
    // The handoff below still offers the retry tap.
  }
}

function launch(link: string, shown: boolean, request: number): void {
  clearHintTimer(request);
  navigate(link);
  entries.delete(request); // re-inserted below as the most recent, or gone
  if (document.visibilityState === 'hidden') {
    // Dispatched while the wallet (or another app) is in front, e.g. the SDK answering a
    // socket message while the user is still in MetaMask. MetaMask already has the request
    // over the relay; a hint timer here would only surface a stale card on return.
    publish();
    return;
  }
  entries.set(request, { link, shown, request, hidden: false });
  publish();
  hintTimers.set(
    request,
    setTimeout(() => {
      hintTimers.delete(request);
      // Hidden by now ⇒ MetaMask took over; the owner dismisses once it answers.
      const entry = entries.get(request);
      if (document.visibilityState !== 'hidden' && entry) {
        entries.set(request, { ...entry, shown: true });
        publish();
      }
    }, METAMASK_HANDOFF_TIMING.HINT_DELAY_MS),
  );
}

/**
 * Called by a request's owner right before asking the wallet. Returns the token that the
 * SDK's next launch is attributed to; pass it to `dismissMetaMaskHandoff` when the wallet
 * answers so only this request's card goes away.
 */
export function beginMetaMaskRequest(): number {
  expecting = ++lastRequest;
  return expecting;
}

/** SDK `preferredOpenLink` hook (`metaMaskWallet.openDeeplink`). Every new launch restarts the hint timer. */
export function openMetaMaskDeeplink(link: string): void {
  launch(link, false, expecting);
}

/**
 * `metamask://connect?channelId=…&comm=socket…&scheme=…&rpc=<encrypted request>` without the
 * `rpc` payload. Newer MetaMask versions ("deeplink protocol") receive the request both over
 * the relay socket and inside the link, so the retry must bring the app forward WITHOUT
 * delivering the request a second time: a second eth_sendTransaction prompt would be a
 * second mint attempt.
 */
export function withoutRpcPayload(link: string): string {
  return link.replace(/&rpc=[^&]*/, '');
}

/**
 * Open the app again from a user tap: the card's button (current entry), or a re-tap on a
 * request's own control / a re-submit that reuses a parked request (`request` token — that
 * entry, even if a newer request's card is in front, and even if the user had closed it).
 */
export function retryMetaMaskHandoff(request?: number): void {
  const entry = request === undefined ? handoff.getSnapshot() : entries.get(request);
  if (entry) launch(withoutRpcPayload(entry.link), true, entry.request);
}

/** The user closed the card: hide it, but keep the entry so a retry for its request can bring it back. */
export function hideMetaMaskHandoff(): void {
  const current = handoff.getSnapshot();
  if (!current) return;
  entries.set(current.request, { ...current, hidden: true });
  publish();
}

/**
 * The request is over: with a `request` token (an owner reporting its own request) only the
 * entry launched for that request goes; without one (a connect that succeeded, a mint
 * recovered without the wallet's answer) whatever is current goes.
 */
export function dismissMetaMaskHandoff(request?: number): void {
  const target = request ?? handoff.getSnapshot()?.request;
  if (target === undefined) return;
  clearHintTimer(target);
  entries.delete(target);
  publish();
}

export const subscribeMetaMaskHandoff = handoff.subscribe;
export const getMetaMaskHandoffSnapshot = handoff.getSnapshot;

/** @internal Test-only: clear the store between tests. */
export function __resetMetaMaskHandoffForTests(): void {
  for (const request of [...hintTimers.keys()]) clearHintTimer(request);
  entries.clear();
  handoff.reset();
  lastRequest = 0;
  expecting = 0;
}
