import { SiweMessage } from 'siwe';
import { getChainId } from '@/lib/chain/chainUtils';

/**
 * Create a SIWE (Sign-In with Ethereum) message for wallet authentication.
 *
 * This function is intentionally in a separate module from walletAuth.ts
 * to prevent Node-only imports (crypto, jsonwebtoken) from leaking into
 * the client bundle when 'use client' hooks import createSiweMessage.
 */
export function createSiweMessage(
  address: string,
  domain: string,
  nonce: string,
  uri: string,
): string {
  const message = new SiweMessage({
    domain,
    address,
    statement: 'Sign in with Ethereum to Norosi NFT Platform',
    uri,
    version: '1',
    chainId: getChainId(),
    nonce,
    issuedAt: new Date().toISOString(),
    expirationTime: new Date(Date.now() + 10 * 60 * 1000).toISOString(), // 10 minutes
  });

  return message.prepareMessage();
}
