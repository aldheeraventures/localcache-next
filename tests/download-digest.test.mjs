import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { IncrementalSha256 } from '../src/protection/download-digest.js';

function runChunks(bytes, chunkSize) {
  const digest = new IncrementalSha256();
  for (let offset = 0; offset < bytes.length; offset += chunkSize) digest.update(bytes.subarray(offset, offset + chunkSize));
  return digest.digest();
}

test('incremental SHA-256 matches standard empty, short and multi-block vectors', () => {
  for (const input of ['', 'abc', 'The quick brown fox jumps over the lazy dog']) {
    const bytes = new TextEncoder().encode(input);
    assert.equal(runChunks(bytes, 3), createHash('sha256').update(bytes).digest('hex'));
  }
});

test('incremental SHA-256 is independent of irregular segment boundaries', () => {
  const bytes = Uint8Array.from({ length: 1_000_003 }, (_, index) => (index * 31 + 17) & 0xff);
  const expected = createHash('sha256').update(bytes).digest('hex');
  for (const size of [1, 7, 63, 64, 65, 137, 4096, 65_537]) assert.equal(runChunks(bytes, size), expected, `chunk=${size}`);
});

test('digest cannot be updated or finalized twice', () => {
  const digest = new IncrementalSha256();
  digest.update(new Uint8Array([1, 2, 3]));
  digest.digest();
  assert.throws(() => digest.update(new Uint8Array([4])), /finalized/);
  assert.throws(() => digest.digest(), /finalized/);
});
