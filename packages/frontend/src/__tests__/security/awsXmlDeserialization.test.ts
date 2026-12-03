/**
 * @jest-environment node
 *
 * Issue #176 — guard for the `fast-xml-parser` security override (pinned to 5.7.3 in
 * pnpm-workspace.yaml `overrides`). Only S3 uses fast-xml-parser (the REST-XML protocol;
 * DynamoDB is JSON), so this exercises the real AWS SDK XML *deserialization* path.
 *
 * We keep a REAL `S3Client` and inject a custom `requestHandler` that returns a canned S3
 * XML body — fully mocking `S3Client` (as og/__tests__/s3-cache.test.ts does) would bypass
 * the parser entirely and prove nothing about the override. The SDK runs fast-xml-parser in
 * both the success and the `<Error>` paths.
 *
 * Runs under the `node` environment because the default jest env is jsdom
 * (jest.config.mjs) and the AWS SDK request pipeline needs Node stream/crypto APIs.
 */
import { Readable } from 'node:stream';
import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';

/** Build an S3Client whose transport returns a fixed XML body, so no network is touched. */
function s3WithXmlResponse(statusCode: number, xml: string): S3Client {
  return new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    requestHandler: {
      // The deserializer collects this body and parses it with fast-xml-parser.
      handle: async () => ({
        response: {
          statusCode,
          reason: statusCode >= 400 ? 'Error' : 'OK',
          headers: { 'content-type': 'application/xml' },
          body: Readable.from([Buffer.from(xml, 'utf-8')]),
        },
      }),
      updateHttpClientConfig: () => {},
      httpHandlerConfigs: () => ({}),
    } as never,
  });
}

describe('AWS SDK S3 XML deserialization (fast-xml-parser override, Issue #176)', () => {
  it('parses a 200 ListObjectsV2 XML result without throwing', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
        <Name>norosi-og-cache</Name>
        <KeyCount>2</KeyCount>
        <IsTruncated>false</IsTruncated>
        <Contents><Key>og/137/0xabc.png</Key><Size>1234</Size></Contents>
        <Contents><Key>og/138/0xdef.png</Key><Size>5678</Size></Contents>
      </ListBucketResult>`;

    const client = s3WithXmlResponse(200, xml);
    const out = await client.send(new ListObjectsV2Command({ Bucket: 'norosi-og-cache' }));

    // If fast-xml-parser parsed the body, these typed fields are populated.
    expect(out.KeyCount).toBe(2);
    expect(out.IsTruncated).toBe(false);
    expect(out.Contents?.map((c) => c.Key)).toEqual(['og/137/0xabc.png', 'og/138/0xdef.png']);
  });

  it('parses an <Error> body and throws a parsed S3 service exception', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <Error>
        <Code>NoSuchBucket</Code>
        <Message>The specified bucket does not exist.</Message>
        <BucketName>norosi-og-cache</BucketName>
        <RequestId>TESTREQ123</RequestId>
      </Error>`;

    // ListObjectsV2 (no streaming body member) so the error deserializer collects + parses
    // the XML cleanly. The error path also runs fast-xml-parser; the call must REJECT (not
    // "no throw"), and the rejection must carry the <Code> the parser extracted from the XML.
    const client = s3WithXmlResponse(404, xml);

    let caught: (Error & { name?: string }) | undefined;
    try {
      await client.send(new ListObjectsV2Command({ Bucket: 'norosi-og-cache' }));
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    // Proof the <Error> XML was deserialized by fast-xml-parser: the parsed Code surfaces on
    // the thrown error. (We assert on the parsed value, not the exact SDK exception subclass,
    // which is brittle under pnpm module duplication / synthetic transport responses.)
    expect(`${caught?.name} ${caught?.message}`).toContain('NoSuchBucket');
  });
});
