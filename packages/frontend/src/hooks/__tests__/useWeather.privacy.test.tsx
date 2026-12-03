import { act, renderHook } from '@testing-library/react';

const mockDispatch = jest.fn();
jest.mock('@/lib/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({
      weather: {
        colorIndex: null,
        colorIndexSource: null,
        loading: false,
        failure: null,
        hasFetched: false,
      },
    }),
}));
jest.mock('@/lib/wagmi', () => ({ config: {} }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useWeather } = require('@/hooks/useWeather') as typeof import('@/hooks/useWeather');

describe('useWeather privacy', () => {
  it('rejects invalid coordinates without logging their raw values', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = renderHook(() => useWeather());

    act(() => {
      result.current.getWeather(91.123456, 181.654321);
    });

    expect(mockDispatch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('[useWeather] Invalid coordinates');
    const serialized = JSON.stringify(error.mock.calls);
    expect(serialized).not.toContain('91.123456');
    expect(serialized).not.toContain('181.654321');

    error.mockRestore();
  });
});
