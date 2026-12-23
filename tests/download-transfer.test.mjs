import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DownloadTransferError,
  extractFilename,
  fetchValidatedSegment,
  parseContentRange,
  parseSha256Digest,
  parseStrongValidator,
  probeRangeSupport
} from '../src/protection/download-transfer.js';

const url = 'https://cdn.example.test/package.bin?token=a';
function response({ status = 206, headers = {}, body = new Uint8Array([0]), finalUrl = url } = {}) {
  const values = new Headers(headers);
  return {
    status, headers: values, url: finalUrl,
    async arrayBuffer() { return body.slice().buffer; },
    body: { async cancel() {} }
  };
}
const baseHeaders = { 'content-range': 'bytes 0-0/10', etag: '"v1"', 'content-encoding': 'identity', 'content-disposition': 'attachment; filename="safe.bin"' };

test('Content-Range parser rejects malformed, reversed, wildcard and unsafe values', () => {
  assert.deepEqual(parseContentRange('bytes 0-9/10'), { start: 0, end: 9, total: 10, length: 10 });
  for (const value of ['', 'bytes */10', 'bytes 4-3/10', 'bytes 0-10/10', 'bytes 0-1/*', 'bytes -1-0/10', 'bytes 0-999999999999999999999/1000000000000000000000']) {
    assert.equal(parseContentRange(value), null, value);
  }
});

test('only strong ETags are accepted as cross-request representation validators', () => {
  assert.deepEqual(parseStrongValidator(new Headers({ etag: '"v1"' })), { kind: 'etag', value: '"v1"' });
  assert.equal(parseStrongValidator(new Headers({ etag: 'W/"v1"' })), null);
  assert.equal(parseStrongValidator(new Headers({ 'last-modified': 'Wed, 21 Oct 2015 07:28:00 GMT' })), null);
  assert.equal(parseStrongValidator(new Headers()), null);
});

test('only representation digest is accepted for whole-file comparison', () => {
  const expected = Buffer.from('a'.repeat(32)).toString('base64');
  assert.equal(parseSha256Digest(new Headers({ 'repr-digest': `sha-256=:${expected}:` })), Buffer.from('a'.repeat(32)).toString('hex'));
  assert.equal(parseSha256Digest(new Headers({ 'content-digest': `sha-256=:${expected}:` })), null);
  assert.equal(parseSha256Digest(new Headers({ digest: `sha-256=${expected}` })), null);
});

test('filename extraction strips path separators and control characters', () => {
  assert.equal(extractFilename(new Headers({ 'content-disposition': 'attachment; filename="dir\\evil/file.zip"' })), 'dir_evil_file.zip');
});

test('range probe accepts only a one-byte 206 with exact range, size and strong validator', async () => {
  const result = await probeRangeSupport(url, {
    segmentBytes: 4,
    fetchImpl: async (_url, options) => {
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.get('range'), 'bytes=0-0');
      return response({ headers: baseHeaders });
    }
  });
  assert.equal(result.totalBytes, 10);
  assert.equal(result.filename, 'safe.bin');
  assert.deepEqual(result.segments.map(({ start, end }) => [start, end]), [[0, 3], [4, 7], [8, 9]]);
  assert.deepEqual(result.validator, { kind: 'etag', value: '"v1"' });
});

test('range probe rejects servers that ignore Range or return malformed metadata', async () => {
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ status: 200 }) }), (error) => error.code === 'RANGE_UNSUPPORTED');
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ headers: { ...baseHeaders, 'content-range': 'bytes 0-1/10' } }) }), (error) => error.code === 'RANGE_MISMATCH');
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ headers: { 'content-range': 'bytes 0-0/10', etag: 'W/"weak"' } }) }), (error) => error.code === 'NO_STABLE_VALIDATOR');
});

test('range probe rejects missing validator, compressed ranges, oversized objects and redirects that downgrade HTTPS', async () => {
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ headers: { 'content-range': 'bytes 0-0/10' } }) }), (error) => error.code === 'NO_STABLE_VALIDATOR');
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ headers: { ...baseHeaders, 'content-encoding': 'gzip' } }) }), (error) => error.code === 'ENCODED_RANGE');
  await assert.rejects(() => probeRangeSupport(url, { maxBytes: 5, fetchImpl: async () => response({ headers: baseHeaders }) }), (error) => error.code === 'RESOURCE_TOO_LARGE');
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ headers: baseHeaders, finalUrl: 'http://cdn.example.test/package.bin' }) }), (error) => error.code === 'UNSAFE_REDIRECT');
});

test('expired links and changed validators demand refresh instead of combining segments', async () => {
  await assert.rejects(() => probeRangeSupport(url, { fetchImpl: async () => response({ status: 403 }) }), (error) => error.code === 'URL_EXPIRED');
  await assert.rejects(() => probeRangeSupport(url, {
    previousValidator: { kind: 'etag', value: '"old"' },
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.get('if-range'), '"old"');
      return response({ headers: { ...baseHeaders, etag: '"new"' } });
    }
  }), (error) => error.code === 'RESOURCE_CHANGED');
});

test('aborting the probe propagates AbortError for pause semantics', async () => {
  await assert.rejects(() => probeRangeSupport(url, {
    fetchImpl: async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; }
  }), (error) => error.name === 'AbortError');
});

test('segment fetch verifies exact final URL, byte range, validator, encoding and body length', async () => {
  const segment = { index: 1, start: 4, end: 7, length: 4 };
  const bytes = new Uint8Array([4, 5, 6, 7]);
  const fetchImpl = async (_url, options) => {
    assert.equal(options.headers.get('range'), 'bytes=4-7');
    assert.equal(options.headers.get('if-range'), '"v1"');
    return response({ headers: { 'content-range': 'bytes 4-7/10', etag: '"v1"' }, body: bytes });
  };
  assert.deepEqual(await fetchValidatedSegment(url, segment, { kind: 'etag', value: '"v1"' }, { fetchImpl, expectedFinalUrl: url, totalBytes: 10 }), bytes);
});

test('segment fetch rejects mismatch, redirect, validator change and URL expiry', async () => {
  const segment = { index: 0, start: 0, end: 3, length: 4 };
  const validator = { kind: 'etag', value: '"v1"' };
  await assert.rejects(() => fetchValidatedSegment(url, segment, validator, {
    totalBytes: 10, expectedFinalUrl: url,
    fetchImpl: async () => response({ headers: { 'content-range': 'bytes 0-2/10', etag: '"v1"' }, body: new Uint8Array([0, 1, 2, 3]) })
  }), (error) => error.code === 'RANGE_MISMATCH');
  await assert.rejects(() => fetchValidatedSegment(url, segment, validator, {
    totalBytes: 10, expectedFinalUrl: url,
    fetchImpl: async () => response({ headers: { 'content-range': 'bytes 0-3/10', etag: '"v1"' }, finalUrl: 'https://cdn.example.test/other.bin' })
  }), (error) => error.code === 'RESOURCE_CHANGED');
  await assert.rejects(() => fetchValidatedSegment(url, segment, validator, {
    totalBytes: 10, expectedFinalUrl: url,
    fetchImpl: async () => response({ headers: { 'content-range': 'bytes 0-3/10', etag: '"v2"' }, body: new Uint8Array([0, 1, 2, 3]) })
  }), (error) => error.code === 'RESOURCE_CHANGED');
  await assert.rejects(() => fetchValidatedSegment(url, segment, validator, {
    totalBytes: 10, expectedFinalUrl: url,
    fetchImpl: async () => response({ status: 410 })
  }), (error) => error.code === 'URL_EXPIRED');
});
