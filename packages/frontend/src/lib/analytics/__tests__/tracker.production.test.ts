/**
 * @jest-environment-options {"url": "https://norosi.xyz/"}
 *
 * Production analytics transform (Issue #156 PR-B).
 *
 * On `norosi.xyz` / `www.norosi.xyz` the tracker forwards only the per-event
 * allowlist + sanitized page context; suppressed events push nothing at all.
 * Every other host keeps the existing payload behavior — covered by the
 * UNMODIFIED tracker.test.ts (default jsdom URL = localhost).
 *
 * The jsdom URL above makes window.location a REAL production-host Location;
 * per-test paths are set with history.replaceState (same-origin), so
 * pathname/search/hash behave exactly as in a browser.
 */
jest.mock('../productionSanitizer', () => {
  const actual = jest.requireActual('../productionSanitizer');
  return {
    ...actual,
    // Wrap (not replace) so the real sanitizer still runs — the mock exists
    // only to observe whether the production branch invoked it.
    sanitizeProductionRoute: jest.fn(actual.sanitizeProductionRoute),
  };
});

import { tracker, __resetProductionPageState } from '../tracker';
import { __resetDataLayerKeyTracking } from '../gtm';
import { sanitizeProductionRoute, PRODUCTION_ANALYTICS_ORIGIN } from '../productionSanitizer';

const routeMock = sanitizeProductionRoute as jest.Mock;
const ADDR = '0x1111111111111111111111111111111111111111';

function setPath(pathAndQuery: string) {
  window.history.replaceState(null, '', pathAndQuery);
}

function setReferrer(value: string) {
  Object.defineProperty(document, 'referrer', { value, configurable: true });
}

describe('tracker production transform (norosi.xyz)', () => {
  beforeAll(() => {
    // Precondition canary (Codex review on PR #320): this suite is only
    // meaningful if the docblock's jsdom URL survived jest.setup.js — in
    // jsdom ≥ 20 `delete window.location` is a silent no-op ([Unforgeable])
    // and the `{hostname:'localhost'}` assignment routes through the href
    // setter as an unimplemented navigation, so the REAL norosi.xyz Location
    // remains. If a jsdom/setup change ever breaks that, fail loudly here
    // instead of silently exercising the non-production branch below.
    expect(window.location.hostname).toBe('norosi.xyz');
  });

  beforeEach(() => {
    window.dataLayer = [];
    localStorage.clear();
    __resetDataLayerKeyTracking();
    __resetProductionPageState();
    routeMock.mockClear();
    setPath('/');
    setReferrer('');
  });

  it('forwards only the allowlisted params — on-chain identifiers are dropped', () => {
    tracker.track('mint_confirmed', {
      mint_type: 'new',
      token_id: '35678900001396789',
      tx_hash: '0xabc123',
      mint_latency_sec: 5.2,
      color_index: 3,
      tree_id: 'tree_1',
      generation: 2,
    });

    expect(window.dataLayer).toHaveLength(1);
    const ev = window.dataLayer![0];
    expect(ev).toMatchObject({
      event: 'mint_confirmed',
      mint_type: 'new',
      mint_latency_sec: 5.2,
      color_index: 3,
      generation: 2,
    });
    expect(ev).not.toHaveProperty('token_id');
    expect(ev).not.toHaveProperty('tx_hash');
    expect(ev).not.toHaveProperty('tree_id');
  });

  it.each(['mint_blocked_ar_popup', 'norosi_config', 'user_state_update'] as const)(
    'suppressed event %s pushes nothing — not even count-only — and never runs the sanitizer',
    (eventName) => {
      if (eventName === 'mint_blocked_ar_popup') {
        tracker.track(eventName, {
          flow: 'new',
          connector_id_live: 'baseAccount',
          connector_id_hint: null,
          is_connected: true,
        });
      } else if (eventName === 'norosi_config') {
        tracker.track(eventName, {
          app_version: '1.0.0',
          environment: 'production',
          chain_id: 137,
          network: 'polygon',
          contract_address: ADDR,
        });
      } else {
        tracker.track(eventName, { wallet_connected: true, wallet_address_hash: 'deadbeef' });
      }

      expect(window.dataLayer).toHaveLength(0);
      expect(routeMock).not.toHaveBeenCalled();
    },
  );

  it('attaches sanitized page context to EVERY event (canonical origin, template path, fixed title)', () => {
    setPath(`/item/polygon/${ADDR}/35678900001396789`);
    setReferrer('https://norosi.xyz/@35.681236,139.767125,16z');

    tracker.track('detail_view', { token_id: '35678900001396789', duration_sec: 12, tree_id: 't' });

    const ev = window.dataLayer![0];
    expect(ev).toMatchObject({
      event: 'detail_view',
      duration_sec: 12,
      page_location: `${PRODUCTION_ANALYTICS_ORIGIN}/item/:chain/:contract/:token`,
      page_title: 'Item',
      page_referrer: `${PRODUCTION_ANALYTICS_ORIGIN}/`,
    });
    expect(ev).not.toHaveProperty('token_id');
    expect(ev).not.toHaveProperty('tree_id');
    expect(JSON.stringify(ev)).not.toContain(ADDR);
  });

  it('page_location never contains query strings or hashes even when the location carries them', () => {
    setPath('/@35.681236,139.767125?tokenId=123&user=0xabc#secret');
    expect(window.location.search).toBe('?tokenId=123&user=0xabc'); // jsdom really carries them

    tracker.track('map_view', { duration_sec: 3, viewport_zoom: 15 });

    const ev = window.dataLayer![0];
    expect(ev.page_location).toBe(`${PRODUCTION_ANALYTICS_ORIGIN}/`);
    expect(String(ev.page_location)).not.toContain('?');
    expect(String(ev.page_location)).not.toContain('#');
  });

  it('page_view: the caller-supplied raw page_path is overwritten with the template', () => {
    setPath(`/collection/${ADDR}`);

    tracker.track('page_view', {
      page_path: `/collection/${ADDR}`,
      page_title: `Collection — ${ADDR.slice(0, 6)}`,
    });

    const ev = window.dataLayer![0];
    expect(ev.page_path).toBe('/collection/:address');
    expect(ev.page_title).toBe('Collection');
    expect(JSON.stringify(ev)).not.toContain(ADDR);
  });

  it('normalizes allowlisted values to fixed enums (no free text passes through)', () => {
    tracker.track('wallet_connected', {
      wallet_type: 'MetaMask',
      chain_id: 137,
      network: 'polygon_amoy',
    });
    tracker.track('map_error', {
      component: 'WebGL context lost: https://example.com',
      error_message: 'raw message with 0xdeadbeef',
      error_id: 'err_123',
    });

    const [walletEv, mapEv] = window.dataLayer!;
    expect(walletEv).toMatchObject({ wallet_type: 'metamask', chain_id: 137, network: 'other' });
    // map_error: only the normalized component survives — never the raw
    // message or error id (MapErrorBoundary passes the full typed payload).
    expect(mapEv).toMatchObject({ event: 'map_error', component: 'other' });
    expect(mapEv).not.toHaveProperty('error_message');
    expect(mapEv).not.toHaveProperty('error_id');
  });

  it('research identity never reaches the production payload (enrichment runs, allowlist drops it)', () => {
    localStorage.setItem('norosi_participant_id', 'P001');
    localStorage.setItem('norosi_experiment_condition', 'A');

    tracker.track('ar_view', { duration_sec: 4 });

    const ev = window.dataLayer![0];
    expect(ev).toMatchObject({ event: 'ar_view', duration_sec: 4 });
    expect(ev).not.toHaveProperty('participant_id');
    expect(ev).not.toHaveProperty('experiment_condition');
    expect(ev).not.toHaveProperty('order_position');
  });

  it('soft navigations chain the referrer from the previous sanitized route, not document.referrer', () => {
    // document.referrer never changes on history.pushState — after an
    // external landing it would otherwise stick to that origin for the whole
    // tab (Codex review on PR #320). The tracker must chain: landing
    // page_view carries the sanitized external referrer; each subsequent
    // page_view carries the PREVIOUS route's template.
    setReferrer('https://example.com/articles/nft?user=123');

    setPath(`/collection/${ADDR}`);
    tracker.track('page_view', { page_path: `/collection/${ADDR}`, page_title: 't' });

    setPath('/ar');
    tracker.track('page_view', { page_path: '/ar', page_title: 't' });

    // An event on the current (/ar) page shares that page's referrer.
    tracker.track('ar_view', { duration_sec: 7 });

    const [landing, second, arView] = window.dataLayer!;
    expect(landing.page_referrer).toBe('https://example.com'); // origin only
    expect(second.page_referrer).toBe(`${PRODUCTION_ANALYTICS_ORIGIN}/collection/:address`);
    expect(arView.page_referrer).toBe(`${PRODUCTION_ANALYTICS_ORIGIN}/collection/:address`);
    expect(arView.page_location).toBe(`${PRODUCTION_ANALYTICS_ORIGIN}/ar`);
  });

  it('cleanup-fired timed events keep the page they measured, not the navigation destination', () => {
    // useTimingTracker emits duration events (detail_view / map_view / …) in
    // effect CLEANUP: during a client-side navigation window.location can
    // already be the destination while the old page unmounts (Codex review
    // on PR #320). React runs the old page's cleanup before the new page's
    // page_view effect, so the tracker's captured route must still be the
    // OLD page here.
    setPath(`/item/polygon/${ADDR}/35678900001396789`);
    tracker.track('page_view', { page_path: `/item/polygon/${ADDR}/1`, page_title: 't' });

    // Navigation begins: URL is already the destination, but the new page's
    // page_view has not fired yet — exactly when the cleanup runs.
    setPath('/');
    tracker.track('detail_view', { token_id: '1', duration_sec: 42, tree_id: 't' });

    const detail = window.dataLayer!.at(-1)!;
    expect(detail.page_location).toBe(
      `${PRODUCTION_ANALYTICS_ORIGIN}/item/:chain/:contract/:token`,
    );
    expect(detail.page_title).toBe('Item');

    // The destination's own page_view then re-captures the new route.
    tracker.track('page_view', { page_path: '/', page_title: 't' });
    tracker.track('map_view', { duration_sec: 1, viewport_zoom: 10 });
    expect(window.dataLayer!.at(-1)!.page_location).toBe(`${PRODUCTION_ANALYTICS_ORIGIN}/`);
  });

  it('external referrer is reduced to its origin; invalid referrer to empty string', () => {
    setReferrer('https://example.com/articles/nft?user=123');
    tracker.track('ar_view', { duration_sec: 1 });
    expect(window.dataLayer![0].page_referrer).toBe('https://example.com');

    window.dataLayer = [];
    __resetDataLayerKeyTracking();
    setReferrer('not a url');
    tracker.track('ar_view', { duration_sec: 1 });
    expect(window.dataLayer![0].page_referrer).toBe('');
  });
});

// The SSR no-op contract is proven in tracker.ssr.test.ts under a REAL node
// environment (no jsdom window) — deleting jsdom's window in-place is not
// reliable, so it is not simulated here.
