import { getActiveContractAddress } from '../activeContract';
import { mockEnv } from '@/test-utils/env';

// Distinct from the committed Amoy constant so env-vs-fallback is unambiguous.
const ENV_ADDR = '0x1111111111111111111111111111111111111111';
const ENV_ADDR_MIXED = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const ZERO = '0x0000000000000000000000000000000000000000';
// Committed constants from src/constants.
const AMOY_CONST = '0xE6039D476D85098A61Fc7aB60aB78439852C5B83';
const SEPOLIA_CONST = '0x7b05Ae982330Ab9C3dBbaE47ec1AE8e7a32458b5';

describe('getActiveContractAddress', () => {
  let restoreFns: Array<() => void>;

  beforeEach(() => {
    restoreFns = [];
  });
  afterEach(() => {
    restoreFns.forEach((fn) => fn());
  });

  function setEnv(env: Record<string, string | undefined>) {
    restoreFns.push(mockEnv(env));
  }

  it('returns NEXT_PUBLIC_CONTRACT_ADDRESS verbatim when set to a valid address (case preserved)', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: ENV_ADDR_MIXED });
    expect(getActiveContractAddress()).toBe(ENV_ADDR_MIXED);
  });

  it('trims surrounding whitespace from the env address', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: `  ${ENV_ADDR}  ` });
    expect(getActiveContractAddress()).toBe(ENV_ADDR);
  });

  it('throws on a set-but-malformed env address — on mainnet', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: 'foo' });
    expect(() => getActiveContractAddress()).toThrow(/Malformed/);
  });

  it('throws on a set-but-malformed env address — on testnet too (no silent fallback)', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: '0x123' });
    expect(() => getActiveContractAddress()).toThrow(/Malformed/);
  });

  it('falls back to the Amoy constant when chain is Amoy and env is unset', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: undefined });
    expect(getActiveContractAddress()).toBe(AMOY_CONST);
  });

  it('falls back to the Amoy constant when chain is Amoy and env is the zero sentinel', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '80002', NEXT_PUBLIC_CONTRACT_ADDRESS: ZERO });
    expect(getActiveContractAddress()).toBe(AMOY_CONST);
  });

  it('falls back to the SEPOLIA constant on Sepolia (never blanket-Amoy → no cross-chain drift)', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '11155111', NEXT_PUBLIC_CONTRACT_ADDRESS: undefined });
    expect(getActiveContractAddress()).toBe(SEPOLIA_CONST);
  });

  it('throws on mainnet (137) when env is unset (placeholder zero constant must not leak)', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: undefined });
    expect(() => getActiveContractAddress()).toThrow(/No contract address for chain 137/);
  });

  it('throws on mainnet (137) when env is the zero sentinel', () => {
    setEnv({ NEXT_PUBLIC_CHAIN_ID: '137', NEXT_PUBLIC_CONTRACT_ADDRESS: ZERO });
    expect(() => getActiveContractAddress()).toThrow(/No contract address for chain 137/);
  });
});
