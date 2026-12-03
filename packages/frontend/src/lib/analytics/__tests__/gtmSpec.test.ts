import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EVENTS } from '../constants';

/**
 * Guards the GTM container specs (analytics/gtm/*.spec.json) against drift from
 * the app's event registry (constants.ts `EVENTS` ↔ types.ts `NorosiEventMap`).
 * Without this, a container could silently miss an event tag, drop a param, or
 * (for production) leak research-only identity onto the public property.
 *
 * The specs live at the repo root, outside this package, so read them via the
 * filesystem rather than importing across the package boundary.
 */
const GTM_DIR = resolve(__dirname, '../../../../../../analytics/gtm');
const readSpec = (file: string) =>
  JSON.parse(readFileSync(resolve(GTM_DIR, file), 'utf8')) as {
    reconcile?: string;
    createConfigTag?: boolean;
    requireDraftOnly?: boolean;
    commonEventParams: string[];
    userProperties: string[];
    events: Record<string, string[]>;
    ga4: { propertyId: string; dimensions: [string, string][]; metrics: [string, string][] };
  };

const research = readSpec('research-container.spec.json');
const production = readSpec('production-container.spec.json');

// Internal events with no call sites — intentionally omitted from BOTH containers.
const INTERNAL_EVENTS = ['norosi_config', 'user_state_update'];
const RESEARCH_ONLY_PARAMS = ['participant_id', 'experiment_condition', 'order_position'];

// Issue #156 PR-B: values production analytics must NEVER receive — public
// pseudonymous identifiers unnecessary for usage measurement (token_id
// reversibly decodes to exact coordinates), free-text diagnostics, and
// research identity. Data minimization, not secrecy: the tracker's per-event
// allowlist drops them before the dataLayer, and the spec must not wire them.
const PROD_FORBIDDEN_PARAMS = [
  'token_id',
  'ref_token_id',
  'tree_id',
  'tx_hash',
  'error_message',
  'error_id',
  ...RESEARCH_ONLY_PARAMS,
];

// Mirror of tracker.ts PRODUCTION_EVENT_ALLOWLIST for the spec side: the GTM
// container must not wire params the tracker never sends (and vice versa).
// page_view carries no separate page_path param — GA4's standard Page path
// derives from the sanitized page_location in commonEventParams, so a stale
// old-frontend + new-GTM mix can never forward a raw path.
const PROD_EVENT_PARAMS: Record<string, string[]> = {
  page_view: [],
  wallet_connected: ['wallet_type', 'chain_id', 'network'],
  wallet_disconnected: ['chain_id'],
  mint_dialog_opened: ['mint_type', 'has_parent_ref'],
  mint_submitted: ['mint_type', 'color_index', 'has_reference', 'ref_choice_type'],
  mint_confirmed: ['mint_type', 'mint_latency_sec', 'color_index', 'generation'],
  mint_error: ['error_type', 'mint_type'],
  signal_posted: ['has_parent', 'parent_type'],
  mint_blocked_ar_popup: [], // count-only historical tag; the tracker suppresses it on production
  detail_view: ['duration_sec'],
  map_view: ['duration_sec', 'viewport_zoom'],
  ar_view: ['duration_sec'],
  network_view: ['duration_sec', 'total_tokens'],
  submit_latency: ['duration_sec', 'mint_type'],
  ref_choice: ['ref_type'],
  view_mode_changed: ['from_mode', 'to_mode', 'ar_engine'],
  nft_selected_on_map: [],
  map_error: ['component'],
  auth_failed: ['step'],
};

const PROD_COMMON_CONTEXT = ['page_location', 'page_title', 'page_referrer'];

const trackedEventNames = Object.values(EVENTS).filter((e) => !INTERNAL_EVENTS.includes(e));
const sorted = (a: string[]) => [...a].sort();

describe('GTM container specs ↔ NorosiEventMap parity', () => {
  it('research spec wires every tracked event (EVENTS minus internal)', () => {
    expect(sorted(Object.keys(research.events))).toEqual(sorted(trackedEventNames));
  });

  it('production spec wires every tracked event, INCLUDING the manual page_view (PR-B)', () => {
    // page_view is now a managed tag: the frontend sends one sanitized manual
    // page_view per navigation and the Google tag runs send_page_view=false.
    expect(sorted(Object.keys(production.events))).toEqual(sorted(trackedEventNames));
  });

  it('neither spec includes internal-only events', () => {
    for (const e of INTERNAL_EVENTS) {
      expect(Object.keys(research.events)).not.toContain(e);
      expect(Object.keys(production.events)).not.toContain(e);
    }
  });

  it('every EVENTS value is covered by both specs, except documented omissions', () => {
    for (const name of Object.values(EVENTS)) {
      if (INTERNAL_EVENTS.includes(name)) continue;
      expect(production.events[name]).toBeDefined();
      expect(research.events[name]).toBeDefined();
    }
  });
});

describe('production spec allowlist (Issue #156 PR-B — own allowlist, NOT research parity)', () => {
  it('wires exactly the production per-event allowlist', () => {
    expect(Object.keys(production.events).sort()).toEqual(Object.keys(PROD_EVENT_PARAMS).sort());
    for (const [event, params] of Object.entries(PROD_EVENT_PARAMS)) {
      expect({ event, params: production.events[event] }).toEqual({ event, params });
    }
  });

  it('carries the sanitized page context as commonEventParams on every tag', () => {
    expect(production.commonEventParams).toEqual(PROD_COMMON_CONTEXT);
  });

  it('never overlaps event params with commonEventParams (would duplicate GTM table rows)', () => {
    for (const [event, params] of Object.entries(production.events)) {
      for (const p of params) {
        expect({ event, param: p, overlap: PROD_COMMON_CONTEXT.includes(p) }).toEqual({
          event,
          param: p,
          overlap: false,
        });
      }
    }
  });

  it('forbids identifier / free-text / research params everywhere in the spec', () => {
    const wired = new Set<string>(production.commonEventParams);
    for (const params of Object.values(production.events)) params.forEach((p) => wired.add(p));
    for (const forbidden of PROD_FORBIDDEN_PARAMS) {
      expect({ forbidden, wired: wired.has(forbidden) }).toEqual({ forbidden, wired: false });
    }
  });
});

describe('production spec safety (no research identity on the public property)', () => {
  it('has empty userProperties', () => {
    expect(production.userProperties).toEqual([]);
  });

  it('uses managed reconcile and does not create a config tag', () => {
    expect(production.reconcile).toBe('managed');
    expect(production.createConfigTag).toBe(false);
  });

  it('requires --draft-only for the builder (fail-closed auto-publish — Codex P1 on PR #320)', () => {
    // Publishing the new manual page_view tag without the manual Google-tag
    // edit (send_page_view=false + fail-closed defaults) would double-count
    // page views and keep raw automatic page_location flowing. The research
    // spec is untouched and must NOT gain this flag.
    expect(production.requireDraftOnly).toBe(true);
    expect(research.requireDraftOnly).toBeUndefined();
  });

  it('targets the production property and excludes forbidden dimensions', () => {
    expect(production.ga4.propertyId).toBe('531362028');
    const dimNames = production.ga4.dimensions.map(([name]) => name);
    for (const param of PROD_FORBIDDEN_PARAMS) {
      expect(dimNames).not.toContain(param);
    }
  });

  it('only declares dimensions/metrics for params it actually emits', () => {
    const emitted = new Set<string>(production.commonEventParams);
    for (const params of Object.values(production.events)) params.forEach((p) => emitted.add(p));
    for (const [name] of production.ga4.dimensions) expect(emitted.has(name)).toBe(true);
    for (const [name] of production.ga4.metrics) expect(emitted.has(name)).toBe(true);
  });
});

describe('research spec safety (identity intact)', () => {
  it('keeps the research identity params', () => {
    expect(research.commonEventParams).toEqual(RESEARCH_ONLY_PARAMS);
    expect(research.userProperties).toEqual(['participant_id']);
    expect(research.ga4.propertyId).toBe('542127519');
  });
});
