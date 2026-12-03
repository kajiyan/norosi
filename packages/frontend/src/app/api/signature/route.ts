import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { privateKeyToAccount } from 'viem/accounts';
import { createPublicClient, http, isAddressEqual } from 'viem';
import { latLngToCell } from 'h3-js';
import { EnvironmentValidator } from '@/lib/config/EnvironmentValidator';
import { GeographicValidator } from '@/lib/validation/GeographicValidator';
import { ethereumAddress, uint256DecimalString } from '@/lib/validation/apiSchemas';
import {
  verifyReferencedTokensExist,
  resolveRefVerifyBudgetMs,
} from '@/lib/signature/verifyReferencedTokens';
import { WeatherService } from '@/lib/weather/WeatherService';
import { coerceMintColorIndex, isMintColorIndex } from '@/lib/weather/weatherCodes';
import { ElevationService } from '@/lib/elevation/ElevationService';
import { SecureErrorHandler, ErrorCode } from '@/lib/errors/SecureErrorHandler';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';
import { verifyJWT } from '@/lib/auth';
import {
  emitWarmKeyMismatch403,
  emitSignerVerifyOk,
  emitSignatureReject,
} from '@/lib/observability/signatureMetrics';
import { getChain, getChainId } from '@/lib/chain/chainUtils';
import { resolveSignatureTtlSeconds } from '@/lib/signature/ttl';
import { isMintOverrideAllowed } from '@/lib/experiment/experimentGate.server';
import {
  EIP712_DOMAIN_NAME,
  EIP712_DOMAIN_VERSION,
  EIP712_BASE_FIELDS,
  EIP712_CHAIN_FIELDS,
} from '@/types/api';

// Lazy initialization: EnvironmentValidator must not run at module scope
// because Next.js evaluates route modules during `next build` page data collection.
// The singleton pattern ensures validation runs only once on the first request.
function getEnv() {
  return EnvironmentValidator.validate();
}
const weatherService = new WeatherService();
const elevationService = new ElevationService();

const PRECISION = 1e6;
const ELEVATION_PRECISION = 1e4;

const CHAIN_ID = getChainId();

function getH3Indices(latitude: number, longitude: number) {
  const h3r6 = latLngToCell(latitude, longitude, 6).replace('0x', '').toLowerCase();
  const h3r8 = latLngToCell(latitude, longitude, 8).replace('0x', '').toLowerCase();
  const h3r10 = latLngToCell(latitude, longitude, 10).replace('0x', '').toLowerCase();
  const h3r12 = latLngToCell(latitude, longitude, 12).replace('0x', '').toLowerCase();

  return { h3r6, h3r8, h3r10, h3r12 };
}

/**
 * Build EIP-712 payload for signature generation (shared by Mint and MintWithChain)
 */
interface EIP712PayloadData {
  address: `0x${string}`;
  latitudeScaled: bigint;
  longitudeScaled: bigint;
  elevationScaled: bigint;
  colorIndex: bigint;
  text: string;
  h3r6: string;
  h3r8: string;
  h3r10: string;
  h3r12: string;
  nonce: bigint;
  /**
   * Issue #57: Unix-seconds expiry on the signature. The contract reverts
   * `ExpiredSignature(deadline)` if `block.timestamp > deadline`.
   * Server SHOULD set `deadline = now + ttlSeconds` (default 300s).
   */
  deadline: bigint;
  refAddresses?: `0x${string}`[];
  refTokenIds?: bigint[];
}

function buildEIP712Payload(isChainMint: boolean, data: EIP712PayloadData) {
  const primaryType = isChainMint ? 'MintWithChain' : 'Mint';

  // For chain mint: to, refAddresses, refTokenIds, then rest
  // For basic mint: to, then rest (no ref fields)
  // Using shared EIP-712 field definitions from types/api.ts
  const typeFields = isChainMint
    ? [EIP712_BASE_FIELDS[0], ...EIP712_CHAIN_FIELDS, ...EIP712_BASE_FIELDS.slice(1)]
    : [...EIP712_BASE_FIELDS];

  const baseValue = {
    to: data.address,
    latitude: data.latitudeScaled,
    longitude: data.longitudeScaled,
    elevation: data.elevationScaled,
    colorIndex: data.colorIndex,
    message: data.text,
    h3r6: data.h3r6,
    h3r8: data.h3r8,
    h3r10: data.h3r10,
    h3r12: data.h3r12,
    nonce: data.nonce,
    deadline: data.deadline,
  };

  const value = isChainMint
    ? { ...baseValue, refAddresses: data.refAddresses!, refTokenIds: data.refTokenIds! }
    : baseValue;

  return {
    types: { [primaryType]: typeFields },
    primaryType,
    value,
  };
}

// Every signature response (success, validation 4xx, rate-limit 429/503, and the
// SecureErrorHandler 5xx) must be no-store: the body carries the signature and a
// caller-specific X-RateLimit-Remaining, and POSTs are not reliably uncacheable.
/** Wrap NextResponse.json so every response on this route is `Cache-Control: no-store`. */
function jsonNoStore(body: unknown, init?: ResponseInit): NextResponse {
  const res = NextResponse.json(body, init);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  const requestId = crypto.randomUUID();

  try {
    // env validation lives INSIDE the try so a config fault surfaces as a no-store 5xx
    // via SecureErrorHandler, not an unhandled pre-try crash without the header.
    const env = getEnv();
    // 1. Layer 1: IP-based rate limiting (DDoS protection, generous limit)
    const clientId = getClientId(request);
    const ipRateLimit = await checkRateLimitPolicy('SIGNATURE_IP', clientId);

    const ipBlocked = rateLimitErrorResponse(ipRateLimit, {
      requestId,
      message429: 'Too many requests from this IP. Please try again later.',
    });
    if (ipBlocked) return ipBlocked;

    // 2. Authentication check (read JWT from httpOnly cookie)
    const token = request.cookies.get('norosi_auth')?.value;
    if (!token) {
      emitSignatureReject('auth', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.AUTHENTICATION_FAILED,
          message: 'Valid authentication token required',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 401 },
      );
    }

    const authResult = await verifyJWT(token);
    if (!authResult.valid) {
      emitSignatureReject('auth', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.AUTHENTICATION_FAILED,
          message: 'Authentication token is invalid or expired',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 401 },
      );
    }

    // Layer 2: Wallet-based rate limiting (brute force protection, strict limit)
    const walletRateLimit = await checkRateLimitPolicy('SIGNATURE_WALLET', authResult.address); // 5 requests per minute per wallet

    const walletBlocked = rateLimitErrorResponse(walletRateLimit, {
      requestId,
      message429: 'Too many signature requests for this wallet. Please try again later.',
    });
    if (walletBlocked) return walletBlocked;

    // 3. Parse and validate request body
    const body = await request.json();
    const { address, latitude, longitude, text, refAddresses, refTokenIds, experimentCondition } =
      body;

    // 4. Enhanced input validation
    if (!address || typeof address !== 'string') {
      emitSignatureReject('validation', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.VALIDATION_FAILED,
          message: 'Valid wallet address required',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    // Verify the authenticated address matches the request address
    if (authResult.address !== address.toLowerCase()) {
      emitSignatureReject('address-mismatch', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.AUTHENTICATION_FAILED,
          message: 'Token address does not match request address',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 401 },
      );
    }

    const coordinateValidation = GeographicValidator.validateCoordinates(latitude, longitude);
    if (!coordinateValidation.isValid) {
      emitSignatureReject('validation', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.VALIDATION_FAILED,
          message: 'Invalid coordinates',
          details: coordinateValidation.errors,
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    const { normalizedLat, normalizedLon } = coordinateValidation;

    // Issue #226 (adjacent hardening): a request carrying only ONE of the ref
    // fields previously fell through to a plain Mint signature, silently
    // dropping the intended parent link (gas spent, provenance edge lost).
    // Require both or neither.
    if ((refAddresses !== undefined) !== (refTokenIds !== undefined)) {
      emitSignatureReject('validation', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.VALIDATION_FAILED,
          message: 'refAddresses and refTokenIds must be provided together for chain mint',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    const isChainMint = refAddresses !== undefined && refTokenIds !== undefined;

    if (isChainMint) {
      if (!Array.isArray(refAddresses) || !Array.isArray(refTokenIds)) {
        emitSignatureReject('validation', { requestId });
        return jsonNoStore(
          {
            error: ErrorCode.VALIDATION_FAILED,
            message: 'refAddresses and refTokenIds must be arrays for chain mint',
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 400 },
        );
      }

      // Exactly-one reference (Issue #226): mirror the contract's
      // _extractSingleSelfParent (Issue #59 policy E — every chain mint has
      // exactly one self-contract parent). The contract reverts
      // MintRefMustBeSingle unless BOTH arrays have length 1, which subsumes
      // the former equal-length / max-10 checks. The EIP-712 signature covers
      // the ref arrays, so signing any other shape would hand the client a
      // signature guaranteed to revert on-chain.
      if (refAddresses.length !== 1 || refTokenIds.length !== 1) {
        emitSignatureReject('validation', { requestId });
        return jsonNoStore(
          {
            error: ErrorCode.VALIDATION_FAILED,
            message: 'Chain mint requires exactly one reference (the parent NOROSI token)',
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 400 },
        );
      }

      // Element-level address validation (Issue #210): each refAddress must be
      // a well-formed EVM address before it reaches the RPC / EIP-712 layers,
      // so malformed input fails fast as 400 instead of surfacing a verbose RPC
      // error. Placed AFTER the array / exactly-one checks to preserve their
      // messages. Validate-only — keep using `refAddresses` so the EIP-712
      // payload stays byte-identical (the transform is a runtime no-op cast).
      const refAddrCheck = z.array(ethereumAddress).safeParse(refAddresses);
      if (!refAddrCheck.success) {
        emitSignatureReject('validation', { requestId });
        return jsonNoStore(
          {
            error: ErrorCode.VALIDATION_FAILED,
            message: 'refAddresses must be valid Ethereum addresses',
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 400 },
        );
      }

      // Self-parent enforcement (Issue #226): the contract reverts
      // FirstReferenceMustBeSelf unless refAddresses[0] == address(this)
      // (_extractSingleSelfParent). Compare case-insensitively via viem
      // isAddressEqual — NEXT_PUBLIC_CONTRACT_ADDRESS casing is not normalized
      // anywhere. MUST stay below the element format check above:
      // isAddressEqual throws InvalidAddressError on malformed input.
      // Validate-only — the signed payload keeps the client-sent bytes.
      if (
        !isAddressEqual(
          refAddresses[0] as `0x${string}`,
          env.NEXT_PUBLIC_CONTRACT_ADDRESS as `0x${string}`,
        )
      ) {
        emitSignatureReject('validation', { requestId });
        return jsonNoStore(
          {
            error: ErrorCode.VALIDATION_FAILED,
            message: 'First reference must be the NOROSI contract address',
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 400 },
        );
      }

      // Element-level token-ID format validation (Issue #303): each
      // refTokenId must be a canonical decimal uint256 string BEFORE it
      // reaches BigInt() in the existence check or the EIP-712 encoder.
      // Previously 'abc' surfaced as a misleading "token does not exist" 400
      // (BigInt threw inside the verifier's try, RPC_URL set) or a 500 at
      // payload build (RPC_URL unset). JSON numbers are rejected too: the
      // API contract is string IDs, and numbers lose precision above 2^53.
      // Validate-only — the signed payload keeps the client-sent strings.
      const refIdCheck = z.array(uint256DecimalString).safeParse(refTokenIds);
      if (!refIdCheck.success) {
        emitSignatureReject('validation', { requestId });
        return jsonNoStore(
          {
            error: ErrorCode.VALIDATION_FAILED,
            message: 'refTokenIds must be canonical decimal uint256 token IDs',
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 400 },
        );
      }

      // Validate that all referenced tokens exist, bounded by a shared total
      // time budget (Issue #210). A timeout/abort maps to a retryable 503; a
      // genuine ownerOf revert (token does not exist) stays a terminal 400.
      const rpcUrl = process.env.RPC_URL;
      if (rpcUrl) {
        const budgetMs = resolveRefVerifyBudgetMs();
        const refVerifySignal = AbortSignal.any([controller.signal, AbortSignal.timeout(budgetMs)]);
        // retryCount: 0 — viem treats abort/timeout as retryable (shouldRetry
        // default) and its backoff wait() is not signal-cancellable, so without
        // this a slow ref would retry 3× past the budget. fetchOptions.signal
        // cancels the real in-flight fetch in prod (viem honors signal_ first).
        const client = createPublicClient({
          chain: getChain(CHAIN_ID),
          transport: http(rpcUrl, { retryCount: 0, fetchOptions: { signal: refVerifySignal } }),
        });

        const refResult = await verifyReferencedTokensExist(
          client,
          refAddresses,
          // Safe post-#303 validation: BigInt() cannot throw here.
          refTokenIds.map((id: string) => BigInt(id)),
          refVerifySignal,
        );
        if (!refResult.ok) {
          if (refResult.kind === 'nonexistent') {
            // ownerOf reverted → referenced token does not exist (terminal 400).
            emitSignatureReject('validation', { requestId });
            return jsonNoStore(
              {
                error: ErrorCode.VALIDATION_FAILED,
                message: `Referenced token ID ${refTokenIds[refResult.index]} does not exist in contract ${refAddresses[refResult.index]}`,
                timestamp: new Date().toISOString(),
                requestId,
              },
              { status: 400 },
            );
          }
          // 'timeout' (shared budget exceeded) | 'service' (transient RPC /
          // transport failure) → retryable 503. A valid token blocked by a slow
          // or unhealthy RPC must never surface as a terminal "does not exist".
          console.error(`[signature] Reference verification unavailable: ${refResult.kind}`);
          return jsonNoStore(
            {
              error: ErrorCode.SERVICE_UNAVAILABLE,
              message: 'Unable to verify referenced tokens. Please try again.',
              timestamp: new Date().toISOString(),
              requestId,
            },
            { status: 503 },
          );
        }
      }
    }

    if (!text || typeof text !== 'string') {
      emitSignatureReject('validation', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.VALIDATION_FAILED,
          message: 'Valid text required',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    // Enhanced text validation
    if (text.length > 54) {
      emitSignatureReject('validation', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.VALIDATION_FAILED,
          message: 'Text must be 54 characters or less',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400 },
      );
    }

    const account = privateKeyToAccount(env.SIGNER_PRIVATE_KEY as `0x${string}`);

    // Issue #151: verify SIGNER_PRIVATE_KEY matches the contract's `authorizedSigner()`.
    // Every live contract exposes authorizedSigner() (Amoy since the #154 redeploy;
    // Polygon Mainnet from day 0), so the pre-#151 ContractFunctionZeroDataError →
    // owner() fallback shim was removed in #155 (removal gated on the CloudWatch
    // check — SignerOwnerFallback == 0 AND SignerVerifyOk > 0 over ≥7 prod-traffic
    // days — recorded in PR #305). ANY read failure — RPC outage, generic revert, or a contract missing
    // the function (0x return) — now ends at the catch below as a 503. We never
    // silently degrade the security model.
    const rpcUrl = process.env.RPC_URL;
    if (rpcUrl) {
      try {
        const client = createPublicClient({ chain: getChain(CHAIN_ID), transport: http(rpcUrl) });
        const serverAddr = (await client.readContract({
          address: env.NEXT_PUBLIC_CONTRACT_ADDRESS as `0x${string}`,
          abi: [
            {
              type: 'function',
              name: 'authorizedSigner',
              stateMutability: 'view',
              inputs: [],
              outputs: [{ name: '', type: 'address' }],
            },
          ] as const,
          functionName: 'authorizedSigner',
        })) as string;
        if (serverAddr.toLowerCase() !== account.address.toLowerCase()) {
          // Issue #153 Phase 4: SECURITY-CRITICAL — SIGNER_PRIVATE_KEY no longer
          // matches the on-chain authorizedSigner(). Distinct alarmed metric.
          emitWarmKeyMismatch403({ requestId });
          return jsonNoStore(
            {
              error: ErrorCode.AUTHENTICATION_FAILED,
              message: 'Server authentication failed',
              timestamp: new Date().toISOString(),
              requestId,
            },
            { status: 403 },
          );
        }
        // Issue #153 Phase 4: verification ran and PASSED — ongoing liveness
        // counter (formerly the positive half of the #155 removal gate).
        emitSignerVerifyOk({ requestId });
      } catch (error) {
        console.error('[signature] Signer verification failed:', (error as Error).message);
        return jsonNoStore(
          {
            error: ErrorCode.SERVICE_UNAVAILABLE,
            message: 'Unable to verify signer authority. Please try again.',
            timestamp: new Date().toISOString(),
            requestId,
          },
          { status: 503 },
        );
      }
    }

    const latitudeScaled = BigInt(Math.round(normalizedLat! * PRECISION));
    const longitudeScaled = BigInt(Math.round(normalizedLon! * PRECISION));

    const elevationResult = await elevationService.getElevationWithFallback(
      normalizedLat!,
      normalizedLon!,
      controller.signal,
    );
    const elevationScaled = BigInt(Math.round(elevationResult.elevation * ELEVATION_PRECISION));

    const { h3r6, h3r8, h3r10, h3r12 } = getH3Indices(normalizedLat!, normalizedLon!);

    const weatherResult = await weatherService.getWeatherWithFallback(
      normalizedLat!,
      normalizedLon!,
      controller.signal,
    );

    // Experiment #169 (condition B): mint a STATIC NFT on-chain by signing colorIndex 13
    // (the contract's static / no-weather sentinel) instead of the weather value.
    // Fail-closed and STAGE-authoritative — never active on production (isMintOverrideAllowed).
    const useExperimentStatic = isMintOverrideAllowed() && experimentCondition === 'B';
    const rawEffectiveColorIndex = useExperimentStatic ? 13 : weatherResult.weather;
    const effectiveColorIndexSource = useExperimentStatic
      ? ('experiment_static' as const)
      : weatherResult.source;
    // Defense-in-depth: WeatherService already guarantees 0..13, but never sign an
    // out-of-range colorIndex (the contract reverts on `colorIndex > 13`). Clamp once
    // so the signed value and the returned `computedColorIndex` stay identical.
    const effectiveColorIndex = coerceMintColorIndex(rawEffectiveColorIndex);
    if (!isMintColorIndex(rawEffectiveColorIndex)) {
      console.error('[signature] colorIndex out of range; coerced to safe residual', {
        requestId,
        source: effectiveColorIndexSource,
      });
    }

    // Get nonce from contract for the user address
    // CRITICAL: Nonce must be accurate for signature verification to succeed
    let nonce = BigInt(0);
    if (!rpcUrl) {
      // Without RPC, signature will likely fail if user has previous mints
      return jsonNoStore(
        {
          error: ErrorCode.SERVICE_UNAVAILABLE,
          message: 'RPC not configured',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 503 },
      );
    }

    try {
      const client = createPublicClient({ chain: getChain(CHAIN_ID), transport: http(rpcUrl) });
      const nonceResult = await client.readContract({
        address: env.NEXT_PUBLIC_CONTRACT_ADDRESS as `0x${string}`,
        abi: [
          {
            type: 'function',
            name: 'nonces',
            stateMutability: 'view',
            inputs: [{ name: 'account', type: 'address' }],
            outputs: [{ name: '', type: 'uint256' }],
          },
        ] as const,
        functionName: 'nonces',
        args: [address as `0x${string}`],
      });
      nonce = nonceResult as bigint;
    } catch (nonceErr) {
      console.error('Failed to fetch nonce:', nonceErr);
      return jsonNoStore(
        {
          error: ErrorCode.SERVICE_UNAVAILABLE,
          message: 'Unable to fetch nonce from blockchain. Please try again.',
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 503 },
      );
    }

    // Build EIP-712 domain and payload
    const domain = {
      name: EIP712_DOMAIN_NAME,
      version: EIP712_DOMAIN_VERSION,
      chainId: BigInt(CHAIN_ID),
      verifyingContract: env.NEXT_PUBLIC_CONTRACT_ADDRESS as `0x${string}`,
    } as const;

    // Issue #57: compute Unix-seconds deadline for the EIP-712 signature.
    // Contract reverts ExpiredSignature(deadline) once block.timestamp > deadline.
    const ttlSeconds = resolveSignatureTtlSeconds();
    const deadline = BigInt(Math.floor(Date.now() / 1000) + ttlSeconds);

    const payloadData: EIP712PayloadData = {
      address: address as `0x${string}`,
      latitudeScaled,
      longitudeScaled,
      elevationScaled,
      colorIndex: BigInt(effectiveColorIndex),
      text,
      h3r6,
      h3r8,
      h3r10,
      h3r12,
      nonce,
      deadline,
      ...(isChainMint && {
        refAddresses: refAddresses as `0x${string}`[],
        refTokenIds: refTokenIds.map((id: string) => BigInt(id)),
      }),
    };

    const { types, primaryType, value } = buildEIP712Payload(isChainMint, payloadData);

    const signature = await account.signTypedData({
      domain,
      types,
      primaryType: primaryType as 'Mint' | 'MintWithChain',
      message: value,
    });

    return jsonNoStore(
      {
        signature,
        h3Values: { h3r6, h3r8, h3r10, h3r12 },
        computedColorIndex: effectiveColorIndex,
        colorIndexSource: effectiveColorIndexSource,
        computedElevation: elevationResult.elevation,
        elevationSource: elevationResult.source,
        // Return exact scaled coordinates used in signature generation
        // This ensures the contract call uses identical values
        scaledLatitude: latitudeScaled.toString(),
        scaledLongitude: longitudeScaled.toString(),
        scaledElevation: elevationScaled.toString(),
        nonce: nonce.toString(),
        // Issue #57: deadline (Unix seconds) the contract enforces via
        // `block.timestamp > deadline → revert ExpiredSignature(deadline)`.
        deadline: deadline.toString(),
        timestamp: new Date().toISOString(),
        requestId,
      },
      {
        headers: rateLimitSuccessHeaders(ipRateLimit, walletRateLimit),
      },
    );
  } catch (error) {
    // Central error handler builds the sanitized 5xx/4xx; add no-store here so the
    // catch path matches the rest of the route (auth state / signer faults uncached).
    const errorResponse = SecureErrorHandler.handleError(error as Error, request);
    errorResponse.headers.set('Cache-Control', 'no-store');
    return errorResponse;
  } finally {
    clearTimeout(timeoutId);
  }
}
