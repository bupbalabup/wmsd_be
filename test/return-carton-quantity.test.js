import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { validateCartonQuantity } from '../src/modules/return-workflows/native.shared.js';
import { combineAcceptedCartonsAndPieces } from '../src/modules/return-workflows/customer-arrivals.js';

test('return accepts a carton subtotal using the saved Decimal128 packaging size', () => {
  const cartonSize = mongoose.Types.Decimal128.fromString('4');
  assert.doesNotThrow(() => validateCartonQuantity('4', '8', cartonSize));
  assert.throws(() => validateCartonQuantity('3', '8', cartonSize), { statusCode: 400 });
});

test('a single accepted return line keeps sealed and loose quantities together', () => {
  const sealed = { returnLineId: 'line', qualityCode: 'GOOD', qtyReceived: '4', packagingCondition: 'SEALED' };
  const loose = { ...sealed, packagingCondition: 'LOOSE', portions: [{ packagingState: 'LOOSE', quantityBase: '4', measuredVolumeMm3: '120' }] };
  const other = { ...loose, assessmentReason: 'Bao bì bị dơ' };
  assert.deepEqual(combineAcceptedCartonsAndPieces([sealed, loose, other]), [
    { ...sealed, qtyReceived: '8', packagingCondition: 'UNKNOWN', portions: [
      { packagingState: 'SEALED', quantityBase: '4' }, ...loose.portions,
    ] },
    other,
  ]);
  assert.deepEqual(combineAcceptedCartonsAndPieces([sealed, { ...loose, returnLineId: 'other' }]), [sealed, { ...loose, returnLineId: 'other' }]);
});
