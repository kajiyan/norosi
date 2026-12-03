/**
 * @fileoverview Activity-gated requestAnimationFrame loop
 *
 * HistoryCanvas の参照線は「要素が動いている間」だけ再描画が必要
 * （Swiper のドラッグ/スナップ、スクロール、リサイズ）。常時 rAF ループは
 * アイドル時にも canvas 再確保 + 全要素 getBoundingClientRect + 再描画を
 * 毎フレーム行い、iOS ではメインスレッドを Norosi2D の SVG フィルタと
 * 奪い合っていた。このループは kick() されている間だけ回り、
 * idleTimeoutMs 経過で自動停止する。
 *
 * raf/caf/now を注入可能にしてあるのは jsdom (fake timers) でのテスト用。
 */

export interface ActivityLoopOptions {
  /** 毎フレーム呼ばれる描画コールバック */
  onTick: () => void;
  /** 最後の kick からこの時間 (ms) 経過でループ停止 */
  idleTimeoutMs?: number;
  /** true を返す間はアクティブ扱いを維持する（例: CSS transition 進行中） */
  keepAlive?: () => boolean;
  raf?: (callback: FrameRequestCallback) => number;
  caf?: (handle: number) => void;
  now?: () => number;
}

export interface ActivityLoop {
  /** アクティビティを記録し、停止中ならループを開始する */
  kick: () => void;
  /** ループを即時停止する */
  stop: () => void;
  /** ループが動作中かどうか */
  isRunning: () => boolean;
}

const DEFAULT_IDLE_TIMEOUT_MS = 300;

export function createActivityLoop({
  onTick,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  keepAlive,
  raf = (callback) => window.requestAnimationFrame(callback),
  caf = (handle) => window.cancelAnimationFrame(handle),
  now = () => performance.now(),
}: ActivityLoopOptions): ActivityLoop {
  let handle: number | null = null;
  let lastActivity = 0;

  const loop = (): void => {
    onTick();

    if (keepAlive?.()) {
      lastActivity = now();
    }

    if (now() - lastActivity > idleTimeoutMs) {
      handle = null;
      return;
    }
    handle = raf(loop);
  };

  return {
    kick(): void {
      lastActivity = now();
      if (handle === null) {
        handle = raf(loop);
      }
    },
    stop(): void {
      if (handle !== null) {
        caf(handle);
        handle = null;
      }
    },
    isRunning(): boolean {
      return handle !== null;
    },
  };
}
