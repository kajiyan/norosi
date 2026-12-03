import { tracker } from '../tracker';
import { __resetDataLayerKeyTracking } from '../gtm';
import type { MintConfirmedParams } from '../types';

describe('tracker', () => {
  beforeEach(() => {
    window.dataLayer = [];
    localStorage.clear();
    // Reset the module-level previous-keys tracker so cross-push clearing state
    // doesn't leak between cases (it persists across pushes on a real page).
    __resetDataLayerKeyTracking();
  });

  it('pushes event to dataLayer with correct event name', () => {
    tracker.track('page_view', {
      page_path: '/',
      page_title: 'Home',
    });

    expect(window.dataLayer).toHaveLength(1);
    expect(window.dataLayer![0]).toMatchObject({
      event: 'page_view',
      page_path: '/',
      page_title: 'Home',
    });
  });

  it('includes event_timestamp in pushed events', () => {
    tracker.track('wallet_disconnected', { chain_id: 80002 });

    expect(window.dataLayer![0]).toHaveProperty('event_timestamp');
    expect(typeof window.dataLayer![0].event_timestamp).toBe('string');
  });

  it('clears keys an earlier push set but a later event omits (no stale params)', () => {
    // wallet_connected carries chain_id; a later wallet_disconnected omits it.
    tracker.track('wallet_connected', {
      wallet_type: 'MetaMask',
      chain_id: 137,
      network: 'polygon',
    });
    tracker.track('wallet_disconnected', {});

    const second = window.dataLayer![1]!;
    expect(second).toMatchObject({ event: 'wallet_disconnected' });
    // The prior event's keys must be cleared so {{dlv.chain_id}} resolves to
    // undefined here instead of the stale 137 left in GTM's data model.
    expect(second.chain_id).toBeUndefined();
    expect(second.wallet_type).toBeUndefined();
    expect(second.network).toBeUndefined();
  });

  it('enriches events with participant_id in research mode', () => {
    localStorage.setItem('norosi_participant_id', 'P001');
    localStorage.setItem('norosi_experiment_condition', 'C');

    tracker.track('mint_dialog_opened', {
      mint_type: 'new',
      has_parent_ref: false,
    });

    expect(window.dataLayer![0]).toMatchObject({
      event: 'mint_dialog_opened',
      participant_id: 'P001',
      experiment_condition: 'C',
    });
  });

  it('does not add participant fields when not in research mode', () => {
    tracker.track('mint_dialog_opened', {
      mint_type: 'relay',
      has_parent_ref: true,
    });

    expect(window.dataLayer![0]).not.toHaveProperty('participant_id');
    expect(window.dataLayer![0]).not.toHaveProperty('experiment_condition');
    expect(window.dataLayer![0]).not.toHaveProperty('order_position');
  });

  it('enriches with a numeric order_position in research mode', () => {
    localStorage.setItem('norosi_participant_id', 'P001');
    localStorage.setItem('norosi_experiment_condition', 'B');
    localStorage.setItem('norosi_experiment_order', '2');

    tracker.track('mint_dialog_opened', { mint_type: 'new', has_parent_ref: false });

    const ev = window.dataLayer![0];
    expect(ev).toMatchObject({
      participant_id: 'P001',
      experiment_condition: 'B',
      order_position: 2,
    });
    // Must be a NUMBER so GA4 stores it as int_value (the analysis join key is numeric).
    expect(typeof ev.order_position).toBe('number');
  });

  it('omits order_position when it is unset/invalid', () => {
    localStorage.setItem('norosi_participant_id', 'P001');
    localStorage.setItem('norosi_experiment_condition', 'B');
    localStorage.setItem('norosi_experiment_order', '9'); // invalid

    tracker.track('ar_view', { duration_sec: 1 });

    expect(window.dataLayer![0]).not.toHaveProperty('order_position');
  });

  it('normalizes experiment_condition (lowercase → uppercase)', () => {
    localStorage.setItem('norosi_participant_id', 'P001');
    localStorage.setItem('norosi_experiment_condition', 'a');

    tracker.track('ar_view', { duration_sec: 1 });

    expect(window.dataLayer![0].experiment_condition).toBe('A');
  });

  it('defaults invalid or missing experiment_condition to C (mirrors UI)', () => {
    // Invalid value
    localStorage.setItem('norosi_participant_id', 'P001');
    localStorage.setItem('norosi_experiment_condition', 'X');
    tracker.track('ar_view', { duration_sec: 1 });
    expect(window.dataLayer![0].experiment_condition).toBe('C');

    // Missing value (research mode via pid, no cond)
    window.dataLayer = [];
    localStorage.removeItem('norosi_experiment_condition');
    tracker.track('ar_view', { duration_sec: 1 });
    expect(window.dataLayer![0].experiment_condition).toBe('C');
  });

  it('tracks mint_confirmed with all required parameters', () => {
    const params: MintConfirmedParams = {
      mint_type: 'new',
      token_id: '35678900001396789',
      tx_hash: '0xabc123',
      mint_latency_sec: 5.2,
      color_index: 3,
      tree_id: 'tree_1',
      generation: 2,
    };

    tracker.track('mint_confirmed', params);

    expect(window.dataLayer![0]).toMatchObject({
      event: 'mint_confirmed',
      ...params,
    });
  });

  it('throttles high-frequency events', () => {
    jest.useFakeTimers();

    tracker.trackThrottled('map_view', { duration_sec: 1, viewport_zoom: 12 });
    tracker.trackThrottled('map_view', { duration_sec: 2, viewport_zoom: 12 });
    tracker.trackThrottled('map_view', { duration_sec: 3, viewport_zoom: 12 });

    expect(window.dataLayer).toHaveLength(1);

    jest.advanceTimersByTime(1001);
    tracker.trackThrottled('map_view', { duration_sec: 4, viewport_zoom: 12 });

    expect(window.dataLayer).toHaveLength(2);

    jest.useRealTimers();
  });

  it('does not log to console outside development', () => {
    // NODE_ENV is 'test' in Jest, so console.log should NOT be called
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    tracker.track('auth_failed', { step: 'siwe' });

    expect(consoleSpy).not.toHaveBeenCalled();
    // But the event should still be pushed to dataLayer
    expect(window.dataLayer![0]).toMatchObject({
      event: 'auth_failed',
      step: 'siwe',
    });

    consoleSpy.mockRestore();
  });

  // mint_blocked_ar_popup no longer has a producer (the Issue #100 guard was
  // retired in #286) but the event type stays for historical GA4 data + GTM
  // container parity — this test pins the payload contract.
  it('tracks mint_blocked_ar_popup with all params (Issue #100, historical)', () => {
    tracker.track('mint_blocked_ar_popup', {
      flow: 'new',
      connector_id_live: 'baseAccount',
      connector_id_hint: 'baseAccount',
      is_connected: true,
    });

    expect(window.dataLayer![0]).toMatchObject({
      event: 'mint_blocked_ar_popup',
      flow: 'new',
      connector_id_live: 'baseAccount',
      connector_id_hint: 'baseAccount',
      is_connected: true,
    });
  });

  it('tracks mint_blocked_ar_popup relay flow', () => {
    tracker.track('mint_blocked_ar_popup', {
      flow: 'relay',
      connector_id_live: 'coinbaseWalletSDK',
      connector_id_hint: null,
      is_connected: true,
    });

    expect(window.dataLayer![0]).toMatchObject({
      event: 'mint_blocked_ar_popup',
      flow: 'relay',
    });
  });
});
