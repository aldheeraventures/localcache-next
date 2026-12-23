import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRetryDownload,
  callWebExtensionMethod,
  getAvailableDownloadActions,
  getDownloadApiCapabilities,
  summarizeDownloadItem,
  supportsDownloadsApi,
  validateDownloadUrl
} from '../src/protection/download-manager.js';

test('downloads API capability checks do not infer support from browser family', () => {
  assert.equal(supportsDownloadsApi({ downloads: { search() {}, download() {} } }), true);
  assert.equal(supportsDownloadsApi({ downloads: { search() {} } }), false);
  assert.equal(supportsDownloadsApi({}), false);
  const capabilities = getDownloadApiCapabilities({ downloads: { search() {}, download() {}, cancel() {} } });
  assert.deepEqual(capabilities, {
    supported: true, canPause: false, canResume: false, canCancel: true,
    canErase: false, canShow: false, canShowDefaultFolder: false, hasEvents: false
  });
});

test('download URL validation only accepts safe HTTP and HTTPS URLs without embedded credentials', () => {
  assert.equal(validateDownloadUrl('https://example.com/file.zip?token=a%2Fb'), 'https://example.com/file.zip?token=a%2Fb');
  assert.equal(validateDownloadUrl('http://example.com/file'), 'http://example.com/file');
  for (const invalid of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/file', 'https://user:pass@example.com/a', 'not a url', `https://example.com/${'x'.repeat(8_200)}`]) {
    assert.equal(validateDownloadUrl(invalid), null, invalid);
  }
});

test('download summaries expose bounded metadata, not raw URLs, paths, referrers or query strings', () => {
  const item = summarizeDownloadItem({
    id: 42,
    filename: '/Users/person/Downloads/private-report.pdf',
    url: 'https://files.example.com/private-report.pdf?token=secret',
    referrer: 'https://account.example.com/private?session=secret',
    state: 'in_progress',
    bytesReceived: 500,
    totalBytes: 1_000,
    danger: 'safe',
    startTime: '2026-12-23T10:00:00.000Z',
    exists: false
  });
  assert.equal(item.filename, 'private-report.pdf');
  assert.equal(item.sourceHost, 'files.example.com');
  assert.equal(item.progress, 50);
  assert.equal(item.retryTargetAvailable, true);
  assert.equal(Object.hasOwn(item, 'url'), false);
  assert.equal(Object.hasOwn(item, 'referrer'), false);
  assert.equal(Object.hasOwn(item, 'filenamePath'), false);
  assert.equal(JSON.stringify(item).includes('secret'), false);
  assert.equal(summarizeDownloadItem({ id: -1 }), null);
});

test('retry is restricted to interrupted items with HTTP(S) targets and safe or unknown browser warnings', () => {
  const safe = summarizeDownloadItem({ id: 1, url: 'https://example.com/a.zip', state: 'interrupted', danger: 'safe' });
  const unknown = summarizeDownloadItem({ id: 2, url: 'https://example.com/b.zip', state: 'interrupted' });
  const risky = summarizeDownloadItem({ id: 3, url: 'https://example.com/c.exe', state: 'interrupted', danger: 'file' });
  const active = summarizeDownloadItem({ id: 4, url: 'https://example.com/d.zip', state: 'in_progress', danger: 'safe' });
  assert.equal(canRetryDownload(safe), true);
  assert.equal(canRetryDownload(unknown), true);
  assert.equal(canRetryDownload(risky), false);
  assert.equal(canRetryDownload(active), false);
});

test('native controls are exposed only where the browser API and item state allow them', () => {
  const item = summarizeDownloadItem({ id: 1, url: 'https://example.com/a', filename: 'a', state: 'in_progress', paused: false, canResume: false });
  const allowed = getAvailableDownloadActions(item, { canPause: true, canResume: true, canCancel: true, canShow: true, canErase: true });
  assert.deepEqual(allowed, { pause: true, resume: false, cancel: true, retry: false, show: false, erase: true });
  const completed = summarizeDownloadItem({ id: 2, filename: 'b', state: 'complete', exists: true });
  assert.equal(getAvailableDownloadActions(completed, { canShow: true }).show, true);
});

test('callback-style browser APIs are bridged to promises and surface lastError', async () => {
  const namespace = {
    search(query, callback) { callback([{ id: query.id }]); }
  };
  assert.deepEqual(await callWebExtensionMethod(namespace, 'search', [{ id: 9 }], { lastError: null }), [{ id: 9 }]);
  const zeroArityCallbackApi = { search(...args) { queueMicrotask(() => args.at(-1)([{ id: 11 }])); } };
  assert.deepEqual(await callWebExtensionMethod(zeroArityCallbackApi, 'search', [{}], { lastError: null }), [{ id: 11 }]);
  await assert.rejects(
    callWebExtensionMethod({ search(_query, callback) { callback(undefined); } }, 'search', [{}], { lastError: { message: 'permission denied' } }),
    /permission denied/
  );
});

test('Promise-style browser APIs are bridged without leaking callback errors', async () => {
  const namespace = { async search(query) { return [{ id: query.id }]; } };
  assert.deepEqual(await callWebExtensionMethod(namespace, 'search', [{ id: 12 }], null), [{ id: 12 }]);
});
