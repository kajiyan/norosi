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
  emitLookupUnavailable503,
  emitSignerVerifyOk,
  emitSignatureReject,
} from '@/lib/observability/signatureMetrics';
import { getChain, getChainId } from '@/lib/chain/chainUtils';
import { resolveSignatureTtlSeconds } from '@/lib/signature/ttl';
import { decodeTokenIdCoordinates } from '@/lib/validation/encodedTokenId';
import { hasXmlIllegalChars } from '@/lib/validation/mintText';
import { MIN_LOOKUP_MS } from '@/lib/elevation/CircuitBreaker';
import { haversineDistance } from '@/utils/gpsUtils';
import { MAX_RELAY_DISTANCE_M } from '@/utils/norosiObservation';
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
/**
 * Wrap NextResponse.json so every response on this route is `Cache-Control:
 * no-store` and — PR1B-2b — mirrors the body's `requestId` into the
 * `X-Request-Id` header. The header is what lets the client recover a
 * SEARCHABLE incident ID when the body itself is truncated/unreadable; every
 * response on this route is no-store, so the caller-specific header never
 * reaches a cache. Deriving it from the body enforces header==body by
 * construction.
 */
function jsonNoStore(body: unknown, init?: ResponseInit): NextResponse {
  const res = NextResponse.json(body, init);
  res.headers.set('Cache-Control', 'no-store');
  const requestId = (body as { requestId?: unknown } | null)?.requestId;
  if (typeof requestId === 'string' && requestId.length > 0) {
    res.headers.set('X-Request-Id', requestId);
  }
  return res;
}

/**
 * How long this route's lookups (referenced tokens, elevation, weather) may take in total,
 * counted from the start of the request. When it runs out they are cut short and nothing is
 * signed: a referenced-token check answers 503, and an elevation / weather lookup answers with
 * no elevation or weather 13, which the route refuses with a 503 (see lookupUnavailable). A
 * budget that is too short costs a refused mint and a wait, not a wrong value on chain.
 *
 * 13 s, set from both sides rather than as a round number (it was 10 s, with no recorded
 * reason):
 *  - from below: the slowest request this server function handled in production over 30
 *    days took 12.6 s, on a deploy day, and a week of those days had requests over 10 s;
 *  - from above: the function is stopped at 20 s (`server.timeout` in
 *    packages/infra/sst.config.ts). After the lookups come the nonce read — at most 4 s, see
 *    RPC_READ_DEADLINE_MS — and the signature, which leaves 3 s to spare. That spare time also has to
 *    cover what happens before this handler starts: `startedAt` is taken on entry, so on a
 *    cold start the time the server spends loading the route is not in the count.
 */
const LOOKUP_BUDGET_MS = 13_000;

/**
 * Transport options for this route's two plain contract reads (authorizedSigner before the
 * lookups, nonces after them): two tries of 2 s. One retry, so that a single failed call —
 * a dropped connection, one 429 — is absorbed here instead of costing the user a failed
 * mint and a minute's wait (these 503s carry no Retry-After). viem's defaults are four
 * tries of 10 s.
 */
const RPC_READ = { timeout: 2_000, retryCount: 1 } as const;

/**
 * How long one of those reads is waited for, whatever the transport is doing. Its own limits
 * do not bound a read: before a retry viem waits for as long as a 429 / 503 answer's
 * `Retry-After` header says, with no limit of its own and outside its timeout (an RPC
 * answering `Retry-After: 30` would hold the request past the 20 s function limit, which
 * the client sees as a bare 502 / 504 with no requestId). Anything longer than this is given
 * up on, and ends as the logged 503.
 *
 * Two full tries do not quite fit: viem pauses 150 ms before its retry, so after a first
 * try that used its whole 2 s, the retry has about 1.85 s left. That is on purpose — the
 * RPC normally answers in well under a second, and the 4 s is what the time budget above
 * counts on.
 */
const RPC_READ_DEADLINE_MS = 4_000;

/**
 * Rejects once `ms` have passed unless `work` settles first. `work` is not cancelled — it is
 * only no longer waited for (the race stays subscribed to it, so a failure that comes later
 * is not an unhandled rejection).
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`no answer within ${ms} ms`);
      error.name = 'RpcReadDeadline';
      reject(error);
    }, ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/*
 * MIN_LOOKUP_MS (src/lib/elevation/CircuitBreaker.ts, shared with the elevation breaker): the
 * least time the elevation and weather services must be given. Open-Meteo has no time
 * limit of its own (a hung connection is joined by new ones, src/lib/openMeteoFetch.ts): the
 * budget above is what ends it, and the circuit breakers count a lookup ended that way as a
 * failure of the service. That is only fair when it had a real chance to answer (normally
 * about a second). With less than this left, the time went to the steps before — the request
 * is asked to come back instead, and the services are not blamed for it. GSI, asked first for
 * elevation, gives up after 5 s and is behind no breaker; the elevation breaker blames
 * Open-Meteo for being cut short only after this much time of its own.
 */

/** For the 503 above: the slowness was ours and short-lived, so the client may retry soon. */
const BUDGET_RETRY_AFTER_SECONDS = 5;

/**
 * The least wait for the 503 after a weather or elevation lookup failed. The service is failing,
 * and Open-Meteo's outages last minutes (open-meteo/open-meteo#2329), so retrying at once would
 * mostly fail again. When the failing side's Open-Meteo breaker is open, the wait is what is
 * left of it if that is longer (up to 60 s): Open-Meteo is not asked again before then (GSI
 * still is, for elevation). A request that arrives while the weather breaker is open, for a
 * point whose ~2 km cell has no weather answer from the last 5 minutes, is refused before any
 * lookup, with just what is left of that breaker — possibly under 30 s. The client caps any wait
 * at 60 s.
 */
const LOOKUP_RETRY_AFTER_SECONDS = 30;

/** A 503 with nothing signed: the client may retry after `waitMs`. */
function serviceUnavailable(requestId: string, message: string, waitMs: number): NextResponse {
  return jsonNoStore(
    {
      error: ErrorCode.SERVICE_UNAVAILABLE,
      message,
      timestamp: new Date().toISOString(),
      requestId,
    },
    { status: 503, headers: { 'Retry-After': String(Math.max(1, Math.ceil(waitMs / 1000))) } },
  );
}

/** A mint refused for want of weather or elevation (counted: an outage shows only as these). */
function lookupUnavailable(requestId: string, waitMs: number): NextResponse {
  emitLookupUnavailable503({ requestId });
  return serviceUnavailable(
    requestId,
    'Weather or elevation is temporarily unavailable. Please try again.',
    waitMs,
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LOOKUP_BUDGET_MS);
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
    const { address, latitude, longitude, text, refAddresses, refTokenIds } = body;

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

      // Relay distance cap: a token id encodes its mint coordinates, so the
      // parent's position needs no RPC. Neither this route nor the contract
      // otherwise bounds the distance, so a client claiming to stand in Japan
      // could relay a Paris token. An id that decodes to no coordinates cannot
      // exist on-chain. Runs before the RPC check to spend no read on a far ref.
      // `!(d <= max)` fails closed: a NaN distance is rejected, not waved through.
      const parentCoords = decodeTokenIdCoordinates(refTokenIds[0]);
      if (
        !parentCoords ||
        !(
          haversineDistance(
            { latitude: normalizedLat!, longitude: normalizedLon! },
            parentCoords,
          ) <= MAX_RELAY_DISTANCE_M
        )
      ) {
        emitSignatureReject('validation', { requestId });
        return jsonNoStore(
          {
            error: ErrorCode.VALIDATION_FAILED,
            message: parentCoords
              ? 'Referenced token is too far away to relay'
              : `Referenced token ID ${refTokenIds[0]} does not exist in contract ${refAddresses[0]}`,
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
          // PR1B-2b: every explicit 503 logs its requestId so the incident ID
          // shown to the user is findable in CloudWatch (runbook guarantee).
          console.error('[signature] Reference verification unavailable', {
            requestId,
            kind: refResult.kind,
          });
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

    // The text goes verbatim into the on-chain SVG; a character XML forbids
    // would make that token's image permanently unrenderable.
    if (hasXmlIllegalChars(text)) {
      emitSignatureReject('validation', { requestId });
      return jsonNoStore(
        {
          error: ErrorCode.VALIDATION_FAILED,
          message: 'Text contains unsupported control characters',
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
        const client = createPublicClient({
          chain: getChain(CHAIN_ID),
          transport: http(rpcUrl, RPC_READ),
        });
        const serverAddr = (await withDeadline(
          client.readContract({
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
          }),
          RPC_READ_DEADLINE_MS,
        )) as string;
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
        // Closed fields only (raw error text can embed RPC URLs — log hygiene).
        console.error('[signature] Signer verification failed', {
          requestId,
          errorName: (error as Error)?.name,
        });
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

    // The weather breaker is open and this cell has no fresh answer: the lookup would answer 13
    // at once, which is refused below. Refuse now, for as long as the breaker stays open, rather
    // than wait for the elevation lookup.
    const weatherBlockedMs = await weatherService.unavailableForMs(normalizedLat!, normalizedLon!);
    if (weatherBlockedMs > 0) {
      console.error('[signature] Weather unavailable (breaker open); not signing', { requestId });
      return lookupUnavailable(requestId, weatherBlockedMs);
    }

    // Not enough of the budget is left for the two lookups below: the steps above took it.
    // Starting them now would cut them short and count against services that did nothing
    // wrong. Sign nothing and let the client come back.
    if (LOOKUP_BUDGET_MS - (Date.now() - startedAt) < MIN_LOOKUP_MS) {
      console.error('[signature] Time budget exceeded before the lookups', { requestId });
      return serviceUnavailable(
        requestId,
        'The request took too long. Please try again.',
        BUDGET_RETRY_AFTER_SECONDS * 1000,
      );
    }

    // Together, not one after the other: they are independent, and each gets the whole of
    // what is left of the budget. A lookup that still has not answered when the budget ends
    // was given at least MIN_LOOKUP_MS — that is the service failing, like any failure in time.
    const [elevationResult, weatherResult] = await Promise.all([
      elevationService.getElevationWithFallback(normalizedLat!, normalizedLon!, controller.signal),
      weatherService.getWeatherWithFallback(normalizedLat!, normalizedLon!, controller.signal),
    ]);

    // A stand-in (weather 13, or no elevation) is never signed: a mint cannot be undone and its
    // coordinates cannot be minted again, so it would stay on the token for good as if observed.
    // The client keeps the draft and offers the retry after the wait, before any gas is spent
    // (owner decision 2026-11-18, replacing #427's "sign 13").
    const weatherMissing = weatherResult.source === 'seasonal_default';
    if (weatherMissing || elevationResult === null) {
      console.error('[signature] Weather or elevation unavailable; not signing', {
        requestId,
        weatherSource: weatherResult.source,
        elevationSource: elevationResult?.source ?? 'unavailable',
      });
      const blockedMs = Math.max(
        weatherMissing ? weatherService.breakerOpenForMs() : 0,
        elevationResult === null ? elevationService.breakerOpenForMs() : 0,
      );
      return lookupUnavailable(requestId, Math.max(LOOKUP_RETRY_AFTER_SECONDS * 1000, blockedMs));
    }
    const elevationScaled = BigInt(Math.round(elevationResult.elevation * ELEVATION_PRECISION));

    const { h3r6, h3r8, h3r10, h3r12 } = getH3Indices(normalizedLat!, normalizedLon!);

    const rawEffectiveColorIndex = weatherResult.weather;
    const effectiveColorIndexSource = weatherResult.source;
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
      // Without RPC, signature will likely fail if user has previous mints.
      // PR1B-2b: this branch previously returned a requestId that appeared
      // NOWHERE in CloudWatch — log it so the runbook guarantee holds.
      console.error('[signature] RPC not configured', { requestId });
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
      // Runs after the lookups, which may have used the whole budget — hence the deadline.
      const client = createPublicClient({
        chain: getChain(CHAIN_ID),
        transport: http(rpcUrl, RPC_READ),
      });
      const nonceResult = await withDeadline(
        client.readContract({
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
        }),
        RPC_READ_DEADLINE_MS,
      );
      nonce = nonceResult as bigint;
    } catch (nonceErr) {
      // Closed fields only; the raw error can embed the RPC URL.
      console.error('[signature] Nonce fetch failed', {
        requestId,
        errorName: (nonceErr as Error)?.name,
      });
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
    // PR1B-2b: pass the route-entry requestId so the incident ID in the 5xx body
    // matches the EMF/log lines for this request (one UUID per request).
    const errorResponse = SecureErrorHandler.handleError(error as Error, request, requestId);
    errorResponse.headers.set('Cache-Control', 'no-store');
    return errorResponse;
  } finally {
    clearTimeout(timeoutId);
  }
}
