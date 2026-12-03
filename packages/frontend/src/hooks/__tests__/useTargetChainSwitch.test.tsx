import { renderHook, act } from '@testing-library/react';
import { useSwitchChain } from 'wagmi';
import { getAccount, getChainId as coreGetChainId } from '@wagmi/core';
import { getChainId } from '@/lib/chain/chainUtils';
import {
  useTargetChainSwitch,
  TARGET_CHAIN_SWITCH_TIMING,
  __resetSwitchFlightForTests,
} from '../useTargetChainSwitch';

/* eslint-disable no-var */
var mockAddToast: jest.Mock;
/* eslint-enable no-var */
jest.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));

const TARGET = getChainId(); // 80002 (テスト環境の deploy target)
const WRONG_CHAIN = 137;
const { REVERIFY_MS, POLL_MS } = TARGET_CHAIN_SWITCH_TIMING;

const setSwitch = (switchChainAsync: jest.Mock) => {
  (useSwitchChain as jest.Mock).mockReturnValue({ switchChainAsync, isPending: false });
};

/**
 * 接続チェーン = getAccount(config).chainId（connection の実チェーン）。
 * ※ @wagmi/core の getChainId(config) は「アプリ側の設定チェーン」で、単一チェーン
 *   構成では常に TARGET（beforeEach で固定）。ウォレットのチェーンとして
 *   モックしてはならない（#328 の恒真バグを隠す）。
 */
const setWalletChain = (chainId: number | undefined) => {
  (getAccount as jest.Mock).mockImplementation(() => ({
    isConnected: chainId !== undefined,
    address: '0xabc',
    chainId,
    chain: undefined,
    status: chainId !== undefined ? ('connected' as const) : ('disconnected' as const),
    connector: undefined,
  }));
};

const flush = () => act(async () => void (await jest.advanceTimersByTimeAsync(0)));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  __resetSwitchFlightForTests();
  mockAddToast = jest.fn();
  (coreGetChainId as jest.Mock).mockReset().mockReturnValue(TARGET); // 設定チェーンは常に target
  (getAccount as jest.Mock).mockReset();
  setWalletChain(WRONG_CHAIN);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useTargetChainSwitch', () => {
  it('resolve: switchChainAsync を target chainId で 1 回呼び、トーストなしで idle に戻る', async () => {
    const switchChainAsync = jest.fn().mockResolvedValue(undefined);
    setSwitch(switchChainAsync);
    const { result } = renderHook(() => useTargetChainSwitch());

    await act(async () => {
      await result.current.onSwitchNetwork();
    });

    expect(switchChainAsync).toHaveBeenCalledTimes(1);
    expect(switchChainAsync).toHaveBeenCalledWith({ chainId: TARGET });
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(result.current.isSwitching).toBe(false);
  });

  it('モジュール共有: 別インスタンスから同時に呼んでも 1 回、busy も全インスタンスで共有', async () => {
    let resolveSwitch: () => void = () => {};
    const switchChainAsync = jest.fn(() => new Promise<void>((r) => (resolveSwitch = r)));
    setSwitch(switchChainAsync);
    const a = renderHook(() => useTargetChainSwitch());
    const b = renderHook(() => useTargetChainSwitch());

    let p1: Promise<void> = Promise.resolve();
    act(() => {
      p1 = a.result.current.onSwitchNetwork();
    });
    // Codex(f30aab4)対応: 非発火インスタンスも busy を映す（押せるのに無反応を防ぐ）
    expect(a.result.current.isSwitching).toBe(true);
    expect(b.result.current.isSwitching).toBe(true);

    await act(async () => {
      const p2 = b.result.current.onSwitchNetwork(); // 共有ロックで弾かれる
      resolveSwitch();
      await Promise.all([p1, p2]);
    });

    expect(switchChainAsync).toHaveBeenCalledTimes(1);
    expect(a.result.current.isSwitching).toBe(false);
    expect(b.result.current.isSwitching).toBe(false);
  });

  it('切替非対応コネクタは即 warning Toast（再確認しない）', async () => {
    setSwitch(jest.fn().mockRejectedValue({ name: 'SwitchChainNotSupportedError' }));
    const { result } = renderHook(() => useTargetChainSwitch());

    await act(async () => {
      await result.current.onSwitchNetwork();
    });

    expect(mockAddToast).toHaveBeenCalledTimes(1);
    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
  });

  it('ユーザー拒否は無音（直接 / cause ラップの両方、再確認もしない）', async () => {
    const rejections = [
      { name: 'UserRejectedRequestError' },
      Object.assign(new Error('outer'), { cause: { name: 'UserRejectedRequestError' } }),
    ];
    for (const err of rejections) {
      mockAddToast.mockClear();
      setSwitch(jest.fn().mockRejectedValue(err));
      const { result } = renderHook(() => useTargetChainSwitch());
      await act(async () => {
        await result.current.onSwitchNetwork();
      });
      expect(mockAddToast).not.toHaveBeenCalled();
      expect(result.current.isSwitching).toBe(false);
    }
  });

  it('reject-but-succeed: reject 後 REVERIFY 以内に connection が target へ同期したら無音成功', async () => {
    setSwitch(jest.fn().mockRejectedValue(new Error('confirmation timed out')));
    const { result } = renderHook(() => useTargetChainSwitch());

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await flush();

    // 実際には切替済み → 再確認ポーリング中に connection が同期
    setWalletChain(TARGET);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(POLL_MS);
      await p;
    });

    expect(mockAddToast).not.toHaveBeenCalled();
    expect(result.current.isSwitching).toBe(false);
  });

  it('真の失敗: reject 後 REVERIFY 経過しても未同期なら error Toast を 1 回', async () => {
    // 単一チェーン構成の恒等: 設定チェーン読取は常に target。それでも connection が
    // 未同期なら誤成功にせず error を出す（#328 恒真バグの回帰ガード）。
    expect((coreGetChainId as jest.Mock)()).toBe(TARGET);
    setSwitch(jest.fn().mockRejectedValue(new Error('boom')));
    setWalletChain(WRONG_CHAIN);
    const { result } = renderHook(() => useTargetChainSwitch());

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REVERIFY_MS + POLL_MS);
      await p;
    });

    expect(mockAddToast).toHaveBeenCalledTimes(1);
    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(result.current.isSwitching).toBe(false);
  });

  it('失敗後もロック解除で再実行できる', async () => {
    const switchChainAsync = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);
    setSwitch(switchChainAsync);
    setWalletChain(WRONG_CHAIN);
    const { result } = renderHook(() => useTargetChainSwitch());

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REVERIFY_MS + POLL_MS);
      await p;
    });
    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));

    await act(async () => {
      await result.current.onSwitchNetwork();
    });
    expect(switchChainAsync).toHaveBeenCalledTimes(2);
    expect(result.current.isSwitching).toBe(false);
  });

  it('unmount で再確認を止め、トーストも出さない', async () => {
    setSwitch(jest.fn().mockRejectedValue(new Error('boom')));
    setWalletChain(WRONG_CHAIN);
    const { result, unmount } = renderHook(() => useTargetChainSwitch());

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await flush();
    unmount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REVERIFY_MS + POLL_MS);
      await p;
    });

    expect(mockAddToast).not.toHaveBeenCalled();
  });
});
