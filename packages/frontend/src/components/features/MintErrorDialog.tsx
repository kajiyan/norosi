'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/Dialog/Dialog';
import { Button } from '@/components/ui/Button';
import { CopyableIncidentId } from '@/components/ui/CopyableIncidentId';
import type { ClientFailureIncident, RetryableHttpClientFailure } from '@/lib/api/retryIssue';

interface MintErrorDialogProps {
  isOpen: boolean;
  onClose: () => void;
  errorMessage: string;
  /**
   * When provided, the dialog treats the failure as a session/auth problem and
   * renders a primary recovery action alongside Close.
   * The caller runs re-authentication and, on success, closes this dialog so the
   * user can retry the mint explicitly.
   */
  onReauth?: () => void;
  /** Disables the re-auth button while a re-authentication is in flight. */
  isReauthenticating?: boolean;
  /** Explicitly retries the same logical Light post with its original idempotency key. */
  onRetry?: () => void;
  /** Disables the retry action while that same attempt is in flight. */
  isRetrying?: boolean;
  /**
   * Adds a manual retry gate and incident details for retryable 429/503 failures.
   * The caller still owns the action (`onReauth` or `onRetry`).
   */
  retryIssue?: RetryableHttpClientFailure;
  /**
   * PR1B-2b: incident/support ID for NON-retry failures (401 auth, 400/5xx).
   * Rendered as a copyable line so field reports can be matched to server
   * logs. While a retryable 429/503 gate is active, the gate's own incident
   * is shown; if THIS incident differs from it, both are rendered with
   * explicit attribution ("Retry gate" / "Current mint request").
   */
  incident?: ClientFailureIncident | null;
  /** Optional copy overrides; defaults preserve the existing auth and Light-post UX. */
  title?: string;
  actionLabel?: string;
  actionPendingLabel?: string;
}

function formatDisplayTime(
  displayAtMs: number,
  locale: string,
): { dateTime: string; label: string } | null {
  const date = new Date(displayAtMs);
  if (!Number.isFinite(displayAtMs) || Number.isNaN(date.getTime())) return null;

  return {
    dateTime: date.toISOString(),
    // The app locale, not the browser default: a Japanese page in an English browser
    // must not show "03:04:05 PM". Formatted in the browser, in the viewer's time zone.
    label: date.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}

/**
 * MintErrorDialog Component
 *
 * Displays an error message when minting fails.
 * This is a separate dialog from the mint form, allowing
 * the mint form to close before showing the error.
 *
 * When `onReauth` is provided, it shows a recovery action so a stale/rejected
 * session can be recovered without minting turning into an opaque failure.
 */
export function MintErrorDialog({
  isOpen,
  onClose,
  errorMessage,
  onReauth,
  isReauthenticating = false,
  onRetry,
  isRetrying = false,
  retryIssue,
  incident = null,
  title,
  actionLabel,
  actionPendingLabel,
}: MintErrorDialogProps) {
  const t = useTranslations('Mint.error');
  const tCommon = useTranslations('Common');
  const locale = useLocale();
  const isAuthError = typeof onReauth === 'function';
  const isRetryablePost = !isAuthError && typeof onRetry === 'function';
  const hasPrimaryAction = isAuthError || isRetryablePost;
  const activeRetryFailure =
    hasPrimaryAction &&
    retryIssue?.requiresManualRetry === true &&
    (retryIssue.status === 429 || retryIssue.status === 503)
      ? retryIssue
      : null;
  const retryAtClientMs = activeRetryFailure?.retry.retryAtClientMs ?? null;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isOpen || retryAtClientMs === null) return;

    let countdownInterval: number | null = null;
    let deadlineTimeout: number | null = null;

    const refresh = () => {
      const currentTime = Date.now();
      setNowMs(currentTime);
      if (currentTime >= retryAtClientMs && countdownInterval !== null) {
        window.clearInterval(countdownInterval);
        countdownInterval = null;
      }
    };

    const scheduleDeadline = () => {
      const delayMs = retryAtClientMs - Date.now();
      if (delayMs <= 0) {
        refresh();
        return;
      }

      deadlineTimeout = window.setTimeout(
        () => {
          deadlineTimeout = null;
          refresh();
          if (Date.now() < retryAtClientMs) scheduleDeadline();
        },
        Math.min(delayMs, 2_147_483_647),
      );
    };

    refresh();
    if (Date.now() < retryAtClientMs) {
      countdownInterval = window.setInterval(refresh, 1_000);
      scheduleDeadline();
    }

    return () => {
      if (countdownInterval !== null) window.clearInterval(countdownInterval);
      if (deadlineTimeout !== null) window.clearTimeout(deadlineTimeout);
    };
  }, [isOpen, retryAtClientMs]);

  const remainingSeconds =
    retryAtClientMs === null ? 0 : Math.max(0, Math.ceil((retryAtClientMs - nowMs) / 1_000));
  const waitingForRetry = remainingSeconds > 0;
  const displayTime = activeRetryFailure
    ? formatDisplayTime(activeRetryFailure.retry.displayAtMs, locale)
    : null;
  const handleRetry = () => {
    if (
      !onRetry ||
      isRetrying ||
      (activeRetryFailure !== null && Date.now() < activeRetryFailure.retry.retryAtClientMs)
    ) {
      return;
    }
    onRetry();
  };

  const handleReauth = () => {
    if (
      !onReauth ||
      isReauthenticating ||
      (activeRetryFailure !== null && Date.now() < activeRetryFailure.retry.retryAtClientMs)
    ) {
      return;
    }
    onReauth();
  };

  const defaultTitle = isAuthError ? t('title.auth') : t('title.failed');
  const defaultActionLabel = isAuthError ? t('action.reconnect') : t('action.retryPost');
  const defaultPendingLabel = isAuthError ? t('action.reconnecting') : t('action.retrying');
  const actionInFlight = isAuthError ? isReauthenticating : isRetrying;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent showCloseButton={false} className="p-0">
        {/* Centered layout matching MintDialogContent */}
        <div className="py-10 flex justify-center">
          <div className="w-[300px] flex flex-col gap-5">
            <DialogHeader className="p-0">
              {/* Neutral title — an auth 401 can be a missing cookie, an invalid/expired
                  JWT, or an address mismatch; do NOT assert "expired". */}
              <DialogTitle>{title ?? defaultTitle}</DialogTitle>
            </DialogHeader>
            {/* DialogDescription wires aria-describedby so screen readers announce the
                message (and satisfies Radix's description requirement). */}
            <DialogDescription className="text-sm text-red-600">{errorMessage}</DialogDescription>
            {activeRetryFailure ? (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                <p data-testid="mint-retry-countdown">
                  {/* One message per state: Japanese puts the clock time inside the sentence. */}
                  {displayTime
                    ? t.rich(waitingForRetry ? 'retry.waitingAt' : 'retry.readyAt', {
                        seconds: remainingSeconds,
                        label: displayTime.label,
                        time: (chunks) => (
                          <time dateTime={displayTime.dateTime} data-testid="mint-retry-at">
                            {chunks}
                          </time>
                        ),
                      })
                    : waitingForRetry
                      ? t('retry.waiting', { seconds: remainingSeconds })
                      : t('retry.ready')}
                </p>
                {/* Codex P2: provider retry metadata can be stale (cross-tab auth
                    reconciliation — full fix is AUTH C2's scope). When the CURRENT
                    failure carries a different incident, show BOTH with explicit
                    attribution so the user copies the right one; the single-ID
                    case keeps the historical unlabeled format. */}
                <CopyableIncidentId
                  incident={activeRetryFailure.incident}
                  context={
                    incident && incident.id !== activeRetryFailure.incident.id
                      ? t('incident.retryGate')
                      : undefined
                  }
                />
                {incident && incident.id !== activeRetryFailure.incident.id ? (
                  <CopyableIncidentId incident={incident} context={t('incident.currentRequest')} />
                ) : null}
              </div>
            ) : null}
            {!activeRetryFailure && incident ? (
              <div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
                <CopyableIncidentId incident={incident} />
              </div>
            ) : null}
            <DialogFooter className="p-0 flex flex-col gap-2">
              {isAuthError && (
                <Button
                  variant="default"
                  size="sm"
                  onClick={handleReauth}
                  disabled={isReauthenticating || waitingForRetry}
                  className="w-full"
                >
                  {actionInFlight
                    ? (actionPendingLabel ?? defaultPendingLabel)
                    : (actionLabel ?? defaultActionLabel)}
                </Button>
              )}
              {isRetryablePost && (
                <Button
                  variant="default"
                  size="sm"
                  onClick={handleRetry}
                  disabled={isRetrying || waitingForRetry}
                  className="w-full"
                >
                  {actionInFlight
                    ? (actionPendingLabel ?? defaultPendingLabel)
                    : (actionLabel ?? defaultActionLabel)}
                </Button>
              )}
              <Button
                variant={hasPrimaryAction ? 'outline' : 'default'}
                size="sm"
                onClick={onClose}
                className="w-full"
              >
                {tCommon('close')}
              </Button>
            </DialogFooter>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
