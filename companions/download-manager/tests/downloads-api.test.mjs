import test from 'node:test';
import assert from 'node:assert/strict';
import { invokeDownloadsMethod } from '../extension/downloads-api.js';

test('callback APIs resolve with callback value', async () => {
  const api = { search: (_query, callback) => callback([{ id: 1 }]) };
  assert.deepEqual(await invokeDownloadsMethod(api, {}, 'search', [{}]), [{ id: 1 }]);
});

test('callback APIs surface runtime.lastError', async () => {
  const runtime = { lastError: null };
  const api = { cancel: (_id, callback) => { runtime.lastError = { message: 'not active' }; callback(); runtime.lastError = null; } };
  await assert.rejects(invokeDownloadsMethod(api, runtime, 'cancel', [2]), /not active/);
});

test('Promise-capable APIs resolve without double settlement', async () => {
  const api = { pause: () => Promise.resolve('paused') };
  assert.equal(await invokeDownloadsMethod(api, {}, 'pause', [3]), 'paused');
});

test('void browser methods are called without a callback and resolve immediately', async () => {
  let called = false;
  const api = { showDefaultFolder: () => { called = true; } };
  assert.equal(await invokeDownloadsMethod(api, {}, 'showDefaultFolder'), undefined);
  assert.equal(called, true);
});

test('void show method is invoked immediately without a callback', async () => {
  let shown = 0;
  const api = { show: (id) => { shown = id; } };
  assert.equal(await invokeDownloadsMethod(api, {}, 'show', [11]), undefined);
  assert.equal(shown, 11);
});

test('missing methods fail visibly', async () => {
  await assert.rejects(invokeDownloadsMethod({}, {}, 'open'), /does not support/);
});
