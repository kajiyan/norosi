/**
 * @fileoverview Unit tests for the activity-gated rAF loop
 *
 * raf/caf/now を注入し、手動でフレームを進める（実 rAF/タイマー不要）
 */

import { createActivityLoop } from './activityLoop';

/**
 * 手動制御の rAF スタブ + クロック
 */
function createHarness() {
  let time = 0;
  let nextHandle = 1;
  const pending = new Map<number, FrameRequestCallback>();

  return {
    advance(ms: number) {
      time += ms;
    },
    /** 保留中のフレームを 1 回発火（発火前に ms だけ時間を進める） */
    frame(ms = 16) {
      time += ms;
      const entries = [...pending.entries()];
      pending.clear();
      entries.forEach(([, callback]) => callback(time));
    },
    pendingCount: () => pending.size,
    raf: (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      pending.set(handle, callback);
      return handle;
    },
    caf: (handle: number) => {
      pending.delete(handle);
    },
    now: () => time,
  };
}

describe('createActivityLoop', () => {
  it('does not run before the first kick', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    const loop = createActivityLoop({
      onTick,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    expect(loop.isRunning()).toBe(false);
    expect(harness.pendingCount()).toBe(0);
    expect(onTick).not.toHaveBeenCalled();
  });

  it('starts ticking on kick and stops after idleTimeoutMs', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    const loop = createActivityLoop({
      onTick,
      idleTimeoutMs: 100,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    loop.kick();
    expect(loop.isRunning()).toBe(true);

    harness.frame(16); // tick 1 (16ms 経過)
    harness.frame(16); // tick 2 (32ms)
    expect(onTick).toHaveBeenCalledTimes(2);
    expect(loop.isRunning()).toBe(true);

    harness.frame(100); // 最後の kick から 132ms > 100ms → このtickで停止
    expect(onTick).toHaveBeenCalledTimes(3);
    expect(loop.isRunning()).toBe(false);
    expect(harness.pendingCount()).toBe(0);
  });

  it('extends the active window when kicked during a run', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    const loop = createActivityLoop({
      onTick,
      idleTimeoutMs: 100,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    loop.kick();
    harness.frame(90); // 90ms: まだアクティブ
    loop.kick(); // 延長
    harness.frame(90); // 最後の kick から 90ms: まだアクティブ
    expect(loop.isRunning()).toBe(true);
    harness.frame(150); // 240ms > 100ms → 停止
    expect(loop.isRunning()).toBe(false);
  });

  it('does not double-start on repeated kicks', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    const loop = createActivityLoop({
      onTick,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    loop.kick();
    loop.kick();
    loop.kick();
    expect(harness.pendingCount()).toBe(1);

    harness.frame(16);
    expect(onTick).toHaveBeenCalledTimes(1);
  });

  it('stop() cancels the pending frame immediately', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    const loop = createActivityLoop({
      onTick,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    loop.kick();
    loop.stop();
    expect(loop.isRunning()).toBe(false);
    expect(harness.pendingCount()).toBe(0);

    harness.frame(16);
    expect(onTick).not.toHaveBeenCalled();
  });

  it('keepAlive keeps the loop running past idleTimeoutMs (CSS transition in flight)', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    let transitionRunning = true;
    const loop = createActivityLoop({
      onTick,
      idleTimeoutMs: 100,
      keepAlive: () => transitionRunning,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    loop.kick();
    harness.frame(200); // idleTimeoutMs 超過だが keepAlive 中
    harness.frame(200);
    expect(loop.isRunning()).toBe(true);

    transitionRunning = false;
    harness.frame(200); // keepAlive 解除後、超過分で停止
    expect(loop.isRunning()).toBe(false);
  });

  it('can be restarted after idling out', () => {
    const harness = createHarness();
    const onTick = jest.fn();
    const loop = createActivityLoop({
      onTick,
      idleTimeoutMs: 50,
      raf: harness.raf,
      caf: harness.caf,
      now: harness.now,
    });

    loop.kick();
    harness.frame(100); // 停止
    expect(loop.isRunning()).toBe(false);
    const ticksAfterFirstRun = onTick.mock.calls.length;

    loop.kick();
    expect(loop.isRunning()).toBe(true);
    harness.frame(16);
    expect(onTick.mock.calls.length).toBeGreaterThan(ticksAfterFirstRun);
  });
});
