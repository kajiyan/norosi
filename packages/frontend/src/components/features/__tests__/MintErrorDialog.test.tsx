import { act, render, screen, fireEvent } from '@testing-library/react';
import { MintErrorDialog } from '../MintErrorDialog';
import type { RetryableHttpClientFailure } from '@/lib/api/retryIssue';

const NOW_MS = Date.parse('2026-07-27T03:00:00.000Z');

function makeRetryFailure(status: 429 | 503): RetryableHttpClientFailure {
  return {
    status,
    errorCode: status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'SERVICE_UNAVAILABLE',
    message: 'The post service is temporarily unavailable.',
    incident: {
      source: 'server-header',
      id: '11111111-1111-4111-8111-111111111111',
    },
    requiresManualRetry: true,
    retry: {
      afterSeconds: 3,
      retryAtClientMs: NOW_MS + 2_123,
      displayAtMs: NOW_MS + 5_000,
    },
  };
}

describe('MintErrorDialog', () => {
  it('shows a generic "Mint Failed" with only Close when there is no re-auth action', () => {
    render(<MintErrorDialog isOpen onClose={jest.fn()} errorMessage="boom" />);

    expect(screen.getByText('Mint Failed')).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /close/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reconnect wallet/i })).not.toBeInTheDocument();
  });

  it('shows a "Reconnect wallet" action for an auth failure and calls onReauth on click', () => {
    const onReauth = jest.fn();
    render(
      <MintErrorDialog
        isOpen
        onClose={jest.fn()}
        errorMessage="We could not verify your session."
        onReauth={onReauth}
      />,
    );

    expect(screen.getByText('Authentication required')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /reconnect wallet/i }));
    expect(onReauth).toHaveBeenCalledTimes(1);
    // Close is still available as a secondary action.
    expect(screen.getByRole('button', { name: /close/i })).toBeInTheDocument();
  });

  it('disables the re-auth button while re-authentication is in flight', () => {
    render(
      <MintErrorDialog
        isOpen
        onClose={jest.fn()}
        errorMessage="We could not verify your session."
        onReauth={jest.fn()}
        isReauthenticating
      />,
    );

    expect(screen.getByRole('button', { name: /reconnecting/i })).toBeDisabled();
  });

  it('applies the same manual gate to auth recovery and preserves caller-owned copy', () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW_MS);
    const onReauth = jest.fn();

    try {
      render(
        <MintErrorDialog
          isOpen
          onClose={jest.fn()}
          errorMessage="Authentication is temporarily unavailable."
          onReauth={onReauth}
          retryIssue={makeRetryFailure(429)}
          title="Authentication temporarily unavailable"
          actionLabel="Retry authentication"
        />,
      );

      expect(screen.getByText('Authentication temporarily unavailable')).toBeInTheDocument();
      const button = screen.getByRole('button', { name: 'Retry authentication' });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(onReauth).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(2_123);
      });
      expect(button).toBeEnabled();
      expect(onReauth).not.toHaveBeenCalled();

      fireEvent.click(button);
      expect(onReauth).toHaveBeenCalledTimes(1);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('shows an explicit Light-post retry action and calls onRetry', () => {
    const onRetry = jest.fn();
    render(
      <MintErrorDialog
        isOpen
        onClose={jest.fn()}
        errorMessage="The post result could not be confirmed."
        onRetry={onRetry}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /retry post/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /close/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reconnect wallet/i })).not.toBeInTheDocument();
  });

  it('disables the Light-post retry action while the same attempt is in flight', () => {
    render(
      <MintErrorDialog
        isOpen
        onClose={jest.fn()}
        errorMessage="The post result could not be confirmed."
        onRetry={jest.fn()}
        isRetrying
      />,
    );

    expect(screen.getByRole('button', { name: /retrying/i })).toBeDisabled();
  });

  it.each([429, 503] as const)(
    'gates a %s retry until its deadline and never retries automatically',
    (status) => {
      jest.useFakeTimers();
      jest.setSystemTime(NOW_MS);
      const onRetry = jest.fn();

      try {
        render(
          <MintErrorDialog
            isOpen
            onClose={jest.fn()}
            errorMessage="The post service is temporarily unavailable."
            onRetry={onRetry}
            retryIssue={makeRetryFailure(status)}
          />,
        );

        const retryButton = screen.getByRole('button', { name: /retry post/i });
        expect(retryButton).toBeDisabled();
        expect(screen.getByTestId('mint-retry-countdown')).toHaveTextContent('Retry in 3s.');
        expect(screen.getByTestId('mint-retry-at')).toHaveAttribute(
          'dateTime',
          new Date(NOW_MS + 5_000).toISOString(),
        );
        expect(
          screen.getByText('Server incident ID: 11111111-1111-4111-8111-111111111111'),
        ).toBeInTheDocument();

        fireEvent.click(retryButton);
        expect(onRetry).not.toHaveBeenCalled();

        act(() => {
          jest.advanceTimersByTime(2_122);
        });
        expect(retryButton).toBeDisabled();

        act(() => {
          jest.advanceTimersByTime(1);
        });
        expect(retryButton).toBeEnabled();
        expect(screen.getByTestId('mint-retry-countdown')).toHaveTextContent(
          'Ready to retry manually.',
        );
        expect(onRetry).not.toHaveBeenCalled();

        fireEvent.click(retryButton);
        expect(onRetry).toHaveBeenCalledTimes(1);
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    },
  );

  it('cleans up retry countdown timers when the dialog unmounts', () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW_MS);
    const clearIntervalSpy = jest.spyOn(window, 'clearInterval');
    const clearTimeoutSpy = jest.spyOn(window, 'clearTimeout');

    try {
      const { unmount } = render(
        <MintErrorDialog
          isOpen
          onClose={jest.fn()}
          errorMessage="The post service is temporarily unavailable."
          onRetry={jest.fn()}
          retryIssue={makeRetryFailure(429)}
        />,
      );

      expect(jest.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(clearIntervalSpy).toHaveBeenCalled();
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      clearIntervalSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
