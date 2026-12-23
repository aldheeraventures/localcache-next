import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOWNLOAD_JOB_STATES,
  buildPublicDownloadJob,
  canMergeExactDuplicate,
  canResumeManagedJob,
  classifyTransferFailure,
  createDownloadSegmentRanges,
  findDuplicateJob,
  getDownloadJobProgress,
  isActiveDownloadJob,
  isSensitiveDownloadUrl,
  isTerminalDownloadJobState,
  DOWNLOAD_JOB_CONCURRENCY,
  validateDownloadJobInput
} from '../src/protection/download-queue.js';

test('queue accepts only safe HTTP/HTTPS manual GET URLs', () => {
  assert.equal(validateDownloadJobInput({ url: 'https://cdn.example.test/file.zip?token=a%2Fb' }).ok, true);
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://cdn.example.test/a', 'https://user:pass@cdn.example.test/a']) {
    assert.equal(validateDownloadJobInput({ url }).ok, false, url);
  }
});

test('click jobs require exact top-frame provenance with a bounded opaque element key', () => {
  const valid = validateDownloadJobInput({
    url: 'https://cdn.example.test/file.zip?token=one', source: 'click',
    sourceTabId: 4, sourceFrameId: 0, sourceElementKey: '6a112233-4455-6677-8899-aabbccddeeff'
  });
  assert.equal(valid.ok, true);
  assert.equal(validateDownloadJobInput({
    url: 'https://cdn.example.test/file.zip', source: 'click', sourceTabId: 4,
    sourceFrameId: 2, sourceElementKey: '6a112233-4455-6677-8899-aabbccddeeff'
  }).ok, false);
  assert.equal(validateDownloadJobInput({
    url: 'https://cdn.example.test/file.zip', source: 'click', sourceTabId: 4,
    sourceFrameId: 0, sourceElementKey: 'not-an-opaque-key'
  }).ok, false);
});

test('segment ranges form exact contiguous coverage and respect file/segment ceilings', () => {
  assert.deepEqual(createDownloadSegmentRanges(10, 4), [
    { index: 0, start: 0, end: 3, length: 4 },
    { index: 1, start: 4, end: 7, length: 4 },
    { index: 2, start: 8, end: 9, length: 2 }
  ]);
  const large = createDownloadSegmentRanges(17, 8);
  assert.equal(large.reduce((sum, item) => sum + item.length, 0), 17);
  assert.equal(createDownloadSegmentRanges(0).length, 0);
  assert.equal(createDownloadSegmentRanges(Number.MAX_SAFE_INTEGER).length, 0);
  assert.equal(createDownloadSegmentRanges(1, 0).length, 0);
});

test('duplicate identity is exact, preserving query-token differences', () => {
  const jobs = [
    { id: 'one', fingerprint: 'hash-a', state: 'downloading' },
    { id: 'two', fingerprint: 'hash-b', state: 'saved' }
  ];
  assert.equal(findDuplicateJob(jobs, 'hash-a').id, 'one');
  assert.equal(findDuplicateJob(jobs, 'hash-b', { includeCompleted: false }), null);
  assert.equal(canMergeExactDuplicate(jobs[0], 'hash-a'), true);
  assert.equal(canMergeExactDuplicate(jobs[0], 'hash-b'), false);
});

test('public queue jobs redact encrypted URLs, URL tokens and local path data', () => {
  const item = buildPublicDownloadJob({
    id: 'job-1', state: 'downloading', source: 'manual', filename: 'file.zip',
    sourceHost: 'cdn.example.test', totalBytes: 100, receivedBytes: 25,
    urlCipher: { ciphertext: 'opaque-cipher' },
    sourceUrl: 'https://cdn.example.test/file.zip?secret=token',
    localPath: '/Users/person/Downloads/file.zip',
    error: 'No error'
  });
  assert.equal(item.progress, 25);
  const json = JSON.stringify(item);
  for (const forbidden of ['opaque-cipher', 'secret=token', '/Users/person', 'sourceUrl', 'localPath']) {
    assert.equal(json.includes(forbidden), false, forbidden);
  }
  assert.equal(item.canRefresh, false);
});

test('failed and expired click jobs expose a manual fresh-URL recovery action', () => {
  const clickJob = buildPublicDownloadJob({ id: 'job-2', state: 'needs-refresh', source: 'click', filename: 'file.zip' });
  assert.equal(clickJob.canRefresh, true);
});

test('sensitive banking, identity, payment and authentication URLs are excluded', () => {
  for (const url of [
    'https://secure.bank.example/file.pdf',
    'https://hdfcbank.example/download/statement.pdf',
    'https://razorpay.example/receipt.pdf',
    'https://example.test/kyc/document.pdf',
    'https://identity.example.test/download/aadhaar.pdf',
    'https://pay.example.test/receipt.pdf',
    'https://example.test/oauth/file.zip',
    'https://download.example.test/file.zip?workflow=kyc-verification',
    'https://download.example.test/file.zip?purpose=identity'
  ]) assert.equal(isSensitiveDownloadUrl(url), true, url);
  assert.equal(isSensitiveDownloadUrl('https://static.example.test/files/manual.pdf'), false);
  assert.equal(isSensitiveDownloadUrl('file:///etc/passwd'), true);
});

test('progress and queue state helpers remain bounded and explicit', () => {
  assert.equal(DOWNLOAD_JOB_STATES.includes('needs-refresh'), true);
  assert.equal(getDownloadJobProgress({ totalBytes: 100, receivedBytes: 120 }), 100);
  assert.equal(isActiveDownloadJob({ state: 'waiting-native' }), true);
  assert.equal(canResumeManagedJob({ state: 'paused', totalBytes: 10, segmentCount: 1, validator: { kind: 'etag', value: '"v1"' }, completedSegments: [0] }), true);
  assert.equal(canResumeManagedJob({ state: 'paused', totalBytes: 10, validator: '"v1"', completedSegments: [] }), false);
  assert.equal(canResumeManagedJob({ state: 'paused', totalBytes: 10, validator: { kind: 'etag', value: 'W/"weak"' }, completedSegments: [] }), false);
  assert.equal(canResumeManagedJob({ state: 'paused', totalBytes: 10, segmentCount: 1, validator: { kind: 'etag', value: '"v1"' }, completedSegments: [1] }), false);
  assert.equal(classifyTransferFailure({ status: 403 }), 'needs-refresh');
  assert.equal(classifyTransferFailure({ code: 'RANGE_MISMATCH' }), 'failed');
  assert.equal(classifyTransferFailure({ code: 'RESOURCE_CHANGED' }), 'needs-refresh');
  assert.equal(classifyTransferFailure({ name: 'AbortError' }), 'paused');
});


test('terminal download states cannot be reopened and managed jobs run serially', () => {
  for (const state of ['cancelled', 'saved', 'native-complete']) assert.equal(isTerminalDownloadJobState(state), true);
  for (const state of ['queued', 'downloading', 'paused', 'failed']) assert.equal(isTerminalDownloadJobState(state), false);
  assert.equal(DOWNLOAD_JOB_CONCURRENCY, 1);
});
