import test from 'node:test';
import assert from 'node:assert/strict';
import { PopupTargetRegistry } from '../src/protection/popup-targets.js';

test('tracks only valid popup tab IDs without storing destinations', () => {
  const targets = new PopupTargetRegistry();
  assert.equal(targets.add({ tabId: 4, sourceTabId: 2, timestamp: 100 }), true);
  assert.deepEqual(targets.get(4, 101), { sourceTabId: 2, createdAt: 100, expiresAt: 15100 });
  assert.equal(targets.add({ tabId: -1, timestamp: 100 }), false);
});

test('expires popup targets after the bounded redirect-check window', () => {
  const targets = new PopupTargetRegistry({ ttlMs: 1_000 });
  targets.add({ tabId: 7, timestamp: 10 });
  assert.ok(targets.get(7, 1_009));
  assert.equal(targets.get(7, 1_010), null);
  assert.equal(targets.targets.size, 0);
});

test('keeps the registry bounded and evicts the oldest entry', () => {
  const targets = new PopupTargetRegistry({ maxTargets: 2, ttlMs: 10_000 });
  targets.add({ tabId: 1, timestamp: 100 });
  targets.add({ tabId: 2, timestamp: 101 });
  targets.add({ tabId: 3, timestamp: 102 });
  assert.equal(targets.targets.size, 2);
  assert.equal(targets.get(1, 103), null);
  assert.ok(targets.get(2, 103));
  assert.ok(targets.get(3, 103));
});

test('removes closed tabs and can clear all pending targets', () => {
  const targets = new PopupTargetRegistry();
  targets.add({ tabId: 1 });
  targets.add({ tabId: 2 });
  assert.equal(targets.remove(1), true);
  targets.clear();
  assert.equal(targets.targets.size, 0);
});
