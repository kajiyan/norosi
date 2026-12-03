import React from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import sensorReducer, { updateGpsPosition } from '@/lib/slices/sensorSlice';
import { render, act } from '@testing-library/react';
import { useMapLocationSync } from '@/hooks/useMapLocationSync';

function TestComp({
  mapRef,
  fly = false,
  onSyncComplete,
}: {
  mapRef: any;
  fly?: boolean;
  onSyncComplete?: () => void;
}) {
  useMapLocationSync(mapRef, { enabled: true, fly, onSyncComplete });
  return null;
}

/** A map whose moves end by hand: `arrive()` lands at the flight's target, `interrupt()`
 *  stops where it is. flyTo first stops the move in progress (maplibre's stop() fires its
 *  moveend at once, part-way), then starts its own. */
function fakeMap() {
  const listeners: Array<() => void> = [];
  let moving = false;
  let zoom = 16;
  let center = { lng: 139.767125, lat: 35.681236 };
  let target = center;
  const end = (arrived: boolean) => {
    moving = false;
    if (arrived) center = target;
    listeners.splice(0).forEach((fn) => fn());
  };
  const flyTo = jest.fn(({ center: [lng, lat] }: { center: [number, number] }) => {
    if (moving) end(false);
    target = { lng, lat };
    moving = true;
  });
  const map = {
    flyTo,
    easeTo: jest.fn(),
    getZoom: () => zoom,
    getCenter: () => center,
    isMoving: () => moving,
    once: (_type: string, fn: () => void) => listeners.push(fn),
  };
  return {
    map,
    flyTo,
    arrive: () => end(true),
    interrupt: () => end(false),
    startMove: () => (moving = true),
    setZoom: (z: number) => (zoom = z),
  };
}

describe('useMapLocationSync', () => {
  it('should call map.easeTo on GPS updates with good accuracy', () => {
    const easeTo = jest.fn();
    const flyTo = jest.fn();
    const mapObj = { easeTo, flyTo, getZoom: () => 16, isMoving: () => true, once: jest.fn() };
    const mapRef = { current: { getMap: () => mapObj } };

    const store = configureStore({ reducer: { sensor: sensorReducer } });
    render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} />
      </Provider>,
    );

    act(() => {
      store.dispatch(
        updateGpsPosition({
          latitude: 35.6584,
          longitude: 139.7454,
          accuracy: 20,
          timestamp: Date.now(),
          source: 'manual',
        }),
      );
    });

    expect(easeTo).toHaveBeenCalled();
    expect(flyTo).not.toHaveBeenCalled();
  });

  it('flies for a fixed time, however far the trip, so the move is seen to start at once', () => {
    const easeTo = jest.fn();
    const flyTo = jest.fn();
    const mapRef = {
      current: {
        getMap: () => ({ easeTo, flyTo, getZoom: () => 16, isMoving: () => true, once: jest.fn() }),
      },
    };

    const store = configureStore({ reducer: { sensor: sensorReducer } });
    render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly />
      </Provider>,
    );

    act(() => {
      store.dispatch(
        updateGpsPosition({
          latitude: 35.170915,
          longitude: 136.881537,
          accuracy: 20,
          timestamp: Date.now(),
          source: 'manual',
        }),
      );
    });

    expect(flyTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [136.881537, 35.170915], duration: 1500 }),
    );
    expect(flyTo.mock.calls[0][0]).not.toHaveProperty('speed');
    // Not essential: prefers-reduced-motion turns the flight into a jump
    expect(flyTo.mock.calls[0][0]).not.toHaveProperty('essential');
    expect(easeTo).not.toHaveBeenCalled();
  });

  it('moves for a coarse fix and again for a repeated one, so the locate button always answers', () => {
    const { map, flyTo } = fakeMap();
    const mapRef = { current: { getMap: () => map } };
    const store = configureStore({ reducer: { sensor: sensorReducer } });
    const { rerender } = render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly onSyncComplete={() => {}} />
      </Provider>,
    );
    const fix = {
      latitude: 35.170915,
      longitude: 136.881537,
      accuracy: 300, // indoors / network-based: worse than any accuracy threshold
      timestamp: 1700000000000,
      source: 'manual' as const,
    };

    act(() => {
      store.dispatch(updateGpsPosition(fix));
    });
    expect(flyTo).toHaveBeenCalledTimes(1);

    // The effect re-running for another reason (a new onSyncComplete) with the same fix
    // does not fly again
    rerender(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly onSyncComplete={() => {}} />
      </Provider>,
    );
    expect(flyTo).toHaveBeenCalledTimes(1);

    // The same fix fetched again (a cached one: same timestamp, new object) flies again
    act(() => {
      store.dispatch(updateGpsPosition({ ...fix }));
    });
    expect(flyTo).toHaveBeenCalledTimes(2);
  });

  const fix = (timestamp: number) => ({
    latitude: 35.170915,
    longitude: 136.881537,
    accuracy: 20,
    timestamp,
    source: 'manual' as const,
  });

  it('syncs when its own flight ends, not when it stops the move already in progress', () => {
    const { map, arrive, startMove } = fakeMap();
    const mapRef = { current: { getMap: () => map } };
    const onSyncComplete = jest.fn();
    const store = configureStore({ reducer: { sensor: sensorReducer } });
    render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly onSyncComplete={onSyncComplete} />
      </Provider>,
    );

    startMove(); // e.g. a mint dialog's requestMapCenter flight
    act(() => {
      store.dispatch(updateGpsPosition(fix(1)));
    });
    expect(onSyncComplete).not.toHaveBeenCalled(); // that flight's moveend is not ours

    arrive(); // this flight arrives
    expect(onSyncComplete).toHaveBeenCalledTimes(1);
  });

  it('syncs at once when the map jumped (reduced motion: nothing left moving)', () => {
    const map = {
      flyTo: jest.fn(),
      easeTo: jest.fn(),
      getZoom: () => 16,
      isMoving: () => false,
      once: jest.fn(),
    };
    const mapRef = { current: { getMap: () => map } };
    const onSyncComplete = jest.fn();
    const store = configureStore({ reducer: { sensor: sensorReducer } });
    render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly onSyncComplete={onSyncComplete} />
      </Provider>,
    );

    act(() => {
      store.dispatch(updateGpsPosition(fix(1)));
    });
    expect(onSyncComplete).toHaveBeenCalledTimes(1);
    expect(map.once).not.toHaveBeenCalled();
  });

  it('keeps the zoom it started at when pressed again mid-flight, not the bowed-out one', () => {
    const { map, flyTo, setZoom, arrive } = fakeMap();
    const mapRef = { current: { getMap: () => map } };
    const store = configureStore({ reducer: { sensor: sensorReducer } });
    render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly />
      </Provider>,
    );

    act(() => {
      store.dispatch(updateGpsPosition(fix(1)));
    });
    expect(flyTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 16 }));

    setZoom(12); // mid-flight, bowed out
    act(() => {
      store.dispatch(updateGpsPosition(fix(2))); // the second press
    });
    expect(flyTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 16 }));

    arrive(); // arrived; a later press starts from wherever the user leaves the map
    setZoom(10);
    act(() => {
      store.dispatch(updateGpsPosition(fix(3)));
    });
    expect(flyTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 10 }));
  });

  it('syncs only a flight that arrives: not one a newer fix or a drag stopped part-way', () => {
    const { map, arrive, interrupt } = fakeMap();
    const mapRef = { current: { getMap: () => map } };
    const onSyncComplete = jest.fn();
    const store = configureStore({ reducer: { sensor: sensorReducer } });
    render(
      <Provider store={store}>
        <TestComp mapRef={mapRef} fly onSyncComplete={onSyncComplete} />
      </Provider>,
    );

    act(() => {
      store.dispatch(updateGpsPosition(fix(1)));
    });
    act(() => {
      store.dispatch(updateGpsPosition(fix(2))); // pressed again mid-flight: the first stops
    });
    expect(onSyncComplete).not.toHaveBeenCalled();
    arrive();
    expect(onSyncComplete).toHaveBeenCalledTimes(1);

    act(() => {
      store.dispatch(updateGpsPosition({ ...fix(3), latitude: 35.2 }));
    });
    interrupt(); // the user drags: their own moveend fetches, not this
    expect(onSyncComplete).toHaveBeenCalledTimes(1);
  });
});
