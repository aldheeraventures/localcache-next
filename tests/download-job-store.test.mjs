import test from 'node:test';
import assert from 'node:assert/strict';
import { DownloadJobStore } from '../src/protection/download-job-store.js';
import { FakeIndexedDB } from './helpers/fake-indexeddb.mjs';

const installCode = 'localcache-test-install-identity-0123456789';
const clickKey = '6a112233-4455-6677-8899-aabbccddeeff';

function createStore(indexedDB) {
  return new DownloadJobStore({ indexedDB, cryptoProvider: globalThis.crypto, getInstallCode: async () => installCode });
}

test('encrypted download queue persists jobs, exact URL fingerprints and encrypted segments across store instances', async () => {
  const indexedDB = new FakeIndexedDB();
  const first = createStore(indexedDB);
  const created = await first.create({ url: 'https://cdn.example.test/report.zip?token=one', source: 'manual', filename: 'report.zip' });
  assert.ok(created.job.id);

  const stored = await first.get(created.job.id);
  assert.equal(JSON.stringify(stored).includes('token=one'), false);
  assert.ok(stored.urlCipher?.ciphertext);
  assert.equal(await first.decryptUrl(stored), 'https://cdn.example.test/report.zip?token=one');

  await first.update(created.job.id, { state: 'downloading', totalBytes: 4, segmentCount: 1, validator: { kind: 'etag', value: '"v1"' } });
  await first.putSegment(created.job.id, 0, 0, 3, new Uint8Array([1, 2, 3, 4]));
  const rawSegment = [...indexedDB.databases.values()][0].stores.get('segments').records.values().next().value;
  assert.ok(rawSegment.ciphertext);
  assert.equal(JSON.stringify(rawSegment).includes('1,2,3,4'), false);

  const afterRestart = createStore(indexedDB);
  const recoveredBefore = await afterRestart.get(created.job.id);
  assert.deepEqual(recoveredBefore.completedSegments, [0]);
  const restoredSegments = await afterRestart.getSegments(created.job.id);
  assert.deepEqual([...restoredSegments[0].bytes], [1, 2, 3, 4]);
  assert.equal(await afterRestart.decryptUrl(recoveredBefore), 'https://cdn.example.test/report.zip?token=one');
});

test('queue deduplicates exact URLs but preserves signed URL query-token differences', async () => {
  const store = createStore(new FakeIndexedDB());
  const first = await store.create({ url: 'https://cdn.example.test/file.zip?token=alpha', source: 'manual' });
  const exact = await store.create({ url: 'https://cdn.example.test/file.zip?token=alpha', source: 'manual' });
  const different = await store.create({ url: 'https://cdn.example.test/file.zip?token=beta', source: 'manual' });
  assert.ok(first.job.id);
  assert.equal(exact.duplicate.id, first.job.id);
  assert.ok(different.job.id);
  assert.notEqual(different.job.id, first.job.id);
});

test('restart recovery returns active managed jobs to queued while preserving completed ranges and fails waiting handoffs safely', async () => {
  const indexedDB = new FakeIndexedDB();
  const store = createStore(indexedDB);
  const managed = await store.create({ url: 'https://cdn.example.test/file.zip', source: 'manual' });
  await store.update(managed.job.id, { state: 'downloading', totalBytes: 8, segmentCount: 2, validator: { kind: 'etag', value: '"strong"' } });
  await store.putSegment(managed.job.id, 0, 0, 3, new Uint8Array([1, 2, 3, 4]));

  const waiting = await store.create({
    url: 'https://cdn.example.test/clicked.zip', source: 'click', initialState: 'waiting-native',
    sourceTabId: 9, sourceFrameId: 0, sourceElementKey: clickKey, nativeDownloadId: 42
  });
  const restarted = createStore(indexedDB);
  const recovered = await restarted.markRecovered();
  assert.equal(recovered, 2);
  const jobs = await restarted.listInternal();
  assert.equal(jobs.find((job) => job.id === managed.job.id).state, 'queued');
  assert.deepEqual(jobs.find((job) => job.id === managed.job.id).completedSegments, [0]);
  assert.equal(jobs.find((job) => job.id === waiting.job.id).state, 'failed');
  assert.match(jobs.find((job) => job.id === waiting.job.id).error, /browser-native transfer was left untouched/i);
});

test('encrypted segments reject tampering instead of returning modified bytes', async () => {
  const indexedDB = new FakeIndexedDB();
  const store = createStore(indexedDB);
  const created = await store.create({ url: 'https://cdn.example.test/file.zip', source: 'manual' });
  await store.update(created.job.id, { state: 'downloading', totalBytes: 3, segmentCount: 1, validator: { kind: 'etag', value: '"v1"' } });
  await store.putSegment(created.job.id, 0, 0, 2, new Uint8Array([7, 8, 9]));
  const row = [...indexedDB.databases.values()][0].stores.get('segments').records.get(`${created.job.id}:0`);
  const damaged = new Uint8Array(row.ciphertext);
  damaged[0] ^= 0xff;
  row.ciphertext = damaged.buffer;
  await assert.rejects(() => store.getSegment(created.job.id, 0), /could not be decrypted/i);
});
