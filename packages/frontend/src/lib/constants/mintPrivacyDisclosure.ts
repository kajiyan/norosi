/**
 * Privacy disclosure copy for the mint/light/relay dialogs (Issue #61 / #312 / #156).
 *
 * Disclosed at the point of personal-data collection per GDPR Art. 13. The wording is
 * conditional on the actual data-retention story of the submit path:
 * - on-chain  → recipient wallet address + coordinates (encoded in the token ID) +
 *   message + beacon connection recorded permanently on Polygon (immutable/public);
 * - off-chain → coordinates + message + connection stored as a temporary beacon
 *   (ephemeral, 24h TTL — see SIGNAL_TTL_SECONDS).
 *
 * Single source of truth: both MintDialogContent and RelayMintDialogContent render
 * `mintPrivacyDisclosure(...)`. Previously the strings were copy-pasted inline and diverged,
 * so the relay dialog showed "on-chain" even on the off-chain "Light to Relay" path (#312).
 *
 * Note "on-chain" ≠ "wallet connected": an off-chain relay can fire with a connected wallet
 * (a signal-parent in range posts an ephemeral signal). Callers pass the resolved path, not
 * the wallet state.
 *
 * Each component appends the "Read the Privacy Policy" link (restored in #156)
 * after this sentence, inside the same disclosure paragraph.
 */
export const PRIVACY_DISCLOSURE_ONCHAIN =
  'When you mint, the recipient wallet address, coordinates encoded in the token ID, message, and any connection you create to another beacon are recorded permanently on the Polygon blockchain.';

export const PRIVACY_DISCLOSURE_OFFCHAIN =
  'When you light a temporary beacon, NOROSI stores the coordinates, message, and any connection you create to another beacon off-chain. The beacon expires within 24 hours.';

export const mintPrivacyDisclosure = (isOnChain: boolean): string =>
  isOnChain ? PRIVACY_DISCLOSURE_ONCHAIN : PRIVACY_DISCLOSURE_OFFCHAIN;
