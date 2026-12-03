import { act, fireEvent, render, screen } from '@testing-library/react';
import { ReadServiceRetryBanner } from '@/components/features/ReadServiceRetryBanner';

const mockDispatch = jest.fn();
const mockFetchWeather = jest.fn((arg: unknown) => ({ type: 'weather/fetch', payload: arg }));
const mockFetchSignals = jest.fn((arg: unknown) => ({ type: 'signal/fetch', payload: arg }));
let mockIsConnected = true;

let mockSelectorState: {
  weatherFailure: RetryFailureFixture | null;
  signalFailure: RetryFailureFixture | null;
  weatherLoading: boolean;
  signalLoading: boolean;
  gpsPosition: { latitude: number; longitude: number } | null;
  latestSignalRequest: { h3Cells: string[]; resolution: 'r6' | 'r8' } | null;
};

interface RetryFailureFixture {
  message: string;
  retry: {
    retryAtClientMs: number;
    displayAtMs: number;
  };
  incident: {
    source: 'server-header' | 'server-body' | 'client';
    id: string;
  };
  requiresManualRetry: boolean;
}

jest.mock('@/lib/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: (selector: (state: typeof mockSelectorState) => unknown) =>
    selector(mockSelectorState),
}));

jest.mock('@/lib/slices/weatherSlice', () => ({
  fetchWeather: (arg: unknown) => mockFetchWeather(arg),
  selectWeatherFailure: (state: typeof mockSelectorState) => state.weatherFailure,
  selectWeatherManualRetryLoading: (state: typeof mockSelectorState) => state.weatherLoading,
}));

jest.mock('@/lib/slices/signalSlice', () => ({
  fetchSignalsForViewport: (arg: unknown) => mockFetchSignals(arg),
  selectLatestSignalRequest: (state: typeof mockSelectorState) => state.latestSignalRequest,
  selectSignalFailure: (state: typeof mockSelectorState) => state.signalFailure,
  selectSignalManualRetryLoading: (state: typeof mockSelectorState) => state.signalLoading,
}));

jest.mock('@/lib/slices/sensorSlice', () => ({
  selectGpsPosition: (state: typeof mockSelectorState) => state.gpsPosition,
}));
jest.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: mockIsConnected }),
}));

const START_MS = Date.parse('2026-07-26T12:00:00.000Z');

function failure(
  service: 'weather' | 'signals',
  retryInMs: number,
  source: 'server-header' | 'server-body' | 'client',
): RetryFailureFixture {
  return {
    message: `${service} is temporarily unavailable.`,
    retry: {
      retryAtClientMs: START_MS + retryInMs,
      displayAtMs: START_MS + retryInMs,
    },
    incident: {
      source,
      id: source === 'client' ? 'client-incident-456' : 'server-request-123',
    },
    requiresManualRetry: true,
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(START_MS);
  mockDispatch.mockReset();
  mockIsConnected = true;
  mockFetchWeather.mockClear();
  mockFetchSignals.mockClear();
  mockSelectorState = {
    weatherFailure: null,
    signalFailure: null,
    weatherLoading: false,
    signalLoading: false,
    gpsPosition: { latitude: 35.6789, longitude: 139.7654 },
    latestSignalRequest: { h3Cells: ['8928308280fffff'], resolution: 'r8' },
  };
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

it('keeps empty live regions mounted before a retry failure is observed', () => {
  const { rerender } = render(<ReadServiceRetryBanner />);
  const weatherStatus = screen.getByRole('status', { name: 'Weather recovery status' });
  const signalStatus = screen.getByRole('status', { name: 'Signals recovery status' });

  expect(weatherStatus).toBeEmptyDOMElement();
  expect(signalStatus).toBeEmptyDOMElement();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();

  mockSelectorState.weatherFailure = failure('weather', 2_123, 'server-header');
  rerender(<ReadServiceRetryBanner />);

  expect(screen.getByRole('status', { name: 'Weather recovery status' })).toBe(weatherStatus);
  expect(weatherStatus).toHaveTextContent(
    'Weather service is temporarily unavailable. Manual retry is required.',
  );
  expect(signalStatus).toBeEmptyDOMElement();
});

it('updates the countdown without dispatching and enables at a non-aligned deadline', () => {
  mockSelectorState.weatherFailure = failure('weather', 2_123, 'server-header');
  render(<ReadServiceRetryBanner />);

  const button = screen.getByRole('button', { name: 'Retry weather' });
  expect(button).toBeDisabled();
  expect(screen.getByText('Retry in 3s.', { exact: false })).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Weather recovery status' })).toHaveTextContent(
    'Weather service is temporarily unavailable. Manual retry is required.',
  );

  act(() => {
    jest.advanceTimersByTime(2_122);
  });
  expect(button).toBeDisabled();
  expect(mockDispatch).not.toHaveBeenCalled();
  expect(mockFetchWeather).not.toHaveBeenCalled();

  act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(button).toBeEnabled();
  expect(screen.getByText('Ready to retry manually.', { exact: false })).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Weather recovery status' })).toHaveTextContent(
    'Weather service is temporarily unavailable and is ready for manual retry.',
  );
  expect(mockDispatch).not.toHaveBeenCalled();
  expect(mockFetchWeather).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

it('dispatches an explicit weather retry with the latest GPS only after the deadline', () => {
  mockSelectorState.weatherFailure = failure('weather', 0, 'server-header');
  render(<ReadServiceRetryBanner />);

  fireEvent.click(screen.getByRole('button', { name: 'Retry weather' }));

  expect(mockFetchWeather).toHaveBeenCalledWith({
    lat: 35.6789,
    lon: 139.7654,
    manualRetry: true,
    acknowledgedRetryAtClientMs: START_MS,
  });
  expect(mockDispatch).toHaveBeenCalledWith({
    type: 'weather/fetch',
    payload: {
      lat: 35.6789,
      lon: 139.7654,
      manualRetry: true,
      acknowledgedRetryAtClientMs: START_MS,
    },
  });
});

it('dispatches an explicit signals retry with a cloned latest viewport request', () => {
  mockSelectorState.signalFailure = failure('signals', 0, 'client');
  const originalCells = mockSelectorState.latestSignalRequest!.h3Cells;
  render(<ReadServiceRetryBanner />);

  fireEvent.click(screen.getByRole('button', { name: 'Retry signals' }));

  expect(mockFetchSignals).toHaveBeenCalledWith({
    h3Cells: ['8928308280fffff'],
    resolution: 'r8',
    manualRetry: true,
    acknowledgedRetryAtClientMs: START_MS,
  });
  const dispatchedArg = mockFetchSignals.mock.calls[0][0] as { h3Cells: string[] };
  expect(dispatchedArg.h3Cells).not.toBe(originalCells);
  expect(mockDispatch).toHaveBeenCalledTimes(1);
});

it('keeps each row independent and identifies server versus client incidents', () => {
  mockSelectorState.weatherFailure = failure('weather', 0, 'server-body');
  mockSelectorState.signalFailure = failure('signals', 5_000, 'client');
  mockSelectorState.weatherLoading = true;
  render(<ReadServiceRetryBanner />);

  expect(screen.getByRole('group', { name: 'Weather service' })).toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Signals service' })).toBeInTheDocument();
  expect(screen.getByText('Server incident ID: server-request-123')).toBeInTheDocument();
  expect(screen.getByText('Client incident ID: client-incident-456')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry weather' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Retry signals' })).toBeDisabled();
  expect(screen.getByTestId('weather-retry-at')).toHaveAttribute(
    'dateTime',
    '2026-07-26T12:00:00.000Z',
  );
  expect(screen.getByTestId('signals-retry-at')).toHaveAttribute(
    'dateTime',
    '2026-07-26T12:00:05.000Z',
  );
});

it.each([
  ['weather', null, { h3Cells: ['8928308280fffff'], resolution: 'r8' as const }],
  ['signals', { latitude: 35.6789, longitude: 139.7654 }, null],
])('disables %s retry when its required argument is unavailable', (service, gps, signalRequest) => {
  mockSelectorState.gpsPosition = gps;
  mockSelectorState.latestSignalRequest = signalRequest;
  if (service === 'weather')
    mockSelectorState.weatherFailure = failure('weather', 0, 'server-header');
  else mockSelectorState.signalFailure = failure('signals', 0, 'client');

  render(<ReadServiceRetryBanner />);

  const button = screen.getByRole('button', { name: `Retry ${service}` });
  const expectedReason =
    service === 'weather'
      ? 'Wait for a valid location before retrying weather.'
      : 'Move the map to select a viewport before retrying signals.';
  expect(button).toBeDisabled();
  expect(screen.getByText(expectedReason)).toBeInTheDocument();
  expect(screen.getByText(/Additional action is required before retrying\./)).toBeInTheDocument();
  expect(
    screen.getByRole('status', {
      name: `${service[0].toUpperCase()}${service.slice(1)} recovery status`,
    }),
  ).toHaveTextContent(
    `${service[0].toUpperCase()}${service.slice(1)} retry requires additional action.`,
  );
  expect(button).toHaveAttribute('aria-describedby', `${service}-retry-help`);
  fireEvent.click(button);
  expect(mockDispatch).not.toHaveBeenCalled();
});

it('disables weather retry while the wallet is disconnected', () => {
  mockSelectorState.weatherFailure = failure('weather', 0, 'server-header');
  mockIsConnected = false;

  render(<ReadServiceRetryBanner />);

  const button = screen.getByRole('button', { name: 'Retry weather' });
  expect(button).toBeDisabled();
  expect(screen.getByText('Connect your wallet to retry weather.')).toBeInTheDocument();
  expect(screen.queryByText('Ready to retry manually.', { exact: false })).not.toBeInTheDocument();
  expect(button).toHaveAttribute('aria-describedby', 'weather-retry-help');
  fireEvent.click(button);
  expect(mockDispatch).not.toHaveBeenCalled();
});

it('announces readiness only after a missing prerequisite is satisfied', () => {
  mockSelectorState.weatherFailure = failure('weather', 0, 'server-header');
  mockIsConnected = false;

  const { rerender } = render(<ReadServiceRetryBanner />);
  expect(screen.getByRole('status', { name: 'Weather recovery status' })).toHaveTextContent(
    'Weather retry requires additional action.',
  );
  expect(screen.getByRole('button', { name: 'Retry weather' })).toBeDisabled();

  mockIsConnected = true;
  rerender(<ReadServiceRetryBanner />);

  expect(screen.getByRole('status', { name: 'Weather recovery status' })).toHaveTextContent(
    'Weather service is temporarily unavailable and is ready for manual retry.',
  );
  expect(screen.getByRole('button', { name: 'Retry weather' })).toBeEnabled();
});
