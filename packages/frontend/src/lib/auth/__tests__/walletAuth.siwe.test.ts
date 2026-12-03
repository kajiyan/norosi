/**
 * @jest-environment node
 *
 * Real-siwe (UNMOCKED) regression for the dependency-side log leak.
 *
 * siwe@3's `verify()` runs `console.error(e)` SYNCHRONOUSLY inside its verifyMessage catch:
 * an invalid signature makes ethers throw an error whose message embeds the raw
 * (attacker-controlled) signature, which the library writes straight to the logs.
 * authenticateWallet must suppress that so the signature never reaches CloudWatch.
 *
 * walletAuth.test.ts mocks `siwe`, so it CANNOT catch this — this file uses the real one.
 */
process.env.JWT_SECRET = 'test-secret-key-that-is-at-least-32-characters-long';

jest.mock('@/lib/chain/chainUtils', () => ({
  getChainId: () => 80002,
  getChain: () => ({ id: 80002, name: 'Polygon Amoy' }),
  DEFAULT_CHAIN_ID: 80002,
}));

import { SiweMessage } from 'siwe';
import { authenticateWallet } from '../walletAuth';

describe('authenticateWallet — real siwe (no signature in logs)', () => {
  it('does NOT log the raw signature when siwe rejects an invalid signature', async () => {
    const address = '0x1234567890123456789012345678901234567890';
    const message = new SiweMessage({
      domain: 'localhost',
      address,
      uri: 'https://localhost',
      version: '1',
      chainId: 1,
      nonce: 'abcd1234',
      issuedAt: new Date().toISOString(),
    }).prepareMessage();

    const marker = 'SENSITIVE_SIG_MARKER_deadbeef';
    // Non-hex tail → ethers throws "invalid BytesLike value (… value=\"…marker…\" …)".
    const badSignature = `0x${'ab'.repeat(40)}${marker}`;

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const result = await authenticateWallet(address, badSignature, message, 'localhost');
      // An invalid signature is an auth failure (not a rethrow).
      expect(result.valid).toBe(false);
      // The raw signature must NOT appear in any console.error call (siwe's log suppressed).
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(marker);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
