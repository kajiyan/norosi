import { configureStore } from '@reduxjs/toolkit';
import sensorReducer, {
  updateGpsPosition,
  setGpsError,
  setViewMode,
  selectGpsPosition,
  selectViewMode,
  selectGpsErrorKind,
  selectLocationFetchStatus,
  selectLocationUiStatus,
  type GpsPosition,
  type ViewMode,
} from '../sensorSlice';
import type { RootState } from '@/lib/store';

type TestStore = ReturnType<typeof configureStore<{ sensor: ReturnType<typeof sensorReducer> }>>;

describe('sensorSlice', () => {
  let store: TestStore;

  beforeEach(() => {
    store = configureStore({
      reducer: {
        sensor: sensorReducer,
      },
    });
  });

  describe('initial state', () => {
    it('should have correct initial state', () => {
      const state = store.getState().sensor;

      expect(state).toEqual({
        gpsPosition: null,
        gpsError: null,
        gpsErrorKind: null,
        locationFetchStatus: 'idle',
        isFetchingLocation: false,
        viewMode: 'map',
        shouldCenterMap: false,
        lastMapViewport: null,
        arPermissionDenied: false,
      });
    });
  });

  describe('GPS actions', () => {
    const mockGpsPosition: GpsPosition = {
      latitude: 35.6762,
      longitude: 139.6503,
      altitude: 40,
      accuracy: 10,
      timestamp: Date.now(),
    };

    describe('updateGpsPosition', () => {
      it('should update GPS position and clear error', () => {
        store.dispatch(setGpsError('Previous error'));
        store.dispatch(updateGpsPosition(mockGpsPosition));

        const state = store.getState().sensor;
        expect(state.gpsPosition).toEqual(mockGpsPosition);
        expect(state.gpsError).toBeNull();
      });

      it('should NOT touch gpsErrorKind / locationFetchStatus (thunk-owned)', () => {
        // AR watchPosition の成功が「モーダル自身の取得成功」を偽装しないこと
        const rejected = {
          type: 'sensor/fetchCurrentLocation/rejected',
          payload: { kind: 'timeout', message: 'timed out' },
          error: { message: 'timed out' },
          meta: { requestId: 'r1', arg: undefined, requestStatus: 'rejected' },
        };
        store.dispatch(rejected as never);
        expect(store.getState().sensor.gpsErrorKind).toBe('timeout');
        expect(store.getState().sensor.locationFetchStatus).toBe('failed');

        store.dispatch(updateGpsPosition(mockGpsPosition));
        expect(store.getState().sensor.gpsErrorKind).toBe('timeout');
        expect(store.getState().sensor.locationFetchStatus).toBe('failed');
      });

      it('should handle GPS position without altitude', () => {
        const positionWithoutAltitude: GpsPosition = {
          latitude: 35.6762,
          longitude: 139.6503,
          accuracy: 15,
          timestamp: Date.now(),
        };

        store.dispatch(updateGpsPosition(positionWithoutAltitude));

        const state = store.getState().sensor;
        expect(state.gpsPosition).toEqual(positionWithoutAltitude);
        expect(state.gpsPosition?.altitude).toBeUndefined();
      });
    });

    describe('setGpsError', () => {
      it('should set GPS error and preserve position', () => {
        store.dispatch(updateGpsPosition(mockGpsPosition));
        store.dispatch(setGpsError('Location timeout'));

        const state = store.getState().sensor;
        expect(state.gpsError).toBe('Location timeout');
        // Position is preserved on transient errors (timeout, unavailable)
        expect(state.gpsPosition).toEqual(mockGpsPosition);
      });

      it('should clear GPS error when setting null', () => {
        store.dispatch(setGpsError('Error'));
        store.dispatch(setGpsError(null));

        const state = store.getState().sensor;
        expect(state.gpsError).toBeNull();
      });

      it('should not clear position when setting null error', () => {
        store.dispatch(updateGpsPosition(mockGpsPosition));
        store.dispatch(setGpsError(null));

        const state = store.getState().sensor;
        expect(state.gpsPosition).toEqual(mockGpsPosition);
        expect(state.gpsError).toBeNull();
      });

      it('should NOT touch gpsErrorKind / locationFetchStatus (thunk-owned)', () => {
        // AR パスの setGpsError（文字列）が thunk 由来の構造化状態を消して
        // 送信ゲート（locationFetchStatus === 'succeeded'）を偽装しないこと
        const rejected = {
          type: 'sensor/fetchCurrentLocation/rejected',
          payload: { kind: 'permission-denied', message: 'denied' },
          error: { message: 'denied' },
          meta: { requestId: 'r1', arg: undefined, requestStatus: 'rejected' },
        };
        store.dispatch(rejected as never);
        expect(store.getState().sensor.gpsErrorKind).toBe('permission-denied');
        expect(store.getState().sensor.locationFetchStatus).toBe('failed');

        store.dispatch(setGpsError('Position unavailable'));
        expect(store.getState().sensor.gpsErrorKind).toBe('permission-denied');
        expect(store.getState().sensor.locationFetchStatus).toBe('failed');
        expect(store.getState().sensor.gpsError).toBe('Position unavailable');
      });
    });
  });

  describe('View mode actions', () => {
    describe('setViewMode', () => {
      it('should set view mode to AR', () => {
        store.dispatch(setViewMode('ar'));

        const state = store.getState().sensor;
        expect(state.viewMode).toBe('ar');
      });

      it('should set view mode to map', () => {
        store.dispatch(setViewMode('ar'));
        store.dispatch(setViewMode('map'));

        const state = store.getState().sensor;
        expect(state.viewMode).toBe('map');
      });
    });
  });

  describe('selectors', () => {
    const mockGpsPosition: GpsPosition = {
      latitude: 35.6762,
      longitude: 139.6503,
      altitude: 40,
      accuracy: 10,
      timestamp: Date.now(),
    };

    beforeEach(() => {
      store = configureStore({
        reducer: { sensor: sensorReducer },
        preloadedState: {
          sensor: {
            gpsPosition: mockGpsPosition,
            gpsError: 'GPS error',
            isFetchingLocation: false,
            viewMode: 'ar' as ViewMode,
            shouldCenterMap: false,
          },
        } as Parameters<typeof configureStore>[0]['preloadedState'],
      }) as TestStore;
    });

    describe('selectGpsPosition', () => {
      it('should return GPS position when available', () => {
        const position = selectGpsPosition(store.getState() as RootState);
        expect(position).toEqual(mockGpsPosition);
      });

      it('should return null when GPS position not available', () => {
        store = configureStore({
          reducer: { sensor: sensorReducer },
        });

        const position = selectGpsPosition(store.getState() as RootState);
        expect(position).toBeNull();
      });

      it('should handle missing sensor state gracefully', () => {
        const stateWithoutSensor = {} as RootState;
        const position = selectGpsPosition(stateWithoutSensor);
        expect(position).toBeNull();
      });
    });

    describe('selectViewMode', () => {
      it('should return current view mode', () => {
        const viewMode = selectViewMode(store.getState() as RootState);
        expect(viewMode).toBe('ar');
      });

      it('should return default map mode when not set', () => {
        store = configureStore({
          reducer: { sensor: sensorReducer },
        });

        const viewMode = selectViewMode(store.getState() as RootState);
        expect(viewMode).toBe('map');
      });

      it('should handle missing sensor state gracefully', () => {
        const stateWithoutSensor = {} as RootState;
        const viewMode = selectViewMode(stateWithoutSensor);
        expect(viewMode).toBe('map');
      });
    });

    describe('selectGpsErrorKind / selectLocationUiStatus', () => {
      const freshStore = () => configureStore({ reducer: { sensor: sensorReducer } });

      const applyRejected = (s: ReturnType<typeof freshStore>, kind: string) => {
        s.dispatch({
          type: 'sensor/fetchCurrentLocation/rejected',
          payload: { kind, message: kind },
          error: { message: kind },
          meta: { requestId: 'r1', arg: undefined, requestStatus: 'rejected' },
        } as never);
      };

      it('selectGpsErrorKind returns null initially and handles missing sensor state', () => {
        const s = freshStore();
        expect(selectGpsErrorKind(s.getState() as RootState)).toBeNull();
        expect(selectGpsErrorKind({} as RootState)).toBeNull();
      });

      it('returns requesting while fetching', () => {
        const s = freshStore();
        s.dispatch({
          type: 'sensor/fetchCurrentLocation/pending',
          meta: { requestId: 'r1', arg: undefined, requestStatus: 'pending' },
        } as never);
        expect(selectLocationUiStatus(s.getState() as RootState)).toBe('requesting');
      });

      it('returns requesting before first fetch (no position, no error)', () => {
        const s = freshStore();
        expect(selectLocationUiStatus(s.getState() as RootState)).toBe('requesting');
      });

      it('returns ready only after the thunk itself succeeded', () => {
        const s = freshStore();
        s.dispatch({
          type: 'sensor/fetchCurrentLocation/fulfilled',
          payload: { latitude: 35, longitude: 139, accuracy: 10, timestamp: 1720000000000 },
          meta: { requestId: 'r1', arg: undefined, requestStatus: 'fulfilled' },
        } as never);
        expect(selectLocationUiStatus(s.getState() as RootState)).toBe('ready');
        expect(selectLocationFetchStatus(s.getState() as RootState)).toBe('succeeded');
      });

      it('does NOT return ready for an AR-sourced position (updateGpsPosition only)', () => {
        // stale/AR 由来の座標では「Current location ready」と表示しない
        const s = freshStore();
        s.dispatch(
          updateGpsPosition({
            latitude: 35,
            longitude: 139,
            accuracy: 10,
            timestamp: Date.now(),
          }),
        );
        expect(selectLocationUiStatus(s.getState() as RootState)).toBe('requesting');
      });

      it('stays in the failed status when an AR error action follows a thunk failure', () => {
        // timeout → AR setGpsError の後も ready に化けないこと（送信ゲートと表示の一貫性）
        const s = freshStore();
        applyRejected(s, 'timeout');
        s.dispatch(setGpsError('Position unavailable'));
        expect(selectLocationUiStatus(s.getState() as RootState)).toBe('timeout-unavailable');
        expect(selectLocationFetchStatus(s.getState() as RootState)).toBe('failed');
      });

      it('maps error kinds to UI statuses', () => {
        const cases: Array<[string, string]> = [
          ['permission-denied', 'permission-denied'],
          ['permission-retryable', 'permission-retryable'],
          ['permission-ambiguous', 'permission-ambiguous'],
          ['unsupported', 'unsupported'],
          ['timeout', 'timeout-unavailable'],
          ['position-unavailable', 'timeout-unavailable'],
          ['unknown', 'timeout-unavailable'],
        ];
        for (const [kind, expected] of cases) {
          const s = freshStore();
          applyRejected(s, kind);
          expect(selectLocationUiStatus(s.getState() as RootState)).toBe(expected);
        }
      });
    });
  });

  describe('complex state interactions', () => {
    it('should handle multiple GPS updates correctly', () => {
      const position1: GpsPosition = {
        latitude: 35.6762,
        longitude: 139.6503,
        accuracy: 10,
        timestamp: Date.now(),
      };

      const position2: GpsPosition = {
        latitude: 35.68,
        longitude: 139.66,
        accuracy: 5,
        timestamp: Date.now() + 1000,
      };

      store.dispatch(updateGpsPosition(position1));
      store.dispatch(updateGpsPosition(position2));

      const state = store.getState().sensor;
      expect(state.gpsPosition).toEqual(position2);
      expect(state.gpsError).toBeNull();
    });

    it('should handle error then success flow', () => {
      const position: GpsPosition = {
        latitude: 35.6762,
        longitude: 139.6503,
        accuracy: 10,
        timestamp: Date.now(),
      };

      store.dispatch(setGpsError('Initial error'));
      expect(store.getState().sensor.gpsError).toBe('Initial error');
      expect(store.getState().sensor.gpsPosition).toBeNull();

      store.dispatch(updateGpsPosition(position));
      expect(store.getState().sensor.gpsPosition).toEqual(position);
      expect(store.getState().sensor.gpsError).toBeNull();
    });
  });
});
