import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialTaskQueue } from '../src/core/serial-task-queue.js';

test('runs cross-feature mutations in order', async () => {
  const queue = new SerialTaskQueue();
  const seen = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queue.run(async () => { seen.push('first-start'); await gate; seen.push('first-end'); });
  const second = queue.run(async () => { seen.push('second'); });
  await Promise.resolve();
  assert.deepEqual(seen, ['first-start']);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(seen, ['first-start', 'first-end', 'second']);
});

test('continues accepting tasks after an operation rejects', async () => {
  const queue = new SerialTaskQueue();
  await assert.rejects(queue.run(async () => { throw new Error('expected'); }), /expected/);
  assert.equal(await queue.run(async () => 'next task'), 'next task');
});

test('rejects non-function queue operations', () => {
  const queue = new SerialTaskQueue();
  assert.throws(() => queue.run(null), /must be a function/);
});
