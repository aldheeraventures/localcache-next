import test from 'node:test';
import assert from 'node:assert/strict';
import { DownloadClickIntentRegistry } from '../src/protection/download-click-intents.js';

const url = 'https://cdn.example.test/file.zip?token=alpha';
const source = 'https://docs.example.test/article';
const key = '6a112233-4455-6677-8899-aabbccddeeff';
function make({ now = 10_000 } = {}) {
  let time = now;
  const registry = new DownloadClickIntentRegistry({ now: () => time });
  return { registry, setTime(value) { time = value; } };
}
function click(registry, overrides = {}) {
  return registry.record({ tabId: 8, frameId: 0, url, elementKey: key, incognito: false, sourceUrl: source, timestamp: 10_000, ...overrides });
}
function request(registry, requestId = 'r1', overrides = {}) {
  return registry.registerRequest({ requestId, tabId: 8, frameId: 0, url, type: 'other', method: 'GET', timeStamp: 10_020, ...overrides });
}
function item(overrides = {}) {
  // browser.downloads.DownloadItem does not expose tabId; correlate the item
  // with the observed request using its original URL, start time and redirects.
  return { id: 99, url, finalUrl: url, startTime: new Date(10_030).toISOString(), state: 'in_progress', danger: 'safe', ...overrides };
}

test('only an exact user click can bind a download request and redirect chain', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(request(registry), true);
  const redirected = 'https://storage.example.test/file?id=7&token=alpha';
  assert.equal(registry.recordRedirect({ requestId: 'r1', url, redirectUrl: redirected }), true);
  const result = registry.matchDownload(item({ finalUrl: redirected }));
  assert.equal(result.sourceTabId, 8);
  assert.equal(result.sourceFrameId, 0);
  assert.deepEqual(result.redirectChain, [url, redirected]);
  assert.equal(registry.clicks.size, 0);
});

test('only short-lived candidate file requests may bridge a request-event race', () => {
  const { registry } = make();
  assert.equal(registry.registerRequest({ requestId: 'early-page', tabId: 8, frameId: 0, url: 'https://cdn.example.test/article', type: 'main_frame', method: 'GET', timeStamp: 9_990 }), false);
  assert.equal(registry.registerRequest({ requestId: 'early-download', tabId: 8, frameId: 0, url, type: 'other', method: 'GET', timeStamp: 9_990 }), false);
  assert.equal(click(registry), true);
  const matched = registry.matchDownload(item());
  assert.equal(matched?.nativeDownloadId, 99);
  assert.equal(registry.clicks.size, 0, 'the early file request was correlated and the matching native download was consumed');
  assert.equal(registry.requestRecords.size, 0);
});

test('a second identical request makes click-to-request causality ambiguous', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(request(registry, 'first'), true);
  assert.equal(request(registry, 'second'), false);
  assert.equal(registry.matchDownload(item()), null);
});

test('query-token differences are never treated as the clicked destination', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(registry.registerRequest({ requestId: 'wrong', tabId: 8, frameId: 0, url: url.replace('alpha', 'beta'), type: 'other', method: 'GET', timeStamp: 10_020 }), false);
  assert.equal(request(registry), true);
  assert.equal(registry.matchDownload(item({ url: url.replace('alpha', 'beta') })), null);
});

test('a browser final URL outside the observed redirect chain is rejected', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(request(registry), true);
  assert.equal(registry.matchDownload(item({ finalUrl: 'https://other.example.test/forged.zip' })), null);
});

test('rapid repeated exact clicks become ambiguous rather than adopting one download', () => {
  const { registry, setTime } = make();
  assert.equal(click(registry), true);
  setTime(10_200);
  assert.equal(click(registry, { timestamp: 10_200, elementKey: '7b112233-4455-6677-8899-aabbccddeeff' }), false);
  assert.equal(registry.matchDownload(item()), null);
});

test('non-GET requests and insecure links from HTTPS pages are never adopted', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(registry.registerRequest({ requestId: 'post', tabId: 8, frameId: 0, url, type: 'other', method: 'POST', timeStamp: 10_020 }), false);
  assert.equal(registry.matchDownload(item()), null);
  assert.equal(registry.record({ tabId: 8, frameId: 0, url: 'http://cdn.example.test/file.zip', elementKey: key, incognito: false, sourceUrl: 'https://docs.example.test/article', timestamp: 10_000 }), false);
});

test('private, embedded-frame and sensitive contexts cannot create download intents', () => {
  const { registry } = make();
  assert.equal(click(registry, { incognito: true }), false);
  assert.equal(click(registry, { frameId: 2 }), false);
  assert.equal(click(registry, { sourceUrl: 'https://bank.example.test/account' }), false);
  assert.equal(click(registry, { url: 'https://example.test/kyc/document.pdf' }), false);
});

test('untrusted download dangers, missing tab provenance and unknown IDs are not adopted', () => {
  const { registry } = make();
  click(registry); request(registry);
  assert.equal(registry.matchDownload(item({ danger: 'file' })), null);
  assert.equal(registry.matchDownload(item({ id: -1 })), null);
  assert.equal(registry.matchDownload(item({ startTime: undefined })), null, 'without a native start time the request cannot be joined safely');
});

test('redirects must be contiguous, bounded and cannot downgrade HTTPS', () => {
  const { registry } = make();
  click(registry); request(registry);
  assert.equal(registry.recordRedirect({ requestId: 'r1', url: 'https://wrong.example.test/a', redirectUrl: 'https://next.example.test/b' }), false);
  assert.equal(registry.recordRedirect({ requestId: 'r1', url, redirectUrl: 'http://cdn.example.test/file.zip' }), false);
  assert.equal(registry.matchDownload(item({ finalUrl: 'http://cdn.example.test/file.zip' })), null);
});

test('Chrome-style DownloadItem without tabId is joined by exact request and start time', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(request(registry), true);
  const matched = registry.matchDownload(item());
  assert.equal(matched?.sourceTabId, 8);
  assert.equal(matched?.nativeDownloadId, 99);
});

test('same-URL request from another tab makes DownloadItem attribution ambiguous', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(request(registry, 'clicked-tab'), true);
  assert.equal(registry.registerRequest({
    requestId: 'other-tab', tabId: 19, frameId: 0, url,
    type: 'main_frame', method: 'GET', timeStamp: 10_021
  }), false);
  assert.equal(registry.matchDownload(item()), null);
});

test('an early main-frame file request can be reconciled with the exact click message', () => {
  const { registry } = make();
  assert.equal(registry.registerRequest({
    requestId: 'early-main-frame', tabId: 8, frameId: 0, url,
    type: 'main_frame', method: 'GET', timeStamp: 9_990
  }), false);
  assert.equal(click(registry), true);
  const matched = registry.matchDownload(item());
  assert.equal(matched?.nativeDownloadId, 99);
  assert.equal(matched?.sourceTabId, 8);
  assert.equal(registry.requestRecords.size, 0, 'the early main-frame request is uniquely joined to the click and consumed');
});

test('tab removal and request failure clear short-lived click metadata', () => {
  const { registry } = make();
  click(registry); request(registry);
  assert.equal(registry.removeRequest('r1'), true);
  assert.equal(registry.matchDownload(item()), null);
  click(registry, { timestamp: 20_000, elementKey: '8c112233-4455-6677-8899-aabbccddeeff' });
  registry.removeTab(8);
  assert.equal(registry.clicks.size, 0);
});


test('a same-URL request outside the click adjacency window is not attributed', () => {
  const { registry } = make();
  assert.equal(click(registry), true);
  assert.equal(request(registry, 'late-script-request', { timeStamp: 10_500 }), false);
  assert.equal(registry.matchDownload(item({ startTime: new Date(10_510).toISOString() })), null);
});

test('clearing interception removes clicks and all request-ledger metadata', () => {
  const { registry } = make();
  click(registry);
  request(registry);
  assert.equal(registry.clicks.size, 1);
  assert.equal(registry.requestRecords.size, 1);
  registry.clear();
  assert.equal(registry.clicks.size, 0);
  assert.equal(registry.requests.size, 0);
  assert.equal(registry.requestRecords.size, 0);
});
