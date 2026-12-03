import { renderHook, waitFor } from '@testing-library/react';
import { useExperimentCondition } from '../useExperimentCondition';

// jsdom host = localhost → the staging gate is open, so ?cond resolves normally.
describe('useExperimentCondition (#169)', () => {
  const original = window.location.href;

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => {
    window.history.replaceState({}, '', original);
  });

  it('defaults to full app (C) when no ?cond is present', async () => {
    const { result } = renderHook(() => useExperimentCondition());
    await waitFor(() => expect(result.current.isResolved).toBe(true));

    expect(result.current.condition).toBeNull();
    expect(result.current.showReferenceVisualization).toBe(true);
    expect(result.current.forceStaticGraphic).toBe(false);
    expect(result.current.disableWalletAutoConnect).toBe(false);
    expect(result.current.mintStaticColorIndex).toBe(false);
    expect(result.current.referencesFetchEnabled).toBe(true);
  });

  it('?cond=A → references off, static graphics, wallet auto-connect off', async () => {
    window.history.replaceState({}, '', '/?cond=A');
    const { result } = renderHook(() => useExperimentCondition());
    await waitFor(() => expect(result.current.isResolved).toBe(true));

    expect(result.current.condition).toBe('A');
    expect(result.current.showReferenceVisualization).toBe(false);
    expect(result.current.forceStaticGraphic).toBe(true);
    expect(result.current.disableWalletAutoConnect).toBe(true);
    expect(result.current.mintStaticColorIndex).toBe(false);
    expect(result.current.referencesFetchEnabled).toBe(false);
  });

  it('?cond=B → references off, static graphics, mint static, wallet on', async () => {
    window.history.replaceState({}, '', '/?cond=B');
    const { result } = renderHook(() => useExperimentCondition());
    await waitFor(() => expect(result.current.isResolved).toBe(true));

    expect(result.current.condition).toBe('B');
    expect(result.current.showReferenceVisualization).toBe(false);
    expect(result.current.forceStaticGraphic).toBe(true);
    expect(result.current.disableWalletAutoConnect).toBe(false);
    expect(result.current.mintStaticColorIndex).toBe(true);
    expect(result.current.referencesFetchEnabled).toBe(false);
  });

  it('?cond=C → full app (same as default)', async () => {
    window.history.replaceState({}, '', '/?cond=C');
    const { result } = renderHook(() => useExperimentCondition());
    await waitFor(() => expect(result.current.isResolved).toBe(true));

    expect(result.current.condition).toBe('C');
    expect(result.current.showReferenceVisualization).toBe(true);
    expect(result.current.referencesFetchEnabled).toBe(true);
  });

  it('persists ?cond to localStorage so it survives navigation without the param', async () => {
    window.history.replaceState({}, '', '/?cond=B');
    renderHook(() => useExperimentCondition());
    await waitFor(() => expect(localStorage.getItem('norosi_experiment_condition')).toBe('B'));

    // Simulate navigating to a param-less URL — the stored value still resolves.
    window.history.replaceState({}, '', '/');
    const { result } = renderHook(() => useExperimentCondition());
    await waitFor(() => expect(result.current.isResolved).toBe(true));
    expect(result.current.condition).toBe('B');
  });
});
