import test from 'node:test';
import assert from 'node:assert/strict';
import { getDashboardSourceTabId } from '../src/ui/dashboard-context.js';

test('reads a non-negative safe source tab id', () => {
  assert.equal(getDashboardSourceTabId('?sourceTabId=42'), 42);
  assert.equal(getDashboardSourceTabId('?sourceTabId=0'), 0);
});

test('ignores missing, malformed and unsafe source tab ids', () => {
  for (const value of ['', '?other=42', '?sourceTabId=-1', '?sourceTabId=1.5', '?sourceTabId=abc', '?sourceTabId=9007199254740992']) {
    assert.equal(getDashboardSourceTabId(value), null, value);
  }
  assert.equal(getDashboardSourceTabId('x'.repeat(513)), null);
});

test('uses the first sourceTabId parameter and validates it', () => {
  assert.equal(getDashboardSourceTabId('?sourceTabId=42&sourceTabId=99'), 42);
});


import { createDashboardLaunchOptions } from '../src/platform/dashboard-launch.js';

test('dashboard launch keeps the originating HTTP website tab and opener relation', () => {
  const options = createDashboardLaunchOptions('chrome-extension://extension-id/src/ui/dashboard.html', { id: 42, url: 'https://example.com/path' });
  const url = new URL(options.url);
  assert.equal(url.searchParams.get('sourceTabId'), '42');
  assert.equal(options.openerTabId, 42);
});

test('dashboard launch does not attach non-web or invalid tab context', () => {
  const base = 'chrome-extension://extension-id/src/ui/dashboard.html';
  assert.deepEqual(createDashboardLaunchOptions(base, { id: 1, url: 'chrome://settings' }), { url: base });
  assert.deepEqual(createDashboardLaunchOptions(base, { id: -1, url: 'https://example.com' }), { url: base });
  assert.deepEqual(createDashboardLaunchOptions(base, null), { url: base });
});
