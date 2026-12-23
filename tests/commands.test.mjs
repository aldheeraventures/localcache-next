import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../src/shared/constants.js';

test('message command names are unique', () => {
  const values = Object.values(COMMANDS);
  assert.equal(new Set(values).size, values.length, 'duplicate command names can silently overwrite object keys');
});
