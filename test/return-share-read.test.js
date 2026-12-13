import test from 'node:test';
import assert from 'node:assert/strict';
import { shareRead } from '../src/modules/return-workflows/share-read.js';

test('only overlapping reads of the same scope and page share work', async () => {
  let calls = 0;
  const read = (warehouse, page) => shareRead(['documents', warehouse, page], async () => ++calls);
  assert.deepEqual(await Promise.all([read('A', 1), read('A', 1), read('B', 1), read('A', 2)]), [1, 1, 2, 3]);
  assert.equal(await read('A', 1), 4);
});

test('a failed read is not reused on retry', async () => {
  await assert.rejects(shareRead(['lot'], async () => { throw new Error('offline'); }), /offline/);
  assert.equal(await shareRead(['lot'], async () => 'ready'), 'ready');
});
