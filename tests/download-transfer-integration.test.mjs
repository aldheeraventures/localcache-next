import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { probeRangeSupport, fetchValidatedSegment } from '../src/protection/download-transfer.js';
import { IncrementalSha256 } from '../src/protection/download-digest.js';

const bytes = Uint8Array.from({ length: 37_123 }, (_, index) => (index * 17 + (index >>> 3) + 29) & 0xff);
const etag = '"localcache-integration-v1"';
const sha256 = createHash('sha256').update(bytes).digest('hex');

async function startRangeServer() {
  const server = createServer((request, response) => {
    if (request.url !== '/file.bin?token=fixture') {
      response.writeHead(404).end();
      return;
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    if (!range || request.headers['if-range'] && request.headers['if-range'] !== etag) {
      response.writeHead(200, { 'content-length': bytes.length, etag }).end(bytes);
      return;
    }
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), bytes.length - 1);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= bytes.length) {
      response.writeHead(416, { 'content-range': `bytes */${bytes.length}` }).end();
      return;
    }
    const chunk = bytes.slice(start, end + 1);
    response.writeHead(206, {
      'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${bytes.length}`,
      'content-length': chunk.length,
      'content-encoding': 'identity',
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="fixture.bin"',
      etag,
      'repr-digest': `sha-256=:${Buffer.from(sha256, 'hex').toString('base64')}:`
    }).end(chunk);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}/file.bin?token=fixture` };
}

test('local HTTP range fixture completes a multi-segment transfer with contiguous bytes and matching SHA-256', async (t) => {
  const { server, url } = await startRangeServer();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const plan = await probeRangeSupport(url, { segmentBytes: 1024, credentials: 'omit' });
  assert.equal(plan.totalBytes, bytes.length);
  assert.deepEqual(plan.expectedSha256, sha256);
  assert.equal(plan.validator.value, etag);
  assert.equal(plan.filename, 'fixture.bin');

  const parts = await Promise.all(plan.segments.map((segment) => fetchValidatedSegment(plan.url, segment, plan.validator, {
    expectedFinalUrl: plan.url,
    totalBytes: plan.totalBytes,
    credentials: 'omit'
  })));
  const assembled = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  const incremental = new IncrementalSha256();
  for (const part of parts) {
    assembled.set(part, offset);
    offset += part.length;
    incremental.update(part);
  }
  assert.deepEqual(assembled, bytes);
  assert.equal(offset, bytes.length);
  assert.equal(incremental.digest(), sha256);
});
