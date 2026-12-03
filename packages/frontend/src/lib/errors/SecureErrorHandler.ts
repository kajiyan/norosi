import { NextRequest, NextResponse } from 'next/server';
import { WeatherAPIError } from './WeatherAPIError';

export enum ErrorCode {
  VALIDATION_FAILED = 'VALIDATION_FAILED',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
  CONFIGURATION_ERROR = 'CONFIGURATION_ERROR',
  AUTHENTICATION_FAILED = 'AUTHENTICATION_FAILED',
  RATE_LIMIT_EXCEEDED = 'RATE_LIMIT_EXCEEDED',
}

export interface SecureErrorResponse {
  error: ErrorCode;
  message: string;
  timestamp: string;
  requestId: string;
}

export class SecureErrorHandler {
  /**
   * @param requestId - The route-entry request ID (PR1B-2b). REQUIRED: one
   *   UUID must span body / header / logs / EMF for the whole request, so an
   *   incident ID a user quotes from a 5xx is actually findable in
   *   CloudWatch. Minting a second UUID here (the old behavior) broke that
   *   correlation.
   */
  static handleError(error: Error, req: NextRequest, requestId: string): NextResponse {
    const resolvedRequestId = requestId;
    const timestamp = new Date().toISOString();

    // Log sanitized error information - avoid exposing sensitive data
    const sanitizedUrl = new URL(req.url).pathname;
    console.error('API Error:', {
      requestId: resolvedRequestId,
      timestamp,
      error: error.message,
      // Only log stack trace in development
      ...(process.env.NODE_ENV === 'development' ? { stack: error.stack } : {}),
      url: sanitizedUrl,
      method: req.method,
      userAgent: req.headers.get('user-agent')?.substring(0, 100),
    });

    let publicError: SecureErrorResponse;

    if (error instanceof WeatherAPIError) {
      switch (error.statusCode) {
        case 401:
          publicError = {
            error: ErrorCode.CONFIGURATION_ERROR,
            message: 'External service authentication failed',
            timestamp,
            requestId: resolvedRequestId,
          };
          break;
        case 404:
          publicError = {
            error: ErrorCode.VALIDATION_FAILED,
            message: 'Invalid location coordinates',
            timestamp,
            requestId: resolvedRequestId,
          };
          break;
        default:
          publicError = {
            error: ErrorCode.SERVICE_UNAVAILABLE,
            message: 'Weather service temporarily unavailable',
            timestamp,
            requestId: resolvedRequestId,
          };
      }
    } else {
      publicError = {
        error: ErrorCode.SERVICE_UNAVAILABLE,
        message: 'Service temporarily unavailable',
        timestamp,
        requestId: resolvedRequestId,
      };
    }

    const response = NextResponse.json(publicError, {
      status: this.getPublicStatusCode(error),
    });
    // PR1B-2b: the header mirrors the body so the client can still recover a
    // searchable ID when the 5xx body is truncated/unreadable.
    response.headers.set('X-Request-Id', resolvedRequestId);
    return response;
  }

  private static getPublicStatusCode(error: Error): number {
    if (error instanceof WeatherAPIError) {
      switch (error.statusCode) {
        case 401:
        case 404:
          return 400;
        case 429:
        case 500:
        case 502:
        case 503:
        case 504:
          return 503;
        default:
          return 500;
      }
    }
    return 500;
  }
}
