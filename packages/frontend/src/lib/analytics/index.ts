/**
 * NOROSI Analytics Module
 *
 * Usage:
 *   import { tracker } from '@/lib/analytics';
 *   tracker.track('mint_confirmed', { ... });
 */

export { tracker } from './tracker';
export { EVENTS } from './constants';
export { pushToDataLayer } from './gtm';

export type {
  NorosiEventMap,
  MintType,
  PageViewParams,
  WalletConnectedParams,
  MintDialogOpenedParams,
  MintSubmittedParams,
  MintConfirmedParams,
  MintErrorParams,
  SignalPostedParams,
  DetailViewParams,
  MapViewParams,
  ArViewParams,
  NetworkViewParams,
  SubmitLatencyParams,
  RefChoiceParams,
  ViewModeChangedParams,
  NftSelectedOnMapParams,
  MapErrorParams,
  AuthFailedParams,
} from './types';
