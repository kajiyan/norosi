/**
 * NOROSI Analytics Event Type Definitions
 *
 * All GA4 custom events and their parameter types.
 * This is the single source of truth for event schemas.
 */

// ---------- Tier 1: Core Actions ----------

export interface PageViewParams {
  page_path: string;
  page_title: string;
  participant_id?: string;
}

export interface WalletConnectedParams {
  wallet_type: string;
  chain_id: number;
  network: string;
}

export interface WalletDisconnectedParams {
  chain_id?: number;
}

export type MintType = 'new' | 'relay' | 'signal';

export interface MintDialogOpenedParams {
  mint_type: MintType;
  has_parent_ref: boolean;
}

export interface MintSubmittedParams {
  mint_type: MintType;
  color_index: number;
  has_reference: boolean;
  ref_choice_type?: 'participant' | 'seed';
}

export interface MintConfirmedParams {
  mint_type: MintType;
  token_id: string;
  tx_hash: string;
  mint_latency_sec: number;
  color_index: number;
  tree_id: string;
  generation: number;
}

export interface MintErrorParams {
  error_type: string;
  error_message: string;
  mint_type: MintType;
}

export interface SignalPostedParams {
  has_parent: boolean;
  parent_type: 'nft' | 'signal' | null;
}

export interface MintBlockedArPopupParams {
  flow: 'new' | 'relay';
  connector_id_live: string | null;
  connector_id_hint: string | null;
  is_connected: boolean;
}

// ---------- Tier 2: Engagement Tracking ----------

export interface DetailViewParams {
  token_id: string;
  duration_sec: number;
  tree_id: string;
}

export interface MapViewParams {
  duration_sec: number;
  viewport_zoom: number;
}

export interface ArViewParams {
  duration_sec: number;
}

export interface NetworkViewParams {
  tree_id: string;
  duration_sec: number;
  total_tokens: number;
}

export interface SubmitLatencyParams {
  duration_sec: number;
  mint_type: MintType;
}

export interface RefChoiceParams {
  ref_type: 'participant' | 'seed';
  ref_token_id: string;
}

export interface ViewModeChangedParams {
  from_mode: 'map' | 'ar';
  to_mode: 'map' | 'ar';
  // Which AR engine this build runs ('8thwall' = /ar8, 'onnx' = /ar). Optional
  // and attached at the replay sites; the mode value domain stays 'map'|'ar'
  // (the engine is an attribute of the transition, not a third mode). GA4:
  // needs the event-scoped custom dimension + container-spec param before it
  // shows up as a dimension (BigQuery captures it regardless).
  ar_engine?: 'onnx' | '8thwall';
}

export interface NftSelectedOnMapParams {
  token_id: string;
  tree_id: string;
}

// ---------- Tier 3: System / Diagnostic ----------

export interface MapErrorParams {
  component: string;
  error_message: string;
  error_id: string;
}

export interface AuthFailedParams {
  step: 'siwe' | 'jwt';
}

// ---------- Internal ----------

export interface NorosiConfigParams {
  app_version: string;
  environment: string;
  chain_id: number;
  network: string;
  contract_address: string;
  participant_id?: string;
  experiment_condition?: string;
}

export interface UserStateUpdateParams {
  wallet_connected: boolean;
  wallet_address_hash?: string;
}

// ---------- Event Map ----------

/**
 * Maps event names to their parameter types.
 * Used by tracker.track() for compile-time type safety.
 */
export interface NorosiEventMap {
  // Tier 1: Core Actions
  page_view: PageViewParams;
  wallet_connected: WalletConnectedParams;
  wallet_disconnected: WalletDisconnectedParams;
  mint_dialog_opened: MintDialogOpenedParams;
  mint_submitted: MintSubmittedParams;
  mint_confirmed: MintConfirmedParams;
  mint_error: MintErrorParams;
  signal_posted: SignalPostedParams;
  mint_blocked_ar_popup: MintBlockedArPopupParams;

  // Tier 2: Engagement
  detail_view: DetailViewParams;
  map_view: MapViewParams;
  ar_view: ArViewParams;
  network_view: NetworkViewParams;
  submit_latency: SubmitLatencyParams;
  ref_choice: RefChoiceParams;
  view_mode_changed: ViewModeChangedParams;
  nft_selected_on_map: NftSelectedOnMapParams;

  // Tier 3: System
  map_error: MapErrorParams;
  auth_failed: AuthFailedParams;

  // Internal
  norosi_config: NorosiConfigParams;
  user_state_update: UserStateUpdateParams;
}

/**
 * Type-safe tracking function signature.
 */
export type TrackEvent = <K extends keyof NorosiEventMap>(
  eventName: K,
  params: NorosiEventMap[K],
) => void;

/**
 * Extend Window to include dataLayer for GTM.
 */
declare global {
  interface Window {
    dataLayer?: Record<string, unknown>[];
  }
}
