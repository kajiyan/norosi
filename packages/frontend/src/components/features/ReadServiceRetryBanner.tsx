'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';
import { CopyableIncidentId } from '@/components/ui/CopyableIncidentId';
import { useAppDispatch, useAppSelector } from '@/lib/hooks';
import {
  fetchWeather,
  selectWeatherFailure,
  selectWeatherManualRetryLoading,
} from '@/lib/slices/weatherSlice';
import {
  fetchSignalsForViewport,
  selectLatestSignalRequest,
  selectSignalFailure,
  selectSignalManualRetryLoading,
} from '@/lib/slices/signalSlice';
import { selectGpsPosition } from '@/lib/slices/sensorSlice';
import type { RetryableHttpClientFailure } from '@/lib/api/retryIssue';

interface RetryRowProps {
  /** Also the id prefix (`weather-retry-help`, `signals-retry-at`) and the message key. */
  service: 'weather' | 'signals';
  failure: RetryableHttpClientFailure | null;
  loading: boolean;
  unavailableReason: string | null;
  onRetry: () => void;
}

/** The retry time in the active locale, or null when there is no valid time to show. */
function formatDisplayTime(
  displayAtMs: number,
  locale: string,
): { dateTime: string; label: string } | null {
  const date = new Date(displayAtMs);
  if (!Number.isFinite(displayAtMs) || Number.isNaN(date.getTime())) return null;
  return {
    dateTime: date.toISOString(),
    label: date.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}

function RetryRow({ service, failure, loading, unavailableReason, onRetry }: RetryRowProps) {
  const t = useTranslations('Map.retryBanner');
  const locale = useLocale();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!failure) return;

    const retryAtMs = failure.retry.retryAtClientMs;
    let countdownInterval: number | null = null;
    let deadlineTimeout: number | null = null;

    const refresh = () => {
      const currentTime = Date.now();
      setNowMs(currentTime);
      if (currentTime >= retryAtMs && countdownInterval !== null) {
        window.clearInterval(countdownInterval);
        countdownInterval = null;
      }
    };

    const scheduleDeadline = () => {
      const delayMs = retryAtMs - Date.now();
      if (delayMs <= 0) {
        refresh();
        return;
      }

      // Browser timers use a signed 32-bit delay. The parser currently caps
      // server retry windows at 60 seconds, but keep this hook safe for any
      // future caller or a clock that moves backwards while the row is open.
      deadlineTimeout = window.setTimeout(
        () => {
          deadlineTimeout = null;
          refresh();
          if (Date.now() < retryAtMs) scheduleDeadline();
        },
        Math.min(delayMs, 2_147_483_647),
      );
    };

    refresh();
    if (Date.now() < retryAtMs) {
      countdownInterval = window.setInterval(refresh, 1_000);
      scheduleDeadline();
    }

    return () => {
      if (countdownInterval !== null) window.clearInterval(countdownInterval);
      if (deadlineTimeout !== null) window.clearTimeout(deadlineTimeout);
    };
  }, [failure]);

  if (!failure) {
    return (
      <span
        className="sr-only"
        role="status"
        aria-label={t(`${service}.aria.status`)}
        aria-live="polite"
        aria-atomic="true"
      />
    );
  }

  const remainingSeconds = Math.max(0, Math.ceil((failure.retry.retryAtClientMs - nowMs) / 1000));
  const waiting = remainingSeconds > 0;
  const disabled = waiting || loading || unavailableReason !== null;
  const ready = !disabled;
  const displayTime = formatDisplayTime(failure.retry.displayAtMs, locale);
  const helpId = `${service}-retry-help`;

  return (
    <>
      <span
        className="sr-only"
        role="status"
        aria-label={t(`${service}.aria.status`)}
        aria-live="polite"
        aria-atomic="true"
      >
        {waiting
          ? t(`${service}.aria.waiting`)
          : loading
            ? t(`${service}.aria.loading`)
            : unavailableReason
              ? t(`${service}.aria.blocked`, { reason: unavailableReason })
              : t(`${service}.aria.ready`)}{' '}
        {t('aria.incident', { id: failure.incident.id })}
      </span>
      <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label={t(`${service}.aria.group`)} className="min-w-0">
          <p className="font-semibold">{t(`${service}.title`)}</p>
          {/* failure.message is the slice's fixed English copy for this service (kept in
              state for logs); render its translation instead. */}
          <p>{t(`${service}.body`)}</p>
          <p>
            {waiting
              ? t('countdown', { seconds: remainingSeconds })
              : loading
                ? t('inProgress')
                : unavailableReason
                  ? t('actionRequired')
                  : t('ready')}
            {displayTime
              ? t.rich('availableAt', {
                  label: displayTime.label,
                  time: (chunks) => (
                    <time dateTime={displayTime.dateTime} data-testid={`${service}-retry-at`}>
                      {chunks}
                    </time>
                  ),
                })
              : null}
          </p>
          <CopyableIncidentId incident={failure.incident} />
          {unavailableReason ? (
            <p id={helpId} className="font-medium">
              {unavailableReason}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onRetry}
          disabled={!ready}
          aria-describedby={unavailableReason ? helpId : undefined}
          aria-label={t(`${service}.retry`)}
          className="shrink-0 rounded-md border border-amber-700 bg-white px-3 py-2 font-semibold text-amber-950 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? t('retrying') : t(`${service}.retry`)}
        </button>
      </div>
    </>
  );
}

/**
 * Global recovery UI for automatic weather and signal reads.
 *
 * The countdown timer only refreshes text/button state. Reaching zero never
 * dispatches a request: recovery remains an explicit user action, while each
 * slice's thunk condition is the authoritative deadline/single-flight gate.
 */
export function ReadServiceRetryBanner() {
  const t = useTranslations('Map.retryBanner');
  const dispatch = useAppDispatch();
  const { isConnected } = useAccount();
  const weatherFailure = useAppSelector(selectWeatherFailure);
  const signalFailure = useAppSelector(selectSignalFailure);
  const weatherLoading = useAppSelector(selectWeatherManualRetryLoading);
  const signalLoading = useAppSelector(selectSignalManualRetryLoading);
  const gpsPosition = useAppSelector(selectGpsPosition);
  const latestSignalRequest = useAppSelector(selectLatestSignalRequest);

  const visibleWeatherFailure = weatherFailure?.requiresManualRetry ? weatherFailure : null;
  const visibleSignalFailure = signalFailure?.requiresManualRetry ? signalFailure : null;

  const handleWeatherRetry = useCallback(() => {
    if (
      !visibleWeatherFailure ||
      weatherLoading ||
      !isConnected ||
      !gpsPosition ||
      Date.now() < visibleWeatherFailure.retry.retryAtClientMs
    ) {
      return;
    }
    dispatch(
      fetchWeather({
        lat: gpsPosition.latitude,
        lon: gpsPosition.longitude,
        manualRetry: true,
        acknowledgedRetryAtClientMs: visibleWeatherFailure.retry.retryAtClientMs,
      }),
    );
  }, [dispatch, gpsPosition, isConnected, visibleWeatherFailure, weatherLoading]);

  const handleSignalRetry = useCallback(() => {
    if (
      !visibleSignalFailure ||
      signalLoading ||
      !latestSignalRequest ||
      Date.now() < visibleSignalFailure.retry.retryAtClientMs
    ) {
      return;
    }
    dispatch(
      fetchSignalsForViewport({
        h3Cells: [...latestSignalRequest.h3Cells],
        resolution: latestSignalRequest.resolution,
        manualRetry: true,
        acknowledgedRetryAtClientMs: visibleSignalFailure.retry.retryAtClientMs,
      }),
    );
  }, [dispatch, latestSignalRequest, signalLoading, visibleSignalFailure]);

  const weatherUnavailableReason = !isConnected
    ? t('weather.needWallet')
    : !gpsPosition
      ? t('weather.needLocation')
      : null;
  const signalUnavailableReason = latestSignalRequest ? null : t('signals.needViewport');

  return (
    <section
      aria-label={t('aria.region')}
      className="fixed left-[max(env(safe-area-inset-left,0px),0.75rem)] right-[max(env(safe-area-inset-right,0px),0.75rem)] top-[calc(env(safe-area-inset-top,0px)+4.5rem)] z-30 flex flex-col gap-2"
    >
      <RetryRow
        service="weather"
        failure={visibleWeatherFailure}
        loading={weatherLoading}
        unavailableReason={weatherUnavailableReason}
        onRetry={handleWeatherRetry}
      />
      <RetryRow
        service="signals"
        failure={visibleSignalFailure}
        loading={signalLoading}
        unavailableReason={signalUnavailableReason}
        onRetry={handleSignalRetry}
      />
    </section>
  );
}
