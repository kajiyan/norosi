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
const retryMetaMaskHandoffMock = jest.fn();
const dismissMetaMaskHandoffMock = jest.fn();
jest.mock('@/lib/wallet/metaMaskHandoff', () => ({
  beginMetaMaskRequest: () => 7,
  retryMetaMaskHandoff: (token?: number) => retryMetaMaskHandoffMock(token),
  dismissMetaMaskHandoff: (token?: number) => dismissMetaMaskHandoffMock(token),
}));

const TARGET = getChainId(); // 80002 (テスト環境の deploy target)
const WRONG_CHAIN = 137;
const { REVERIFY_MS, POLL_MS, WAIT_CEILING_MS } = TARGET_CHAIN_SWITCH_TIMING;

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

  it('SDK の応答が返らなくても connection が target に同期したらロック解除（トーストなし）', async () => {
    // モバイルでディープリンクが落ちた形: ウォレット側では切替済みだが切替要求は永久 pending
    let rejectSwitch!: (err: Error) => void;
    const pending = new Promise<void>((_, reject) => {
      rejectSwitch = reject;
    });
    setSwitch(jest.fn().mockReturnValue(pending));
    const { result } = renderHook(() => useTargetChainSwitch());

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await flush();
    expect(result.current.isSwitching).toBe(true);

    setWalletChain(TARGET);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(POLL_MS);
      await p;
    });
    expect(result.current.isSwitching).toBe(false);
    expect(mockAddToast).not.toHaveBeenCalled();

    // 遅れて届いた reject は無視される（unhandled にもならない）
    await act(async () => {
      rejectSwitch(new Error('late'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('応答も同期も無いまま WAIT_CEILING_MS を超えたら warning トーストでロック解除（永久ロックしない）', async () => {
    setSwitch(jest.fn().mockReturnValue(new Promise<void>(() => {})));
    const { result } = renderHook(() => useTargetChainSwitch());

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await flush();
    expect(result.current.isSwitching).toBe(true);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(WAIT_CEILING_MS);
      await p;
    });
    expect(result.current.isSwitching).toBe(false);
    expect(mockAddToast).toHaveBeenCalledTimes(1);
    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
  });

  it('上限後の再タップは新しい要求を出さず同じ要求を待ち直し、ウォレットを前面に出す（二重プロンプトにしない）', async () => {
    let resolveSwitch!: () => void;
    const switchChainAsync = jest.fn().mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSwitch = resolve;
      }),
    );
    setSwitch(switchChainAsync);
    const { result } = renderHook(() => useTargetChainSwitch());

    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.onSwitchNetwork();
    });
    await flush();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(WAIT_CEILING_MS);
      await first;
    });
    expect(result.current.isSwitching).toBe(false);
    expect(mockAddToast).toHaveBeenCalledTimes(1);

    let second: Promise<void> = Promise.resolve();
    act(() => {
      second = result.current.onSwitchNetwork();
    });
    await flush();
    expect(switchChainAsync).toHaveBeenCalledTimes(1);
    expect(retryMetaMaskHandoffMock).toHaveBeenCalledTimes(1);
    expect(retryMetaMaskHandoffMock).toHaveBeenCalledWith(7); // this request's own card
    expect(result.current.isSwitching).toBe(true);

    // The wallet finally answers the ORIGINAL request: the re-wait ends cleanly.
    await act(async () => {
      resolveSwitch();
      await jest.advanceTimersByTimeAsync(0);
      await second;
    });
    expect(result.current.isSwitching).toBe(false);
    expect(mockAddToast).toHaveBeenCalledTimes(1); // no error toast
  });

  it('同期で到達したら要求は終わり: カードを消し、ウォレットが再び外れた後のタップは新しい要求を出す', async () => {
    const switchChainAsync = jest.fn().mockReturnValue(new Promise<void>(() => {})); // SDK silent
    setSwitch(switchChainAsync);
    const { result } = renderHook(() => useTargetChainSwitch());

    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.onSwitchNetwork();
    });
    await flush();
    setWalletChain(TARGET);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(POLL_MS);
      await first;
    });
    expect(result.current.isSwitching).toBe(false);
    expect(dismissMetaMaskHandoffMock).toHaveBeenCalledWith(7);

    // The wallet moves off the target again while the first SDK answer never came: the
    // next tap must ask the wallet anew (the old request is not reused).
    setWalletChain(WRONG_CHAIN);
    act(() => {
      void result.current.onSwitchNetwork();
    });
    await flush();
    expect(switchChainAsync).toHaveBeenCalledTimes(2);
    expect(result.current.isSwitching).toBe(true);
  });

  // One hook per case: onSwitchNetwork captures switchChainAsync at render time, so a
  // later setSwitch() would not reach an already-rendered hook.
  it('resolve で応答したらカードを消す', async () => {
    setSwitch(jest.fn().mockResolvedValue(undefined));
    const { result } = renderHook(() => useTargetChainSwitch());
    await act(async () => {
      await result.current.onSwitchNetwork();
    });
    expect(dismissMetaMaskHandoffMock).toHaveBeenCalledWith(7);
  });

  it('reject で応答してもカードを消す', async () => {
    setSwitch(jest.fn().mockRejectedValue(new Error('boom')));
    const { result } = renderHook(() => useTargetChainSwitch());
    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(REVERIFY_MS + POLL_MS);
      await p;
    });
    expect(dismissMetaMaskHandoffMock).toHaveBeenCalledWith(7);
  });

  it('上限で待ちを打ち切ってもカードは残す（要求はまだ MetaMask に残っている）', async () => {
    setSwitch(jest.fn().mockReturnValue(new Promise<void>(() => {})));
    const { result } = renderHook(() => useTargetChainSwitch());
    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = result.current.onSwitchNetwork();
    });
    await flush();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(WAIT_CEILING_MS);
      await p;
    });
    expect(dismissMetaMaskHandoffMock).not.toHaveBeenCalled();
  });

  it('connection が既に target なら要求を出さない（古い wrong-network UI からのタップ）', async () => {
    const switchChainAsync = jest.fn().mockResolvedValue(undefined);
    setSwitch(switchChainAsync);
    setWalletChain(TARGET);
    const { result } = renderHook(() => useTargetChainSwitch());

    await act(async () => {
      await result.current.onSwitchNetwork();
    });
    expect(switchChainAsync).not.toHaveBeenCalled();
    expect(result.current.isSwitching).toBe(false);
    expect(mockAddToast).not.toHaveBeenCalled();
  });
});
