/**
 * With nothing selected, your marker says a post now raises a new smoke (the
 * selected-smoke bubbles say "relay" / "can't see"). The bubble rides on your marker,
 * so it only re-fits when the map stops or resizes — never on every camera frame.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

// jsdom has no ResizeObserver (the bubble measures its width with one)
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// A 400×800 map container with your position projected at its centre
const container = document.createElement('div');
Object.defineProperty(container, 'clientWidth', { value: 400 });
Object.defineProperty(container, 'clientHeight', { value: 800 });
let projected = { x: 200, y: 400 };
const listeners: Record<string, Array<() => void>> = {};
let moving = false;
const map = {
  isMoving: () => moving,
  on: jest.fn((type: string, fn: () => void) => (listeners[type] ??= []).push(fn)),
  off: jest.fn(),
  getContainer: () => container,
  project: () => projected,
};
// Stable ref, as react-map-gl's
const mapRef = { getMap: () => map };
jest.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: mapRef }),
  Layer: () => null,
  Source: () => null,
}));

import { LightUpBubble, SightLine } from '../SightLine';

const you = { latitude: 35, longitude: 139 };
const BUBBLE = "Let's send up a smoke signal!";

beforeEach(() => {
  projected = { x: 200, y: 400 };
  moving = false;
  for (const key of Object.keys(listeners)) delete listeners[key];
  map.on.mockClear();
});

describe('LightUpBubble', () => {
  it('says "send up a smoke signal", as standing advice (not a live region)', () => {
    render(<LightUpBubble at={you} />);
    expect(screen.getByText(BUBBLE)).toBeInTheDocument();
    expect(screen.queryByRole('status', { hidden: true })).toBeNull();
  });

  it('updates when the map starts or stops moving, or resizes — not on every camera frame', () => {
    render(<LightUpBubble at={you} />);
    const events = map.on.mock.calls.map(([type]) => type);
    expect(events).toEqual(expect.arrayContaining(['movestart', 'moveend', 'resize']));
    expect(events).not.toContain('move');
  });

  it('at rest hides while your marker is outside the safe area; shows while the map moves', () => {
    projected = { x: -100, y: 400 };
    render(<LightUpBubble at={you} />);
    expect(screen.queryByText(BUBBLE)).toBeNull();

    // Moving (e.g. flying to your position): straight over you, no fit
    act(() => listeners.movestart.forEach((fn) => fn()));
    expect(screen.getByText(BUBBLE)).toBeInTheDocument();

    // Stops with you inside: shown
    projected = { x: 200, y: 400 };
    act(() => listeners.moveend.forEach((fn) => fn()));
    expect(screen.getByText(BUBBLE)).toBeInTheDocument();
  });

  it('shows at once when it appears mid-flight (e.g. flying to your position)', () => {
    moving = true;
    projected = { x: 10000, y: 400 };
    render(<LightUpBubble at={you} />);
    expect(screen.getByText(BUBBLE)).toBeInTheDocument();
  });
});

describe('SightLine — nothing selected', () => {
  it('draws nothing of its own (the bubble rides on your marker instead)', () => {
    const { container: root } = render(
      <SightLine
        from={you}
        to={null}
        distance={null}
        observerRange={1000}
        smokeReach={null}
        inSight={false}
        observerColor="#ffffff"
      />,
    );
    expect(root).toBeEmptyDOMElement();
  });
});
