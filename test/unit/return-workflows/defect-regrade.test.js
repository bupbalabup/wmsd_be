import assert from 'node:assert/strict';
import test from 'node:test';
import { splitPortions } from '../../../src/shared/utils/stock.js';

const sealed = { packagingState: 'SEALED', quantityBase: '8', sealedPackCount: 2, packagingSnapshot: { baseUnitsPerPackage: '4' } };
const open = { packagingState: 'OPEN', quantityBase: '2' };

test('regrade consumes two existing portions without opening sealed cartons', () => {
  const stock = [sealed, open, open];
  const first = splitPortions(stock, '2', null, { preferExactPortion: true });
  assert.deepEqual(first.taken, [open]);
  const second = splitPortions(first.kept, '2', null, { preferExactPortion: true });
  assert.deepEqual(second.taken, [open]);
  assert.deepEqual(second.kept, [sealed]);
  assert.deepEqual(stock, [sealed, open, open]);
});

test('regrade never opens a sealed carton for a partial quantity', () => {
  assert.throws(() => splitPortions([sealed], '2', null, { preferExactPortion: true }), /Không tự mở hộp/);
});
