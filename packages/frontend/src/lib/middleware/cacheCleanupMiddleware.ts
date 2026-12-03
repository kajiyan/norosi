import { Middleware, isAction } from '@reduxjs/toolkit';
import { performCacheCleanup } from '../slices/nftMapCacheSlice';
import { cleanupIndexedDB } from '../slices/nftMapSlice';
import { selectViewMode } from '../slices/sensorSlice';
import { CACHE_CONFIG } from '@/config/cacheConstants';
import { createLogger } from '@/utils/logger';
import debounce from 'lodash.debounce';

const log = createLogger('cacheCleanup');

/**
 * AR view では SkySeg worker が main thread の I/O (postMessage 配送) に
 * latency 敏感に依存している。30 秒間隔の Redux/IndexedDB cleanup dispatch は
 * 結果として `cacheCleanupMiddleware` → `performCacheCleanup` → React
 * subscribers の re-render burst を引き起こし、main thread が数百 ms 詰まると
 * worker からの postMessage 結果が timeout 内に届かず、SkySeg の restart 連鎖
 * を誘発する (PR #88 検証ログで実証済み)。
 *
 * AR view 中は periodic cleanup を skip して main thread の slack を維持し、
 * AR view から出た直後に 1 回だけ catch-up cleanup を走らせて累積メモリを
 * 解消する。debounced cleanup (fetch / viewport 起点) は維持する — これらは
 * 既存ユーザー操作と同期しており新規 jank を生まないため。
 */
type RootStateShape =
  ReturnType<typeof selectViewMode> extends string ? Parameters<typeof selectViewMode>[0] : never;
const isARViewActive = (store: { getState: () => unknown }): boolean => {
  try {
    return selectViewMode(store.getState() as RootStateShape) === 'ar';
  } catch {
    return false;
  }
};

/**
 * Check if we're in a browser environment
 */
const isBrowser = typeof window !== 'undefined';

/**
 * Middleware to automatically trigger cache cleanup
 *
 * Triggers:
 * 1. After successful token fetch (debounced)
 * 2. After viewport updates (debounced)
 * 3. Periodic cleanup every 30s (Redux + IndexedDB)
 *
 * NOTE: All timers are only created in browser environment (not during SSR)
 */
export const cacheCleanupMiddleware: Middleware = (store) => {
  // Only initialize timers in browser environment
  if (!isBrowser) {
    // Return pass-through middleware for SSR
    return (next) => (action) => next(action);
  }

  // Debounced cleanup function
  const debouncedCleanup = debounce(() => {
    log.debug('Triggering debounced cleanup');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store.dispatch(performCacheCleanup() as any);
  }, CACHE_CONFIG.CLEANUP_DEBOUNCE_MS);

  // Periodic cleanup timer (Redux memory).
  // AR view 中は SkySeg main-thread latency 保護のため skip。
  // AR view から出た直後の `setViewMode('map')` action 受信時に catch-up を 1 回走らせる
  // (下の middleware 本体参照)。
  const periodicCleanup = setInterval(() => {
    if (isARViewActive(store)) {
      log.debug('Periodic cleanup skipped (AR view active)');
      return;
    }
    log.debug('Triggering periodic cleanup');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store.dispatch(performCacheCleanup() as any);
  }, CACHE_CONFIG.PERIODIC_CLEANUP_INTERVAL_MS);

  // Periodic IndexedDB cleanup (every 5 minutes).
  // 5 分間隔で AR view 1 回の visit と被るのは確率的に低いが、被ったときの
  // 影響 (IndexedDB write は数百 ms 詰まる可能性) を避けるため AR view 中は skip。
  const indexedDBCleanup = setInterval(
    () => {
      if (isARViewActive(store)) {
        log.debug('IndexedDB cleanup skipped (AR view active)');
        return;
      }
      log.debug('Triggering IndexedDB cleanup');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      store.dispatch(cleanupIndexedDB() as any);
    },
    5 * 60 * 1000,
  ); // 5 minutes

  // Cleanup timers on app unload
  window.addEventListener('beforeunload', () => {
    clearInterval(periodicCleanup);
    clearInterval(indexedDBCleanup);
    debouncedCleanup.cancel();
  });

  return (next) => (action) => {
    // AR view → map view への遷移を検知して catch-up cleanup を 1 回走らせる。
    // AR 滞在中に skip された periodic cleanup の累積メモリを解消する。
    // setViewMode の reducer 適用 **後** に判定したいので、`next(action)` の後で
    // 現在 viewMode を再評価する。
    const wasARBeforeAction =
      isAction(action) && action.type === 'sensor/setViewMode' && isARViewActive(store);

    const result = next(action);

    if (isAction(action)) {
      // AR view を出た直後の catch-up: setViewMode reducer 後に viewMode を再評価
      if (action.type === 'sensor/setViewMode' && wasARBeforeAction && !isARViewActive(store)) {
        log.debug('AR view exited, scheduling catch-up cleanup');
        debouncedCleanup();
      }

      if (action.type === 'nftMap/fetchTokensForViewport/fulfilled') {
        log.debug('Fetch completed, scheduling cleanup');
        debouncedCleanup();
      }

      // Trigger cleanup after manual viewport updates
      if (action.type === 'nftMap/updateViewport') {
        log.debug('Viewport updated, scheduling cleanup');
        debouncedCleanup();
      }
    }

    return result;
  };
};
