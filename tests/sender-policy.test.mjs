import test from 'node:test';
import assert from 'node:assert/strict';
import { isExtensionUiSender } from '../src/platform/sender-policy.js';

const runtime = { id: 'extension-id', getURL: (path = '') => `chrome-extension://extension-id/${path}` };

test('accepts messages from extension-owned pages without tab context', () => {
  assert.equal(isExtensionUiSender({ id: 'extension-id', url: 'chrome-extension://extension-id/src/ui/popup.html' }, runtime), true);
});

test('accepts extension-owned dashboard pages opened in regular browser tabs', () => {
  assert.equal(isExtensionUiSender({
    id: 'extension-id',
    url: 'chrome-extension://extension-id/src/ui/dashboard.html?sourceTabId=44',
    tab: { id: 99, url: 'chrome-extension://extension-id/src/ui/dashboard.html', openerTabId: 44 }
  }, runtime), true);
});

test('rejects content scripts running in websites even when sender id is this extension', () => {
  assert.equal(isExtensionUiSender({ id: 'extension-id', url: 'https://example.com/', tab: { id: 4 } }, runtime), false);
});

test('rejects another extension', () => {
  assert.equal(isExtensionUiSender({ id: 'other-extension', url: 'chrome-extension://other-extension/popup.html' }, runtime), false);
});

test('rejects extension URL without a matching sender id', () => {
  assert.equal(isExtensionUiSender({ url: 'chrome-extension://extension-id/src/ui/popup.html' }, runtime), false);
});

test('rejects URL prefixes that only imitate the extension base URL', () => {
  assert.equal(isExtensionUiSender({ id: 'extension-id', url: 'chrome-extension://extension-id.evil/src/ui/dashboard.html' }, runtime), false);
});

test('fails closed when runtime URL cannot be resolved', () => {
  assert.equal(isExtensionUiSender({ id: 'extension-id', url: 'chrome-extension://extension-id/popup.html' }, {}), false);
});
