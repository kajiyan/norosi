import { NextRequest, NextResponse } from 'next/server';
import { WeatherService } from '@/lib/weather/WeatherService';
import { coerceMintColorIndex } from '@/lib/weather/weatherCodes';
import { GeographicValidator } from '@/lib/validation/GeographicValidator';
import { getClientId } from '@/lib/rateLimit';
import { checkRateLimitPolicy } from '@/lib/rateLimit/policies.server';
import { rateLimitErrorResponse, rateLimitSuccessHeaders } from '@/lib/rateLimit/response';

const weatherService = new WeatherService();
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * Weather API endpoint for frontend display purposes.
 * This endpoint fetches weather data (colorIndex) for a given location.
 *
 * Note: This data is for display only. The actual weather/elevation used for minting
 * is fetched server-side in /api/signature for security reasons.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  const requestId = crypto.randomUUID();

  try {
    // Stage-specific per-client limit from the central policy registry.
    // Namespaced key (Issue #210) to match every other route's `:ip:`
    // convention (sig:ip:, elev:ip:, auth:ip:, …) and avoid quota collisions.
    const clientId = getClientId(request);
    const rateLimit = await checkRateLimitPolicy('WEATHER_IP', clientId);

    const blocked = rateLimitErrorResponse(rateLimit, {
      requestId,
      message429: 'Too many requests. Please try again later.',
    });
    if (blocked) return blocked;

    // Parse request body
    const body = await request.json();
    const { latitude, longitude } = body;

    // Validate coordinates
    const coordinateValidation = GeographicValidator.validateCoordinates(latitude, longitude);
    if (!coordinateValidation.isValid) {
      return NextResponse.json(
        {
          error: 'VALIDATION_FAILED',
          message: 'Invalid coordinates',
          details: coordinateValidation.errors,
          timestamp: new Date().toISOString(),
          requestId,
        },
        { status: 400, headers: NO_STORE },
      );
    }

    const { normalizedLat, normalizedLon } = coordinateValidation;

    // Fetch weather data
    const weatherResult = await weatherService.getWeatherWithFallback(
      normalizedLat!,
      normalizedLon!,
      controller.signal,
    );

    return NextResponse.json(
      {
        colorIndex: coerceMintColorIndex(weatherResult.weather),
        colorIndexSource: weatherResult.source,
        timestamp: new Date().toISOString(),
        requestId,
      },
      {
        headers: {
          ...NO_STORE,
          ...rateLimitSuccessHeaders(rateLimit),
        },
      },
    );
  } catch {
    console.error('[/api/weather] Request failed', {
      requestId,
      reason: 'unexpected_error',
    });

    return NextResponse.json(
      {
        error: 'INTERNAL_ERROR',
        message: 'Failed to fetch weather data',
        timestamp: new Date().toISOString(),
        requestId,
      },
      { status: 500, headers: NO_STORE },
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
