import {
  createNetworkFailure,
  parseClientFailure,
  type ClientFailure,
  type ParseClientFailureOptions,
} from '../retryIssue';

const HEADER_INCIDENT_ID = '11111111-1111-4111-8111-111111111111';
const BODY_INCIDENT_ID = '22222222-2222-4222-8222-222222222222';
const CLIENT_INCIDENT_ID = '33333333-3333-4333-8333-333333333333';
const RECEIVED_AT = Date.parse('2026-07-26T04:00:30.000Z');

type MockResponseOptions = {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  textError?: Error;
};

function mockResponse({
  status = 429,
  body = '{}',
  headers = {},
  textError,
}: MockResponseOptions = {}): {
  response: Response;
  text: jest.Mock<Promise<string>, []>;
} {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const text = textError
    ? jest.fn<Promise<string>, []>().mockRejectedValue(textError)
    : jest.fn<Promise<string>, []>().mockResolvedValue(body);

  return {
    response: {
      status,
      headers: {
        get: (name: string) => normalizedHeaders.get(name.toLowerCase()) ?? null,
      },
      text,
    } as unknown as Response,
    text,
  };
}

function options(overrides: Partial<ParseClientFailureOptions> = {}): ParseClientFailureOptions {
  return {
    fallbackMessage: 'Please retry from the screen.',
    maxRetryAfterSeconds: 60,
    fallbackRetryAfterSeconds: 60,
    receivedAt: RECEIVED_AT,
    createIncidentId: () => CLIENT_INCIDENT_ID,
    ...overrides,
  };
}

function expectManualFailure(
  failure: ClientFailure,
): asserts failure is Extract<ClientFailure, { requiresManualRetry: true }> {
  expect(failure.requiresManualRetry).toBe(true);
  if (!failure.requiresManualRetry) throw new Error('Expected a manual-retry failure');
}

describe('parseClientFailure', () => {
  it.each([429, 503] as const)(
    'uses HTTP %i, not body fields, to establish the manual retry branch',
    async (status) => {
      const { response, text } = mockResponse({
        status,
        body: JSON.stringify({
          error: status === 429 ? 'service_unavailable' : 'rate_limit_exceeded',
          retryAfter: 12,
          requestId: BODY_INCIDENT_ID,
        }),
      });

      const failure = await parseClientFailure(response, options());

      expectManualFailure(failure);
      expect(failure.status).toBe(status);
      expect(failure.retry.afterSeconds).toBe(12);
      expect(failure.message).toBe('Please retry from the screen.');
      expect(text).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps non-429/503 responses non-manual even when the body claims rate limiting', async () => {
    const { response, text } = mockResponse({
      status: 500,
      body: JSON.stringify({
        error: 'RATE_LIMIT_EXCEEDED',
        retryAfter: 60,
      }),
      headers: { 'Retry-After': '60' },
    });

    await expect(parseClientFailure(response, options())).resolves.toMatchObject({
      status: 500,
      errorCode: 'RATE_LIMIT_EXCEEDED',
      requiresManualRetry: false,
      retry: null,
    });
    expect(text).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['1', 1],
    ['60', 60],
  ])(
    'accepts strict decimal Retry-After header %p within the caller max',
    async (header, expected) => {
      const { response } = mockResponse({
        headers: { 'Retry-After': header },
        body: JSON.stringify({ retryAfter: 19 }),
      });

      const failure = await parseClientFailure(response, options());

      expectManualFailure(failure);
      expect(failure.retry.afterSeconds).toBe(expected);
    },
  );

  it.each([
    '0',
    '0007',
    '060',
    '61',
    '-1',
    '+1',
    '1.5',
    '1e1',
    ' 5 ',
    'Mon, 27 Jul 2026 04:00:00 GMT',
  ])(
    'rejects non-strict or out-of-range Retry-After header %p and uses numeric body fallback',
    async (header) => {
      const { response } = mockResponse({
        headers: { 'Retry-After': header },
        body: JSON.stringify({ retryAfter: 19 }),
      });

      const failure = await parseClientFailure(response, options());

      expectManualFailure(failure);
      expect(failure.retry.afterSeconds).toBe(19);
    },
  );

  it.each([
    [1, 1],
    [60, 60],
  ])(
    'accepts numeric body retryAfter %p when the header is absent',
    async (retryAfter, expected) => {
      const { response } = mockResponse({
        body: JSON.stringify({ retryAfter }),
      });

      const failure = await parseClientFailure(response, options());

      expectManualFailure(failure);
      expect(failure.retry.afterSeconds).toBe(expected);
    },
  );

  it.each([
    ['60', 'numeric strings'],
    [0, 'zero'],
    [-1, 'negative numbers'],
    [1.5, 'fractions'],
    [61, 'values above max'],
    [null, 'null'],
  ])(
    'uses the safe fallback for body retryAfter containing %s (%s)',
    async (retryAfter, _description) => {
      void _description;
      const { response } = mockResponse({
        body: JSON.stringify({ retryAfter }),
      });

      const failure = await parseClientFailure(
        response,
        options({ fallbackRetryAfterSeconds: 17 }),
      );

      expectManualFailure(failure);
      expect(failure.retry.afterSeconds).toBe(17);
    },
  );

  it('normalizes an invalid configured fallback to the caller max', async () => {
    const { response } = mockResponse();

    const failure = await parseClientFailure(
      response,
      options({
        maxRetryAfterSeconds: 30,
        fallbackRetryAfterSeconds: 999,
      }),
    );

    expectManualFailure(failure);
    expect(failure.retry.afterSeconds).toBe(30);
  });

  it('prioritizes a valid UUIDv4 response header over the body requestId', async () => {
    const { response } = mockResponse({
      headers: { 'X-Request-Id': HEADER_INCIDENT_ID.toUpperCase() },
      body: JSON.stringify({ requestId: BODY_INCIDENT_ID }),
    });

    await expect(parseClientFailure(response, options())).resolves.toMatchObject({
      incident: { source: 'server-header', id: HEADER_INCIDENT_ID },
    });
  });

  it('uses a valid body UUIDv4 when the header UUID is malformed', async () => {
    const { response } = mockResponse({
      headers: { 'X-Request-Id': 'request-id-from-query?secret=true' },
      body: JSON.stringify({ requestId: ` ${BODY_INCIDENT_ID.toUpperCase()} ` }),
    });

    await expect(parseClientFailure(response, options())).resolves.toMatchObject({
      incident: { source: 'server-body', id: BODY_INCIDENT_ID },
    });
  });

  it('creates a client UUIDv4 when neither server source is valid', async () => {
    const { response } = mockResponse({
      headers: { 'X-Request-Id': 'not-a-uuid' },
      body: JSON.stringify({ requestId: 'also-not-a-uuid' }),
    });

    await expect(parseClientFailure(response, options())).resolves.toMatchObject({
      incident: { source: 'client', id: CLIENT_INCIDENT_ID },
    });
  });

  it('does not throw when the injected UUID factory throws or returns invalid data', async () => {
    const { response } = mockResponse();

    const failure = await parseClientFailure(
      response,
      options({
        createIncidentId: () => {
          throw new Error('UUID API unavailable');
        },
      }),
    );

    expect(failure.incident.source).toBe('client');
    expect(failure.incident.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('uses Date header as the display base but client receive time as the gate base', async () => {
    const serverBase = 'Sun, 26 Jul 2026 04:00:00 GMT';
    const { response } = mockResponse({
      headers: {
        Date: serverBase,
        'Retry-After': '10',
      },
      body: JSON.stringify({ timestamp: '2026-07-26T03:00:00.000Z' }),
    });

    const failure = await parseClientFailure(response, options());

    expectManualFailure(failure);
    expect(failure.retry).toEqual({
      afterSeconds: 10,
      retryAtClientMs: RECEIVED_AT + 10_000,
      displayAtMs: Date.parse(serverBase) + 10_000,
    });
  });

  it('clamps an overflowing retry deadline to a fail-closed future safe integer', async () => {
    const nearSafeIntegerLimit = Number.MAX_SAFE_INTEGER - 500;
    const { response } = mockResponse({
      headers: { 'Retry-After': '1' },
    });

    const failure = await parseClientFailure(
      response,
      options({ receivedAt: nearSafeIntegerLimit }),
    );

    expectManualFailure(failure);
    expect(failure.retry.retryAtClientMs).toBe(Number.MAX_SAFE_INTEGER);
    expect(failure.retry.displayAtMs).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('uses only a canonical closed ISO body timestamp when Date is unavailable', async () => {
    const bodyTimestamp = '2026-07-26T03:00:00.000Z';
    const { response } = mockResponse({
      headers: { 'Retry-After': '10' },
      body: JSON.stringify({ timestamp: bodyTimestamp }),
    });

    const failure = await parseClientFailure(response, options());

    expectManualFailure(failure);
    expect(failure.retry.displayAtMs).toBe(Date.parse(bodyTimestamp) + 10_000);
  });

  it.each([
    '2026-07-26T03:00:00Z',
    '2026-07-26T12:00:00.000+09:00',
    'Sun, 26 Jul 2026 03:00:00 GMT',
    'not-a-date',
  ])(
    'rejects non-canonical body timestamp %p and uses receive time for display',
    async (timestamp) => {
      const { response } = mockResponse({
        headers: {
          Date: '2026-07-26T03:00:00.000Z',
          'Retry-After': '10',
        },
        body: JSON.stringify({ timestamp }),
      });

      const failure = await parseClientFailure(response, options());

      expectManualFailure(failure);
      expect(failure.retry.displayAtMs).toBe(RECEIVED_AT + 10_000);
      expect(failure.retry.retryAtClientMs).toBe(RECEIVED_AT + 10_000);
    },
  );

  it('normalizes and bounds body error codes without retaining raw error data', async () => {
    const valid = mockResponse({
      body: JSON.stringify({ error: ' rate_limit_exceeded ' }),
    });
    const invalid = mockResponse({
      body: JSON.stringify({
        error: 'https://example.test/path?wallet=secret',
      }),
    });
    const tooLong = mockResponse({
      body: JSON.stringify({ error: `A${'B'.repeat(64)}` }),
    });

    await expect(parseClientFailure(valid.response, options())).resolves.toMatchObject({
      errorCode: 'RATE_LIMIT_EXCEEDED',
    });
    await expect(parseClientFailure(invalid.response, options())).resolves.toMatchObject({
      errorCode: null,
    });
    await expect(parseClientFailure(tooLong.response, options())).resolves.toMatchObject({
      errorCode: null,
    });
  });

  it('retains only closed fields and always uses caller-owned UI copy', async () => {
    const sensitiveValues = [
      'server body message with wallet 0xsecret',
      'https://example.test/api?lat=35&lng=139',
      'raw stack and database detail',
    ];
    const { response } = mockResponse({
      body: JSON.stringify({
        message: sensitiveValues[0],
        url: sensitiveValues[1],
        query: 'lat=35&lng=139',
        error: sensitiveValues[2],
        details: { token: 'secret-token' },
        retryAfter: 5,
      }),
    });

    const failure = await parseClientFailure(response, options());
    const serialized = JSON.stringify(failure);

    expect(Object.keys(failure).sort()).toEqual(
      ['errorCode', 'incident', 'message', 'requiresManualRetry', 'retry', 'status'].sort(),
    );
    expect(failure.message).toBe('Please retry from the screen.');
    for (const sensitive of sensitiveValues) {
      expect(serialized).not.toContain(sensitive);
    }
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('lat=35');
  });

  it.each([
    ['invalid JSON', '{not-json', undefined],
    ['empty body', '', undefined],
    ['JSON array', '[]', undefined],
    ['JSON primitive', '"RATE_LIMIT_EXCEEDED"', undefined],
    ['throwing body reader', '{}', new Error('stream failed')],
  ])(
    'is non-throwing for %s and consumes the body exactly once',
    async (_label, body, textError) => {
      const { response, text } = mockResponse({ body, textError });

      const failure = await parseClientFailure(response, options());

      expectManualFailure(failure);
      expect(failure.errorCode).toBeNull();
      expect(failure.retry.afterSeconds).toBe(60);
      expect(text).toHaveBeenCalledTimes(1);
    },
  );

  it('does not parse an oversized body or expose any of it', async () => {
    const secret = 'wallet-secret';
    const { response, text } = mockResponse({
      body: JSON.stringify({
        error: 'RATE_LIMIT_EXCEEDED',
        message: secret.repeat(2_000),
      }),
    });

    const failure = await parseClientFailure(response, options());

    expect(failure.errorCode).toBeNull();
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(text).toHaveBeenCalledTimes(1);
  });
});

describe('createNetworkFailure', () => {
  it('creates a serializable, non-manual failure with closed caller copy', () => {
    const failure = createNetworkFailure('Network unavailable.', {
      createIncidentId: () => CLIENT_INCIDENT_ID,
    });

    expect(failure).toEqual({
      status: null,
      errorCode: null,
      message: 'Network unavailable.',
      incident: { source: 'client', id: CLIENT_INCIDENT_ID },
      requiresManualRetry: false,
      retry: null,
    });
    expect(() => JSON.stringify(failure)).not.toThrow();
  });
});
