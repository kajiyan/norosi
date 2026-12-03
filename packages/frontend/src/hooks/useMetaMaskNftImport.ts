import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import { logger } from '@/lib/logger';
import { isIPadDesktopUa, isMobileDevice } from '@/lib/platform/isMobileDevice';
import type { ActiveNftReference } from '@/lib/chain/activeNftReference';

/**
 * "Add to MetaMask" for the item page (desktop MetaMask extension only).
 *
 * `wallet_watchAsset` with `type: 'ERC721'` is a MetaMask-proprietary,
 * experimental extension (MIP-1) that ONLY the desktop extension implements —
 * MetaMask mobile rejects it on every path (in-app browser, WalletConnect,
 * SDK), and other wallets reject or mishandle it. So this hook:
 *
 * 1. Detects the extension via EIP-6963 announce events (best effort — see
 *    below) and never shows the affordance on mobile / iPadOS.
 * 2. Talks to the ANNOUNCED provider object directly with raw EIP-1193
 *    requests. viem/wagmi are deliberately bypassed: their `watchAsset`
 *    types are ERC20-only, and `useTargetChainSwitch` is NOT reusable here —
 *    it routes through the wagmi-connected connector (which may be
 *    WalletConnect/Rabby, and requires a connection at all), while this flow
 *    must target the MetaMask extension specifically and work with no dapp
 *    connection (`wallet_switchEthereumChain` / `wallet_watchAsset` are
 *    permissionless suggestion APIs with their own MetaMask popups).
 * 3. Aligns the extension's per-origin network first: MetaMask verifies
 *    `ownerOf` on the network selected FOR THIS ORIGIN (extension issue
 *    #40264), so the flow is eth_chainId → switch if needed → re-check →
 *    watchAsset, all on the same provider.
 *
 * EIP-6963 rdns is SELF-ATTESTED: a malicious extension can announce
 * `io.metamask` and cannot be told apart from the real one (per the EIP, rdns
 * must not be treated as a security guarantee). What the filter does deliver:
 * excluding honest non-MetaMask wallets (Rabby announces `io.rabby` even
 * though its injected provider impersonates `window.ethereum.isMetaMask`),
 * and never reading `window.ethereum` at all.
 */

/** Minimal EIP-1193 shape (repo has no global Window.ethereum decl; keep it local). */
interface Eip1193Provider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

interface Eip6963ProviderDetail {
  info: { uuid: string; rdns: string };
  provider: Eip1193Provider;
}

const METAMASK_RDNS = 'io.metamask';
const METAMASK_FLASK_RDNS = 'io.metamask.flask';

/** Operation labels for error classification + logging (never log raw errors). */
type MetaMaskImportOperation = 'chainId' | 'switchChain' | 'watchAsset';

/**
 * Runtime-validate an announce event's detail. Announce events are
 * dispatchable by any script, so nothing about their shape can be assumed:
 * missing/empty `uuid` (our dedup key), non-string `rdns`, or a non-callable
 * `provider.request` must all be ignored without throwing.
 */
function toProviderDetail(raw: unknown): Eip6963ProviderDetail | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const info = (raw as { info?: unknown }).info;
  if (typeof info !== 'object' || info === null) return null;
  const uuid = (info as { uuid?: unknown }).uuid;
  const rdns = (info as { rdns?: unknown }).rdns;
  if (typeof uuid !== 'string' || uuid.length === 0) return null;
  if (typeof rdns !== 'string') return null;
  const provider = (raw as { provider?: unknown }).provider;
  if (typeof provider !== 'object' || provider === null) return null;
  if (typeof (provider as { request?: unknown }).request !== 'function') return null;
  return { info: { uuid, rdns }, provider: provider as Eip1193Provider };
}

/** Hex quantity (e.g. '0x13882') → number, or null for anything malformed. */
function parseHexChainId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]+$/.test(raw)) return null;
  const value = parseInt(raw, 16);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Extract a finite numeric `code` from a raw EIP-1193 rejection. Direct
 * provider errors are plain `{ code, message }` objects (no viem wrapping
 * here), but walk the `cause` chain defensively with a seen-set, mirroring
 * `useTargetChainSwitch`'s `hasErrorName`.
 */
function getProviderErrorCode(err: unknown): number | undefined {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (typeof cur === 'object' && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'number' && Number.isFinite(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Extract a string `message` (walking `cause`), or '' when none exists. */
function getProviderErrorMessage(err: unknown): string {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (typeof cur === 'object' && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const message = (cur as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
    cur = (cur as { cause?: unknown }).cause;
  }
  return '';
}

const MANUAL_FALLBACK =
  'Could not add the NFT to MetaMask. You can import it manually with the contract address and token ID below.';

export interface UseMetaMaskNftImportResult {
  /**
   * False on SSR / first render; true only after a desktop (non-mobile,
   * non-iPadOS) client announced a MetaMask-rdns EIP-6963 provider AND a
   * verified reference exists. Render nothing until true — the server render
   * always matches (button absent), so no hydration mismatch.
   */
  isAvailable: boolean;
  isAdding: boolean;
  /**
   * eth_chainId → (wallet_switchEthereumChain + re-check if needed) →
   * wallet_watchAsset(ERC721). All outcomes surface as toasts; no-op when
   * unavailable or already in flight.
   */
  addNft: () => Promise<void>;
}

export function useMetaMaskNftImport(
  reference: ActiveNftReference | null,
): UseMetaMaskNftImportResult {
  const { addToast } = useToast();
  const [providerDetail, setProviderDetail] = useState<Eip6963ProviderDetail | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const isAddingRef = useRef(false);
  const mountedRef = useRef(true);
  // Epoch invalidates an in-flight run on unmount AND on reference change —
  // aborting stale toasts and the run's REMAINING wallet requests (the old
  // NFT must not keep prompting switch/watchAsset after navigation). It also
  // serves as the flight-ownership token: the reference-change effect releases
  // the lock/loading at bump time (an ignored MetaMask popup never settles, so
  // the stale run's `finally` may never fire), and the epoch-guarded `finally`
  // keeps that stale run from clobbering a newer run's flight later.
  const runEpochRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runEpochRef.current += 1;
    };
  }, []);

  const referenceKey = reference
    ? `${reference.chainId}:${reference.contractAddress}:${reference.tokenId}`
    : null;
  useEffect(() => {
    runEpochRef.current += 1;
    // Release the stale run's flight state IMMEDIATELY: its MetaMask promise
    // may NEVER settle (an ignored popup stays pending indefinitely), and
    // waiting for its `finally` would leave the new token's button locked in
    // a permanent loading state. The stale run's own `finally` is epoch-guarded
    // so it cannot clobber whatever run owns the flight after this reset.
    isAddingRef.current = false;
    // Deliberate setState-in-effect: fires once per navigation, and resetting
    // to `false` when already false bails out without a render.
    setIsAdding(false);
  }, [referenceKey]);

  useEffect(() => {
    // Mobile exclusion runs BEFORE discovery: MetaMask mobile's in-app browser
    // announces EIP-6963 with rdns io.metamask, but its wallet_watchAsset
    // handler rejects every non-ERC20 type. iPadOS defaults to a desktop UA,
    // so it needs its own check.
    if (isMobileDevice() || isIPadDesktopUa()) return;

    const seenUuids = new Set<string>();
    const onAnnounce = (event: Event) => {
      const detail = toProviderDetail((event as CustomEvent<unknown>).detail);
      if (!detail) return;
      if (detail.info.rdns !== METAMASK_RDNS && detail.info.rdns !== METAMASK_FLASK_RDNS) return;
      if (seenUuids.has(detail.info.uuid)) return; // re-announced uuid → keep the first
      seenUuids.add(detail.info.uuid);
      // Stable + Flask both installed: prefer stable, whichever arrives first.
      setProviderDetail((prev) => (prev && prev.info.rdns === METAMASK_RDNS ? prev : detail));
    };

    window.addEventListener('eip6963:announceProvider', onAnnounce);
    // Wallets re-announce synchronously in response to this request; the
    // listener also stays mounted for the page lifetime so a late-injecting
    // extension still flips the button on (hidden-until-detected, so late
    // appearance is additive — never a flicker-off).
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce);
  }, []);

  const addNft = useCallback(async () => {
    const detail = providerDetail;
    const ref = reference;
    if (!detail || !ref || isAddingRef.current) return;
    // Single-flight per instance (only one instance mounts on the item page —
    // unlike useTargetChainSwitch there is no cross-instance UI to sync, so no
    // module-level flight state).
    isAddingRef.current = true;
    setIsAdding(true);
    const epoch = runEpochRef.current;
    const alive = () => mountedRef.current && epoch === runEpochRef.current;
    let operation: MetaMaskImportOperation = 'chainId';
    try {
      const rawChainId = await detail.provider.request({ method: 'eth_chainId' });
      if (!alive()) return;
      const currentChainId = parseHexChainId(rawChainId);
      if (currentChainId === null) {
        logger.warn('METAMASK_IMPORT', operation, { malformedChainId: true });
        addToast({ type: 'error', message: MANUAL_FALLBACK });
        return;
      }

      if (currentChainId !== ref.chainId) {
        operation = 'switchChain';
        await detail.provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: ref.hexChainId }],
        });
        if (!alive()) return;

        // Re-check on the SAME provider: watchAsset's ownership check runs on
        // the origin's selected network, and a resolved switch is not proof it
        // landed (extension #40264) — never proceed on a stale network.
        operation = 'chainId';
        const rawRecheck = await detail.provider.request({ method: 'eth_chainId' });
        if (!alive()) return;
        if (parseHexChainId(rawRecheck) !== ref.chainId) {
          addToast({
            type: 'warning',
            message: `The network switch has not completed. Make sure MetaMask is on ${ref.chainLabel}, then try again.`,
          });
          return;
        }
      }

      operation = 'watchAsset';
      const result = await detail.provider.request({
        method: 'wallet_watchAsset',
        // watchAsset takes an OBJECT params (EIP-747 / MetaMask quirk) while
        // wallet_switchEthereumChain above takes an ARRAY. `tokenId` MUST be
        // the canonical decimal string — MetaMask rejects hex and non-string,
        // and NOROSI's 21-digit ids exceed Number.MAX_SAFE_INTEGER.
        params: { type: 'ERC721', options: { address: ref.contractAddress, tokenId: ref.tokenId } },
      });
      if (!alive()) return;
      if (result === true) {
        addToast({ type: 'success', message: 'NFT added to MetaMask.' });
      }
      // `false` means MetaMask's UI resolved without adding — treat as a quiet
      // decline, never as success.
    } catch (err) {
      if (!alive()) return;
      const code = getProviderErrorCode(err);
      if (code === 4001) return; // user declined the popup — silent

      if (operation === 'switchChain' && code === 4902) {
        addToast({
          type: 'warning',
          message: `Add the ${ref.chainLabel} network to MetaMask first, then try again.`,
        });
        return;
      }
      if (operation === 'switchChain' && code === -32002) {
        // Pending-request semantics on the switch path only; on watchAsset,
        // -32002 means "unable to verify ownership" instead (per MetaMask docs).
        addToast({
          type: 'info',
          message: 'MetaMask is already showing a request — open the extension to continue.',
        });
        return;
      }
      if (operation === 'watchAsset' && code === -32000) {
        if (getProviderErrorMessage(err).toLowerCase().includes('not owned')) {
          addToast({
            type: 'warning',
            message:
              'MetaMask can only import NFTs owned by its selected account. Switch accounts in MetaMask and try again.',
          });
          return;
        }
      }
      if (operation === 'watchAsset' && code === -32002) {
        addToast({
          type: 'warning',
          message: `MetaMask could not verify ownership. Check that it is on ${ref.chainLabel} and try again.`,
        });
        return;
      }

      // 4100 / 4200 / -32602 / anything else: point at the copy rows below.
      // Log only the operation + code — never the raw error, provider, or ids.
      logger.warn('METAMASK_IMPORT', operation, { code });
      addToast({ type: 'error', message: MANUAL_FALLBACK });
    } finally {
      // Only the run that still OWNS the flight clears it (epoch acts as the
      // run token): a reference swap already released the flight synchronously
      // — and may have handed it to a newer run — so a stale run settling late
      // must not clobber that newer run's lock/loading. Loading can never
      // stick: every epoch bump (swap/unmount) resets it at bump time.
      if (epoch === runEpochRef.current) {
        isAddingRef.current = false;
        if (mountedRef.current) setIsAdding(false);
      }
    }
  }, [providerDetail, reference, addToast]);

  return {
    isAvailable: providerDetail !== null && reference !== null,
    isAdding,
    addNft,
  };
}
