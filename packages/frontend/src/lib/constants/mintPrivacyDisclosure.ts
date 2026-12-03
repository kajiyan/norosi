/**
 * Privacy disclosure copy for the mint/light/relay dialogs (Issue #61 / #312 / #156).
 *
 * Disclosed at the point of personal-data collection per GDPR Art. 13. The wording is
 * conditional on the actual data-retention story of the submit path:
 * - on-chain  → location + message + wallet address published on Polygon and not
 *   removable. Kept to what the person would not expect; the full list (token-ID
 *   coordinates, beacon connections, no changes) is in the Privacy Policy;
 * - off-chain → coordinates + message + connection stored as a temporary beacon
 *   (ephemeral, 24h TTL — see SIGNAL_TTL_SECONDS).
 *
 * The dialogs render the translated copy from Mint.privacy.onchain / .offchain, with the
 * "Read the Privacy Policy" link (restored in #156) inside the same message. These
 * constants stay the English source: the dialog tests assert the rendered en paragraph
 * contains them, so the catalog cannot drift. Previously the strings were copy-pasted
 * inline and diverged, so the relay dialog showed "on-chain" even on the off-chain
 * "Light to Relay" path (#312).
 *
 * Note "on-chain" ≠ "wallet connected": an off-chain relay can fire with a connected wallet
 * (a signal-parent in range posts an ephemeral signal). The dialogs pick the copy from the
 * resolved path, not the wallet state.
 */
export const PRIVACY_DISCLOSURE_ONCHAIN =
  "When you mint, your location, message, and wallet address are published on the Polygon blockchain and can't be removed.";

export const PRIVACY_DISCLOSURE_OFFCHAIN =
  'When you light a temporary beacon, NOROSI stores the coordinates, message, and any connection you create to another beacon off-chain. The beacon is visible to anyone on the map and automatically stops appearing within 24 hours.';
