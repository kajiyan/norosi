/**
 * useNorosi × writeContractAsync 直前の送信コンテキスト再検証（9巡目レビュー修正）。
 *
 * simulation / gas / fee の await 中に isStillValid が失効した場合、ウォレットへ
 * トランザクションを送らず MintingError('CANCELLED') で中断することを検証する
 * （relay では誤った親との参照が不可逆に mint されるため、write 直前の検証が必須）。
 */
import { renderHook } from '@testing-library/react';
import { useAccount, usePublicClient, useWalletClient, useWriteContract } from 'wagmi';

jest.mock('@/lib/contracts/devVersionCheck', () => ({ checkContractVersionOnce: jest.fn() }));

import { useNorosi, type MintParams } from '../useNorosi';

const writeContractAsyncMock = jest.fn();

const baseParams = (): MintParams => ({
  scaledLatitude: BigInt(35000000),
  scaledLongitude: BigInt(139000000),
  scaledElevation: BigInt(100000),
  colorIndex: 1,
  text: 'こんにちは',
  h3r6: 'a',
  h3r8: 'b',
  h3r10: 'c',
  h3r12: 'd',
  deadline: BigInt(9999999999),
  signature: '0xsig' as `0x${string}`,
});

/** simulateContract の await 中に onSimulate を呼ぶ publicClient スタブ */
const makePublicClient = (onSimulate: () => void) => ({
  getBlockNumber: jest.fn(async () => BigInt(1)),
  simulateContract: jest.fn(async () => {
    onSimulate();
    return {
      request: {
        address: '0x1',
        abi: [],
        functionName: 'signedMint',
        args: [],
        account: '0xabc',
        chain: undefined,
        gas: BigInt(100000),
      },
    };
  }),
  estimateContractGas: jest.fn(async () => BigInt(100000)),
  estimateFeesPerGas: jest.fn(async () => ({
    maxFeePerGas: BigInt(30_000_000_000),
    maxPriorityFeePerGas: BigInt(30_000_000_000),
  })),
});

describe('useNorosi × isStillValid（writeContractAsync 直前の再検証）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useAccount as jest.Mock).mockReturnValue({ address: '0xabc' });
    (useWalletClient as jest.Mock).mockReturnValue({
      data: { getAddresses: jest.fn(async () => ['0xabc']) },
    });
    (useWriteContract as jest.Mock).mockReturnValue({
      data: undefined,
      writeContractAsync: writeContractAsyncMock,
      error: null,
      isPending: false,
    });
    writeContractAsyncMock.mockResolvedValue('0xhash');
  });

  it('simulation 待機中に失効したら writeContractAsync を呼ばず CANCELLED で中断する', async () => {
    let valid = true;
    (usePublicClient as jest.Mock).mockReturnValue(
      makePublicClient(() => {
        valid = false; // simulation 中にアカウント・親が変わった
      }),
    );

    const { result } = renderHook(() => useNorosi());

    await expect(result.current.signedMint(baseParams(), () => valid)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('signedMintWithChain（relay）も同様に write 直前で中断する', async () => {
    let valid = true;
    (usePublicClient as jest.Mock).mockReturnValue(
      makePublicClient(() => {
        valid = false;
      }),
    );

    const { result } = renderHook(() => useNorosi());

    await expect(
      result.current.signedMintWithChain(
        {
          ...baseParams(),
          refAddresses: ['0x2' as `0x${string}`],
          refTokenIds: [BigInt(1)],
        },
        () => valid,
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('アカウント切替による wallet 検証失敗は「unstable」エラーではなく CANCELLED になる', async () => {
    (useWalletClient as jest.Mock).mockReturnValue({
      data: { getAddresses: jest.fn(async () => ['0xother']) }, // 切替後の別アカウント
    });
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    await expect(result.current.signedMint(baseParams(), () => false)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('epoch が未 commit（isStillValid=true）でも、ウォレット側の別アカウント検出は CANCELLED になる', async () => {
    (useWalletClient as jest.Mock).mockReturnValue({
      data: { getAddresses: jest.fn(async () => ['0xother']) }, // wallet は既に切替済み
    });
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    // React の layout effect（epoch bump）がまだ commit されていない瞬間の再現
    await expect(result.current.signedMint(baseParams(), () => true)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('アカウントが空（真の接続喪失）は従来どおり unstable エラーで reconnect を案内する', async () => {
    (useWalletClient as jest.Mock).mockReturnValue({
      data: { getAddresses: jest.fn(async () => []) },
    });
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    await expect(result.current.signedMint(baseParams(), () => true)).rejects.toThrow(/unstable/i);
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('simulation が失効中に失敗した場合も、失敗理由でなく CANCELLED として中断する', async () => {
    let valid = true;
    const client = makePublicClient(() => {});
    client.simulateContract = jest.fn(async () => {
      valid = false; // simulation 中に失効
      throw new Error('execution reverted');
    }) as unknown as typeof client.simulateContract;
    (usePublicClient as jest.Mock).mockReturnValue(client);

    const { result } = renderHook(() => useNorosi());

    await expect(result.current.signedMint(baseParams(), () => valid)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('simulation 中の wallet 側アカウント切替（epoch 未 commit）も write 直前の再検証で CANCELLED になる', async () => {
    // 1 回目（関数冒頭の検証）は一致、2 回目（write 直前の再検証）は切替済み
    (useWalletClient as jest.Mock).mockReturnValue({
      data: {
        getAddresses: jest.fn().mockResolvedValueOnce(['0xabc']).mockResolvedValue(['0xother']),
      },
    });
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    // isStillValid は true のまま（wagmi の commit が遅れている瞬間）
    await expect(result.current.signedMint(baseParams(), () => true)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('最終 wallet 検証の待機中に親・close だけが失効しても write しない（basic。アカウントは同一）', async () => {
    let valid = true;
    (useWalletClient as jest.Mock).mockReturnValue({
      data: {
        getAddresses: jest
          .fn()
          .mockResolvedValueOnce(['0xabc']) // 冒頭の検証は通過
          .mockImplementation(async () => {
            valid = false; // 最終検証の待機中に親トークン / 外部 close が変化
            return ['0xabc']; // wallet アカウント自体は一致のまま
          }),
      },
    });
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    await expect(result.current.signedMint(baseParams(), () => valid)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('最終 wallet 検証の待機中に親・close だけが失効しても write しない（relay）', async () => {
    let valid = true;
    (useWalletClient as jest.Mock).mockReturnValue({
      data: {
        getAddresses: jest
          .fn()
          .mockResolvedValueOnce(['0xabc'])
          .mockImplementation(async () => {
            valid = false;
            return ['0xabc'];
          }),
      },
    });
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    await expect(
      result.current.signedMintWithChain(
        {
          ...baseParams(),
          refAddresses: ['0x2' as `0x${string}`],
          refTokenIds: [BigInt(1)],
        },
        () => valid,
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(writeContractAsyncMock).not.toHaveBeenCalled();
  });

  it('コンテキストが有効なままなら従来どおりウォレットへ送信する（control）', async () => {
    (usePublicClient as jest.Mock).mockReturnValue(makePublicClient(() => {}));

    const { result } = renderHook(() => useNorosi());

    await expect(result.current.signedMint(baseParams(), () => true)).resolves.toBe('0xhash');
    expect(writeContractAsyncMock).toHaveBeenCalledTimes(1);
  });
});
