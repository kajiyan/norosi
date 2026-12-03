// NOTE: walletAuth.ts imports Node-only modules (jsonwebtoken, crypto via hmacNonce).
// Client components ('use client') must NOT import from this barrel.
// Import createSiweMessage directly from '@/lib/auth/siweMessage' instead.
export {
  authenticateWallet,
  generateJWT,
  verifyJWT,
  generateNonce,
  validateNonce,
  verifyNonce,
  SESSION_TTL_SECONDS,
  type AuthenticationResult,
  type TokenVerificationResult,
  type TokenInvalidReason,
} from './walletAuth';

export { createSiweMessage } from './siweMessage';
