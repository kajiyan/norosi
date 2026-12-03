'use client';

import React, { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useSelector } from 'react-redux';
import { AlertCircle, LoaderCircle, RefreshCw } from 'lucide-react';
import { useAppDispatch } from '@/lib/hooks';
import {
  fetchCurrentLocation,
  selectLocationUiStatus,
  type LocationUiStatus,
} from '@/lib/slices/sensorSlice';
import { detectLocationPlatform, getPermissionRecoverySteps } from '@/utils/locationGuidance';

/**
 * Location-acquisition overlay for the Light/Mint dialogs.
 *
 * You cannot submit without a fresh position, so instead of a status row that
 * lets the user type into an input that will only be rejected, this renders
 * ON TOP of the Genkouyoushi (via an absolutely-positioned overlay that the
 * dialog wraps around it) and hides itself once location is `ready`. The
 * inactive paper is hatched (the site's skeleton/loading visual language) so
 * it is obviously not writable yet. The dialog also disables the textarea
 * while not `ready`, so this overlay owns the whole "why can't I type / why is
 * submit disabled" story in one place.
 *
 * Self-connected on purpose: both dialog contents render it with zero prop
 * threading, and Retry only re-dispatches `fetchCurrentLocation` — it never
 * touches the draft text and never auto-submits.
 *
 * Copy philosophy (permission failures): never assert more than we know.
 * - 'permission-denied'   (confirmed block, non-Apple only): settings help.
 * - 'permission-retryable' (Permissions API said 'prompt'): retry-first —
 *   but a re-prompt is NOT guaranteed (quiet-UI embargo), so a settings
 *   fallback line is always included, and there is no "you closed the
 *   prompt" claim since an auto-denial looks identical.
 * - 'permission-ambiguous' (Apple/WebKit or no Permissions API): retry
 *   first, then platform-specific settings paths if no prompt appears.
 */

const RETRYABLE: ReadonlySet<LocationUiStatus> = new Set([
  'permission-denied',
  'permission-retryable',
  'permission-ambiguous',
  'timeout-unavailable',
]);

// Diagonal ink hatch over translucent white — reuses the site's skeleton
// stripe colour (stone) to read as "inactive paper", but faint so the grid
// stays recognizable underneath.
const HATCH_STYLE: React.CSSProperties = {
  backgroundColor: 'rgba(255, 255, 255, 0.72)',
  backgroundImage:
    'repeating-linear-gradient(45deg, rgba(120, 113, 108, 0.12) 0, rgba(120, 113, 108, 0.12) 1px, transparent 1px, transparent 7px)',
};

interface LocationStatusProps {
  /** id referenced by the submit button's aria-describedby */
  id?: string;
  className?: string;
  /**
   * Only the screen-reader announcement (status + recovery guidance; no overlay, no
   * Retry), for a dialog whose overlay sits where a live region can't speak for it.
   */
  announceOnly?: boolean;
  /**
   * The overlay is the live region (default). False when an `announceOnly` copy
   * speaks for it, so there is one live region, not two.
   */
  live?: boolean;
}

export function LocationStatus({
  id = 'mint-location-status',
  className = '',
  announceOnly = false,
  live = true,
}: LocationStatusProps) {
  const t = useTranslations('Map.location');
  const dispatch = useAppDispatch();
  const status = useSelector(selectLocationUiStatus);

  const handleRetry = useCallback(() => {
    dispatch(fetchCurrentLocation());
  }, [dispatch]);

  const ready = status === 'ready';
  const isError = !ready && status !== 'requesting';
  const Icon = status === 'requesting' ? LoaderCircle : AlertCircle;

  // Recovery guidance under the status line (also read by an announceOnly copy)
  let help: React.ReactNode = null;
  if (status === 'permission-denied') {
    help = t('help.permission-denied');
  } else if (status === 'permission-retryable') {
    help = (
      <>
        {t('help.permission-retryable.prompt')}
        <br />
        {/* 'prompt' does not guarantee a re-prompt (quiet-UI embargo) —
            always offer a settings fallback */}
        {t('help.permission-retryable.settings')}
      </>
    );
  } else if (status === 'permission-ambiguous') {
    help = (
      <>
        {t('help.permission-ambiguous')}
        {getPermissionRecoverySteps(detectLocationPlatform()).map((step) => (
          <React.Fragment key={step}>
            <br />
            {t(`steps.${step}`)}
          </React.Fragment>
        ))}
      </>
    );
  }

  if (announceOnly) {
    return (
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {ready ? (
          t('aria.ready')
        ) : (
          <>
            {t(`status.${status}`)}
            {help && <> {help}</>}
          </>
        )}
      </div>
    );
  }

  // ONE persistent live-region node across every state (WCAG ARIA22): its id,
  // role and aria-live never change and React keeps the same DOM node, so a
  // screen reader treats each transition as a CONTENT UPDATE, not a region
  // replacement. Only the className/content swap:
  // - not ready → the visible overlay (heading + recovery guidance + Retry),
  //   which the live region reads (not just a spinner);
  // - ready → sr-only "Current location ready" so success is announced, the
  //   submit button's aria-describedby still resolves, and the revealed paper
  //   is the visual confirmation.
  // With live={false} an announceOnly copy elsewhere is that one region instead.
  return (
    <div
      id={id}
      data-testid="location-status"
      data-ready={ready ? 'true' : 'false'}
      role={live ? 'status' : undefined}
      aria-live={live ? 'polite' : undefined}
      aria-atomic={live ? 'true' : undefined}
      style={ready ? undefined : HATCH_STYLE}
      className={
        ready
          ? 'sr-only'
          : `absolute inset-0 z-[2] flex items-center justify-center overflow-y-auto p-3 ${className}`
      }
    >
      {ready ? (
        t('aria.ready')
      ) : (
        // Status chip echoes the Genkouyoushi frame language — a 2px outer +
        // 1px inner stone border with a gap (no drop shadow), on solid white so
        // it reads as a paper card over the hatched, inactive grid.
        <div className="max-w-[248px] border-2 border-stone-600 bg-white p-1">
          <div
            className={`flex flex-col gap-1.5 border border-stone-600 px-3 py-2.5 text-left text-xs leading-snug ${
              isError ? 'text-red-600' : 'text-gray-600'
            }`}
          >
            <span className="inline-flex items-start gap-1.5 font-medium">
              <Icon
                size={14}
                aria-hidden="true"
                className={`mt-px shrink-0 ${status === 'requesting' ? 'animate-spin' : ''}`}
              />
              {t(`status.${status}`)}
            </span>

            {help && <span className="text-gray-500">{help}</span>}

            {RETRYABLE.has(status) && (
              <button
                type="button"
                data-testid="location-retry"
                onClick={handleRetry}
                // 44px hit area (Apple HIG minimum); negative margins keep the
                // visual footprint compact — only the invisible tap zone grows.
                className="mt-0.5 inline-flex min-h-[44px] min-w-[44px] items-center gap-1 self-start px-2 -mx-2 -mb-2 text-xs text-gray-700 underline underline-offset-2 hover:text-gray-900"
              >
                <RefreshCw size={12} aria-hidden="true" className="shrink-0" />
                {t('retry')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default LocationStatus;
