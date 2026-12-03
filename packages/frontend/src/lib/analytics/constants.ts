/**
 * NOROSI Analytics Event Names & Parameter Keys
 *
 * All event names follow GA4 snake_case convention.
 * Max 40 characters per event name.
 */

export const EVENTS = {
  // Tier 1: Core Actions
  PAGE_VIEW: 'page_view',
  WALLET_CONNECTED: 'wallet_connected',
  WALLET_DISCONNECTED: 'wallet_disconnected',
  MINT_DIALOG_OPENED: 'mint_dialog_opened',
  MINT_SUBMITTED: 'mint_submitted',
  MINT_CONFIRMED: 'mint_confirmed',
  MINT_ERROR: 'mint_error',
  SIGNAL_POSTED: 'signal_posted',
  MINT_BLOCKED_AR_POPUP: 'mint_blocked_ar_popup',

  // Tier 2: Engagement
  DETAIL_VIEW: 'detail_view',
  MAP_VIEW: 'map_view',
  AR_VIEW: 'ar_view',
  NETWORK_VIEW: 'network_view',
  SUBMIT_LATENCY: 'submit_latency',
  REF_CHOICE: 'ref_choice',
  VIEW_MODE_CHANGED: 'view_mode_changed',
  NFT_SELECTED_ON_MAP: 'nft_selected_on_map',

  // Tier 3: System
  MAP_ERROR: 'map_error',
  AUTH_FAILED: 'auth_failed',

  // Internal
  NOROSI_CONFIG: 'norosi_config',
  USER_STATE_UPDATE: 'user_state_update',
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

// Compile-time check: EventName (EVENTS values) must exactly match NorosiEventMap keys.
// If they diverge, one of these will fail with a TS constraint error.
import type { NorosiEventMap } from './types';
type Assert<T extends true> = T;
export type EventsCoverMap = Assert<keyof NorosiEventMap extends EventName ? true : false>;
export type MapCoversEvents = Assert<EventName extends keyof NorosiEventMap ? true : false>;
