import test from 'node:test';
import assert from 'node:assert/strict';
import { createStartupReconciler } from '../src/core/startup-reconciler.js';

test('runs startup services in order and returns their results', async () => {
  const order = [];
  const reconcile = createStartupReconciler([
    { name: 'state', run: async (reason) => { order.push(`state:${reason}`); return 'ready'; } },
    { name: 'protection', run: async (reason) => { order.push(`protection:${reason}`); return true; } }
  ]);

  const report = await reconcile('worker-start');
  assert.deepEqual(order, ['state:worker-start', 'protection:worker-start']);
  assert.equal(report.ok, true);
  assert.equal(report.results.state.value, 'ready');
  assert.equal(report.results.protection.value, true);
  assert.deepEqual(report.failed, []);
});

test('isolates a failed service so all remaining services still start', async () => {
  const order = [];
  const errors = [];
  const reconcile = createStartupReconciler([
    { name: 'downloads', run: async () => { order.push('downloads'); throw new Error('permission missing'); } },
    { name: 'learning', run: async () => { order.push('learning'); return 'active'; } }
  ], { onError: (error) => errors.push(error) });

  const report = await reconcile('permission-added');
  assert.deepEqual(order, ['downloads', 'learning']);
  assert.equal(report.ok, false);
  assert.deepEqual(report.failed, ['downloads']);
  assert.equal(report.results.downloads.error, 'permission missing');
  assert.equal(report.results.learning.value, 'active');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].name, 'downloads');
});

test('serializes overlapping startup and permission reconciliations', async () => {
  const order = [];
  const reconcile = createStartupReconciler([
    { name: 'engine', run: async (reason) => {
      order.push(`start:${reason}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push(`end:${reason}`);
    } }
  ]);

  const first = reconcile('worker-start');
  const second = reconcile('permission-added');
  await Promise.all([first, second]);
  assert.deepEqual(order, [
    'start:worker-start', 'end:worker-start',
    'start:permission-added', 'end:permission-added'
  ]);
});

test('a failed reconciliation does not poison future runs', async () => {
  let attempts = 0;
  const reconcile = createStartupReconciler([
    { name: 'engine', run: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('temporary error');
      return 'ready';
    } }
  ]);

  const failed = await reconcile('first');
  const passed = await reconcile('second');
  assert.equal(failed.ok, false);
  assert.equal(passed.ok, true);
  assert.equal(passed.results.engine.value, 'ready');
});

test('rejects invalid or duplicate startup steps', () => {
  assert.throws(() => createStartupReconciler([]), /At least one startup step/);
  assert.throws(() => createStartupReconciler([{ name: 'x', run: () => {} }, { name: 'x', run: () => {} }]), /Duplicate startup step/);
  assert.throws(() => createStartupReconciler([{ name: ' ', run: () => {} }]), /non-empty name/);
});