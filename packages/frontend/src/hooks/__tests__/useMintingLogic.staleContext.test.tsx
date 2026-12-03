/**
 * useMintingLogic × 送信コンテキスト失効（9巡目レビュー修正）。
 *
 * - nonce mismatch retry の 2 回目の署名 API 要求前に isStillValid を再検証し、
 *   失効していれば旧 payload の POST を送らず cancelled で中断すること
 * - useNorosi の write 直前チェックが投げる MintingError('CANCELLED') が
 *   エラーではなく cancelled として返る（toast / analytics なし）こと
 */
import { renderHook, act } from '@testing-library/react';
import { useAccount } from 'wagmi';
import { MintingError } from '@/lib/errors/MintingError';

const signedMintMock = jest.fn();
const signedMintWithChainMock = jest.fn();
const checkTokenExistsMock = jest.fn();
const verifyNonceMock = jest.fn();

jest.mock('../useNorosi', () => ({
  useNorosi: () => ({
    signedMint: signedMintMock,
    signedMintWithChain: signedMintWithChainMock,
    checkTokenExists: checkTokenExistsMock,
    verifyNonce: verifyNonceMock,
    isPending: false,
    isConfirming: false,
    isConfirmed: false,
    error: null,
  }),
}));
jest.mock('@/lib/auth/authSessionFence', () => ({
  getAuthSessionGeneration: () => 0,
  invalidateAuthSessionIfCurrent: () => true,
}));
jest.mock('@/lib/auth/authStatusClient', () => ({
  getFreshAuthStatusForUserAction: async () => ({
    state: 'authenticated',
    address: '0xabc',
  }),
  invalidateAuthStatus: () => {},
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ addToast: jest.fn() }) }));
jest.mock('@/lib/analytics', () => ({ tracker: { track: jest.fn() } }));
jest.mock('@/lib/experiment/useExperimentCondition', () => ({
  useExperimentCondition: () => ({ condition: null }),
}));
jest.mock('@/lib/validation/apiSchemas', () => ({
  parseSignatureResponse: () => ({
    success: true,
    data: {
      signature: '0xsig',
      h3Values: { h3r6: 'a', h3r8: 'b', h3r10: 'c', h3r12: 'd' },
      computedColorIndex: 1,
      colorIndexSource: 'weather',
      computedElevation: 10,
      elevationSource: 'api',
      scaledLatitude: '35000000',
      scaledLongitude: '139000000',
      scaledElevation: '100000',
      nonce: '1',
      deadline: '9999999999',
    },
  }),
  formatZodError: () => '',
}));

import { useMintingLogic } from '../useMintingLogic';

describe('useMintingLogic × isStillValid（送信コンテキスト失効）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useAccount as jest.Mock).mockReturnValue({ address: '0xabc', isConnected: true });
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    checkTokenExistsMock.mockResolvedValue(false);
  });

  it('verifyNonce 待機中に失効したら、retry の署名 API 再要求を送らず cancelled で中断する', async () => {
    let valid = true;
    verifyNonceMock.mockImplementation(async () => {
      valid = false; // 待機中にアカウント・親が変わった
      return false; // nonce mismatch → retry へ
    });

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let mintResult: unknown;
    await act(async () => {
      mintResult = await result.current.handleMint(
        { latitude: 35, longitude: 139, text: 'こんにちは' },
        undefined,
        () => valid,
      );
    });

    expect(mintResult).toEqual({ success: false, cancelled: true });
    expect(global.fetch).toHaveBeenCalledTimes(1); // retry の 2 回目 POST は送られない
    expect(signedMintMock).not.toHaveBeenCalled();
  });

  it('checkTokenExists 待機中に失効し、かつ既存トークンがある場合も TOKEN_EXISTS でなく cancelled', async () => {
    let valid = true;
    checkTokenExistsMock.mockImplementation(async () => {
      valid = false; // 存在チェックの RPC 待機中に失効
      return true; // 位置には既にトークンがある
    });
    verifyNonceMock.mockResolvedValue(true);

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let mintResult: unknown;
    await act(async () => {
      mintResult = await result.current.handleMint(
        { latitude: 35, longitude: 139, text: 'こんにちは' },
        undefined,
        () => valid,
      );
    });

    expect(mintResult).toEqual({ success: false, cancelled: true });
    expect(signedMintMock).not.toHaveBeenCalled();
  });

  it('失効中に発生した任意のエラーも outer catch の網で cancelled に畳まれる', async () => {
    let valid = true;
    checkTokenExistsMock.mockImplementation(async () => {
      valid = false;
      throw new Error('rpc exploded'); // 個別ガードを通らない失敗
    });

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let mintResult: unknown;
    await act(async () => {
      mintResult = await result.current.handleMint(
        { latitude: 35, longitude: 139, text: 'やあ' },
        undefined,
        () => valid,
      );
    });

    expect(mintResult).toEqual({ success: false, cancelled: true });
  });

  it('signedMint が投げる CANCELLED（write 直前チェック）は cancelled として返る', async () => {
    verifyNonceMock.mockResolvedValue(true);
    signedMintMock.mockRejectedValue(new MintingError('CANCELLED', 'stale'));

    const { result } = renderHook(() => useMintingLogic({ type: 'basic' }));
    let mintResult: unknown;
    await act(async () => {
      mintResult = await result.current.handleMint(
        { latitude: 35, longitude: 139, text: 'やあ' },
        undefined,
        () => true,
      );
    });

    expect(mintResult).toEqual({ success: false, cancelled: true });
    // retry ループが CANCELLED を recoverable 扱いしていないこと（fetch は初回の 1 回だけ）
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
