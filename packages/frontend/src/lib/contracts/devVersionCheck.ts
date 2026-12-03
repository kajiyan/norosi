import type { PublicClient } from 'viem';
import { NOROSI_ABI, NOROSI_ADDRESS } from '@/contracts';
import { logger } from '@/lib/logger';

const EXPECTED_DOMAIN_VERSION = '3';

let checked = false;

export function __resetForTests(): void {
  checked = false;
}

export async function checkContractVersionOnce(publicClient: PublicClient): Promise<void> {
  if (checked || process.env.NODE_ENV === 'production') return;
  checked = true;

  try {
    const result = await publicClient.readContract({
      address: NOROSI_ADDRESS as `0x${string}`,
      abi: NOROSI_ABI,
      functionName: 'eip712Domain',
    });

    const version =
      (result as { version?: string })?.version ??
      (Array.isArray(result) ? (result[2] as string | undefined) : undefined);

    if (version !== EXPECTED_DOMAIN_VERSION) {
      logger.error('devContractVersionCheck', 'EIP-712 domain version mismatch', {
        expected: EXPECTED_DOMAIN_VERSION,
        actual: version,
        address: NOROSI_ADDRESS,
        hint: 'Update NEXT_PUBLIC_CONTRACT_ADDRESS in .env.local to the latest deployment, then restart pnpm dev:ssl.',
      });
    } else {
      logger.debug('devContractVersionCheck', 'EIP-712 domain version OK', {
        version,
        address: NOROSI_ADDRESS,
      });
    }
  } catch (err) {
    logger.warn('devContractVersionCheck', 'Failed to read eip712Domain()', {
      address: NOROSI_ADDRESS,
      error: (err as Error)?.message?.substring(0, 200),
    });
  }
}
