import { renderHook, act } from '@testing-library/react';
import { useNorosi } from '../useNorosi';
import {
  useWriteContract,
  useWaitForTransactionReceipt,
  useAccount,
  usePublicClient,
  useWalletClient,
} from 'wagmi';

// wagmi is globally mocked via moduleNameMapper → src/__mocks__/wagmi.ts

// Mock contract configuration
jest.mock('@/contracts', () => ({
  NOROSI_ABI: [],
  NOROSI_ADDRESS: '0x1234567890abcdef1234567890abcdef12345678',
}));

// Mock viem
jest.mock('viem', () => ({
  decodeErrorResult: jest.fn(),
}));

const mockUseAccount = useAccount as jest.MockedFunction<typeof useAccount>;
const mockUseWriteContract = useWriteContract as jest.MockedFunction<typeof useWriteContract>;
const mockUseWaitForTransactionReceipt = useWaitForTransactionReceipt as jest.MockedFunction<
  typeof useWaitForTransactionReceipt
>;
const mockUsePublicClient = usePublicClient as jest.MockedFunction<typeof usePublicClient>;
const mockUseWalletClient = useWalletClient as jest.MockedFunction<typeof useWalletClient>;

describe('useNorosi', () => {
  const mockWriteContractAsync = jest.fn().mockResolvedValue('0xtxhash');
  const mockSimulateContract = jest.fn().mockResolvedValue({
    request: {
      address: '0x1234567890abcdef1234567890abcdef12345678',
      abi: [],
      functionName: 'signedMint',
      args: [],
      account: '0xuser',
      chain: undefined,
      gas: BigInt(100000),
    },
  });
  const mockEstimateFeesPerGas = jest.fn().mockResolvedValue({
    maxFeePerGas: BigInt(30000000000),
    maxPriorityFeePerGas: BigInt(30000000000),
  });
  const mockGetAddresses = jest.fn().mockResolvedValue(['0xuser']);

  const mintParams = {
    scaledLatitude: BigInt(35658400),
    scaledLongitude: BigInt(139745400),
    scaledElevation: BigInt(100000),
    colorIndex: 1,
    text: 'Test NFT',
    h3r6: 'test-h3r6',
    h3r8: 'test-h3r8',
    h3r10: 'test-h3r10',
    h3r12: 'test-h3r12',
    // Issue #57: deadline (Unix seconds, far in the future for test stability).
    deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    signature: '0xsignature123' as `0x${string}`,
  };

  beforeEach(() => {
    jest.clearAllMocks();

    mockUseAccount.mockReturnValue({
      address: '0xuser',
      isConnected: true,
    } as unknown as ReturnType<typeof useAccount>);

    mockUseWriteContract.mockReturnValue({
      data: '0xhash123',
      writeContractAsync: mockWriteContractAsync,
      error: null,
      isPending: false,
    } as unknown as ReturnType<typeof useWriteContract>);

    mockUsePublicClient.mockReturnValue({
      simulateContract: mockSimulateContract,
      estimateFeesPerGas: mockEstimateFeesPerGas,
      getBlockNumber: jest.fn().mockResolvedValue(BigInt(1000)),
      readContract: jest.fn(),
      estimateContractGas: jest.fn().mockResolvedValue(BigInt(100000)),
    } as unknown as ReturnType<typeof usePublicClient>);

    mockUseWalletClient.mockReturnValue({
      data: {
        getAddresses: mockGetAddresses,
      },
    } as unknown as ReturnType<typeof useWalletClient>);
  });

  it('should initialize with correct default state', () => {
    const { result } = renderHook(() => useNorosi());

    expect(result.current.isPending).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.hash).toBe('0xhash123');
    expect(typeof result.current.signedMint).toBe('function');
    expect(typeof result.current.signedMintWithChain).toBe('function');
    expect(mockUseWaitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it('should call writeContractAsync when signedMint is called', async () => {
    const { result } = renderHook(() => useNorosi());

    await act(async () => {
      await result.current.signedMint(mintParams);
    });

    expect(mockSimulateContract).toHaveBeenCalled();
    expect(mockWriteContractAsync).toHaveBeenCalled();
  });

  it('should handle negative coordinates correctly', async () => {
    const { result } = renderHook(() => useNorosi());

    const negativeParams = {
      ...mintParams,
      scaledLatitude: BigInt(-35658400),
      scaledLongitude: BigInt(-139745400),
      scaledElevation: BigInt(-1005000),
      colorIndex: 0,
      text: 'Negative coords',
    };

    await act(async () => {
      await result.current.signedMint(negativeParams);
    });

    expect(mockWriteContractAsync).toHaveBeenCalled();
  });

  it('should reflect pending state from wagmi hook', () => {
    mockUseWriteContract.mockReturnValue({
      data: null,
      writeContractAsync: mockWriteContractAsync,
      error: null,
      isPending: true,
    } as unknown as ReturnType<typeof useWriteContract>);

    const { result } = renderHook(() => useNorosi());
    expect(result.current.isPending).toBe(true);
  });

  it('should handle error state from wagmi hook', () => {
    const testError = new Error('Transaction failed');
    mockUseWriteContract.mockReturnValue({
      data: null,
      writeContractAsync: mockWriteContractAsync,
      error: testError,
      isPending: false,
    } as unknown as ReturnType<typeof useWriteContract>);

    const { result } = renderHook(() => useNorosi());
    expect(result.current.error).toBe(testError);
  });

  it('should throw when wallet not connected', async () => {
    mockUseAccount.mockReturnValue({
      address: undefined,
      isConnected: false,
    } as unknown as ReturnType<typeof useAccount>);

    const { result } = renderHook(() => useNorosi());

    await act(async () => {
      await expect(result.current.signedMint(mintParams)).rejects.toThrow('Wallet not connected');
    });
  });

  it('should throw when publicClient not available', async () => {
    mockUsePublicClient.mockReturnValue(undefined as unknown as ReturnType<typeof usePublicClient>);

    const { result } = renderHook(() => useNorosi());

    await act(async () => {
      await expect(result.current.signedMint(mintParams)).rejects.toThrow(
        'Public client not available',
      );
    });
  });

  it('should throw when walletClient not available', async () => {
    mockUseWalletClient.mockReturnValue({
      data: undefined,
    } as unknown as ReturnType<typeof useWalletClient>);

    const { result } = renderHook(() => useNorosi());

    await act(async () => {
      await expect(result.current.signedMint(mintParams)).rejects.toThrow('Wallet connection lost');
    });
  });

  // signedMintWithChain tests
  it('should call writeContractAsync when signedMintWithChain is called', async () => {
    mockSimulateContract.mockResolvedValue({
      request: {
        address: '0x1234567890abcdef1234567890abcdef12345678',
        abi: [],
        functionName: 'signedMintWithChain',
        args: [],
        account: '0xuser',
        chain: undefined,
        gas: BigInt(100000),
      },
    });

    const { result } = renderHook(() => useNorosi());

    const mintWithChainParams = {
      refAddresses: ['0x1234567890abcdef1234567890abcdef12345678'] as `0x${string}`[],
      refTokenIds: [BigInt(123)],
      ...mintParams,
      text: 'Test Chain NFT',
    };

    await act(async () => {
      await result.current.signedMintWithChain(mintWithChainParams);
    });

    expect(mockWriteContractAsync).toHaveBeenCalled();
  });

  it('should throw error when signedMintWithChain simulation fails', async () => {
    mockSimulateContract.mockRejectedValue(new Error('Simulation failed'));

    const { result } = renderHook(() => useNorosi());
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();

    const mintWithChainParams = {
      refAddresses: ['0x1234567890abcdef1234567890abcdef12345678'] as `0x${string}`[],
      refTokenIds: [BigInt(123)],
      ...mintParams,
      text: 'Test Chain NFT',
    };

    await act(async () => {
      await expect(result.current.signedMintWithChain(mintWithChainParams)).rejects.toThrow(
        'Simulation failed',
      );
    });

    consoleErrorSpy.mockRestore();
  });
});
