import test from 'node:test';
import assert from 'node:assert/strict';
import { attachNavigationEventListeners, detachNavigationEventListeners } from '../src/platform/navigation-events.js';

function fakeNavigation({ throwOnAdd = false } = {}) {
  const created = new Set();
  const committed = new Set();
  const event = (set) => ({
    addListener(handler) {
      if (throwOnAdd) throw new Error('permission missing');
      set.add(handler);
    },
    removeListener(handler) { set.delete(handler); }
  });
  return {
    api: { onCreatedNavigationTarget: event(created), onCommitted: event(committed) },
    created,
    committed
  };
}

const handlers = { onCreatedNavigationTarget() {}, onCommitted() {} };

test('attaches both navigation listeners synchronously when the permission is available', () => {
  const nav = fakeNavigation();
  assert.equal(attachNavigationEventListeners(nav.api, handlers), true);
  assert.equal(nav.created.has(handlers.onCreatedNavigationTarget), true);
  assert.equal(nav.committed.has(handlers.onCommitted), true);
});

test('fails closed and cleans partial listeners when optional permission is unavailable', () => {
  const nav = fakeNavigation({ throwOnAdd: true });
  assert.equal(attachNavigationEventListeners(nav.api, handlers), false);
  assert.equal(nav.created.size, 0);
  assert.equal(nav.committed.size, 0);
});

test('detaches both listeners on permission revocation', () => {
  const nav = fakeNavigation();
  attachNavigationEventListeners(nav.api, handlers);
  detachNavigationEventListeners(nav.api, handlers);
  assert.equal(nav.created.size, 0);
  assert.equal(nav.committed.size, 0);
});

test('tolerates unavailable optional navigation namespace', () => {
  assert.equal(attachNavigationEventListeners(undefined, handlers), false);
  assert.doesNotThrow(() => detachNavigationEventListeners(undefined, handlers));
});


test('attaches popup-target detection even when onCommitted is unavailable', () => {
  const nav = fakeNavigation();
  delete nav.api.onCommitted;
  assert.equal(attachNavigationEventListeners(nav.api, handlers), true);
  assert.equal(nav.created.has(handlers.onCreatedNavigationTarget), true);
});
