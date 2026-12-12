import test from 'node:test';
import assert from 'node:assert/strict';
import { putawayRows, putawayProgress } from '../src/modules/putaway/putaway-progress.js';

test('customer putaway moves only accepted good lines and tracks partial placement', () => {
  const good = { _id: 'good', qtyBase: '12', qualityCode: 'GOOD' };
  const receipt = { _id: 'return', documentKind: 'CUSTOMER_RETURN', items: [good, { _id: 'bad', qualityCode: 'DAMAGED' }] };
  assert.deepEqual(putawayRows(receipt), [good]);
  const task = { items: [{ _id: 'pick', sources: [{ documentId: 'return', itemId: 'good' }] }] };
  const postings = [{ movements: [{ sourceLineId: 'pick', toBalanceId: 'bin', quantityBase: '4' }] }];
  assert.equal(putawayProgress(task, receipt, postings)[0].remainingQtyBase, '8');
});

test('purchase putaway still uses all posted purchase lines', () => {
  const rows = [{ _id: 'line' }];
  assert.deepEqual(putawayRows({ documentKind: 'PURCHASE', items: rows }), rows);
});
