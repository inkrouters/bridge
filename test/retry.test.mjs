import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryTooNew } from '../retry.mjs';

const failing = (message, times) => {
  let calls = 0;
  return { action: async () => { calls += 1; if (calls <= times) throw new Error(message); return calls; }, calls: () => calls };
};

test('waits for evidence that is not valid yet', async () => assert.equal(await retryTooNew(failing('x: not_yet_valid', 2).action, [1, 1]), 3));
test('gives up in the end', async () => assert.rejects(retryTooNew(failing('not_yet_valid', 9).action, [1, 1]), /not_yet_valid/));
test('never repeats other failures', async () => {
  const other = failing('refused', 9);
  await assert.rejects(retryTooNew(other.action, [1, 1]), /refused/);
  assert.equal(other.calls(), 1);
});
