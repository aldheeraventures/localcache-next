import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterDownloads,
  formatBytes,
  getDownloadActions,
  getDownloadCounts,
  hasBrowserSafetyWarning,
  summarizeDownloadItem
} from '../extension/download-model.js';

const base = {
  id: 7,
  state: 'in_progress',
  paused: false,
  canResume: true,
  filename: 'C:\\Users\\Test\\Downloads\\archive.zip',
  url: 'https://downloads.example.test/file.zip?token=secret-value',
  finalUrl: 'https://cdn.example.test/file.zip?token=other-secret',
  referrer: 'https://private.example.test/account?session=do-not-show',
  bytesReceived: 50,
  totalBytes: 100,
  danger: 'safe',
  error: '',
  startTime: '2026-12-30T10:00:00.000Z'
};

test('summary exposes basename and hostname but never raw URLs, query tokens or full paths', () => {
  const summary = summarizeDownloadItem(base);
  assert.equal(summary.filename, 'archive.zip');
  assert.equal(summary.sourceHost, 'cdn.example.test');
  assert.equal(summary.progress, 50);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('secret-value'), false);
  assert.equal(serialized.includes('private.example.test'), false);
  assert.equal(serialized.includes('C:\\Users'), false);
  assert.equal(Object.hasOwn(summary, 'url'), false);
  assert.equal(Object.hasOwn(summary, 'referrer'), false);
});

test('summary rejects malformed, private-incognito and unsupported-state items', () => {
  assert.equal(summarizeDownloadItem(null), null);
  assert.equal(summarizeDownloadItem({ ...base, id: -1 }), null);
  assert.equal(summarizeDownloadItem({ ...base, incognito: true }), null);
  assert.equal(summarizeDownloadItem({ ...base, state: 'unknown' }), null);
});

test('progress stays bounded and unknown total sizes do not show false percentages', () => {
  assert.equal(summarizeDownloadItem({ ...base, bytesReceived: 150, totalBytes: 100 }).progress, 100);
  assert.equal(summarizeDownloadItem({ ...base, bytesReceived: -1, totalBytes: 0 }).progress, null);
});

test('available actions are limited to operations appropriate for each state', () => {
  assert.deepEqual(getDownloadActions(summarizeDownloadItem(base)), ['pause', 'cancel']);
  assert.deepEqual(getDownloadActions(summarizeDownloadItem({ ...base, paused: true })), ['resume', 'cancel']);
  assert.deepEqual(getDownloadActions(summarizeDownloadItem({ ...base, state: 'complete' })), ['show', 'erase']);
  assert.deepEqual(getDownloadActions(summarizeDownloadItem({ ...base, state: 'interrupted', canResume: false })), ['erase']);
  assert.deepEqual(getDownloadActions(summarizeDownloadItem({ ...base, state: 'interrupted', canResume: true })), ['resume', 'erase']);
});

test('browser danger warnings remain visible unless Chrome reports safe/accepted/unknown', () => {
  assert.equal(hasBrowserSafetyWarning(summarizeDownloadItem({ ...base, danger: 'safe' })), false);
  assert.equal(hasBrowserSafetyWarning(summarizeDownloadItem({ ...base, danger: 'uncommon' })), true);
});

test('search and filters operate only over local display-safe fields', () => {
  const items = [
    summarizeDownloadItem(base),
    summarizeDownloadItem({ ...base, id: 8, state: 'complete', filename: '/tmp/report.pdf', url: 'https://docs.example.test/report.pdf', finalUrl: 'https://docs.example.test/report.pdf' })
  ];
  assert.equal(filterDownloads(items, 'active').length, 1);
  assert.equal(filterDownloads(items, 'complete', 'docs.example').length, 1);
  assert.equal(filterDownloads(items, 'all', 'secret-value').length, 0);
  assert.deepEqual(getDownloadCounts(items), { total: 2, active: 1, complete: 1, interrupted: 0 });
});

test('byte formatter reports unknown values explicitly', () => {
  assert.equal(formatBytes(-1), 'Size unknown');
  assert.equal(formatBytes(1024), '1.0 KiB');
});
