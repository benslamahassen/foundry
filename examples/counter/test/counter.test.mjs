import test from 'node:test';
import assert from 'node:assert/strict';
import { current } from '../src/counter.mjs';

test('current returns the count', () => {
  assert.equal(current(1), 1);
});
