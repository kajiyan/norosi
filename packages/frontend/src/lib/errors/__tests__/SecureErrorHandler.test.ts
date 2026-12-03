/**
 * @jest-environment node
 *
 * PR1B-2b: SecureErrorHandler must reuse the route-entry requestId so a 5xx
 * incident ID quoted by a user matches the request's log/EMF lines. The old
 * behavior (always minting a second UUID) made 500-incidents unsearchable.
 */
import { NextRequest } from 'next/server';
import { SecureErrorHandler } from '../SecureErrorHandler';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('SecureErrorHandler.handleError', () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  const makeRequest = () =>
    new NextRequest('https://stg.norosi.xyz/api/signature', { method: 'POST' });

  it('reuses the route-entry requestId across body, X-Request-Id header, and log line', async () => {
    const routeRequestId = '33333333-3333-4333-8333-333333333333';

    const response = SecureErrorHandler.handleError(
      new Error('boom'),
      makeRequest(),
      routeRequestId,
    );
    const body = (await response.json()) as { requestId: string };

    expect(body.requestId).toBe(routeRequestId);
    expect(body.requestId).toMatch(UUID_RE);
    // The header mirrors the body so a truncated/unreadable 5xx body still
    // lets the client recover a SEARCHABLE server ID.
    expect(response.headers.get('X-Request-Id')).toBe(routeRequestId);
    expect(errorSpy).toHaveBeenCalledWith(
      'API Error:',
      expect.objectContaining({ requestId: routeRequestId }),
    );
  });
});
