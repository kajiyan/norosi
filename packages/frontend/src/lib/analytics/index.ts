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
export { startTimer, stopTimer, cancelTimer, isTimerRunning } from './timers';
export {
  getParticipantId,
  getExperimentCondition,
  isResearchMode,
  clearParticipant,
} from './participant';

export type {
  NorosiEventMap,
  TrackEvent,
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
