// Plan "Đơn vị tính lấy từ danh mục", Phần 1 (06/12/2026): one unit lookup and one carton check for the purchasing flow.
// Written before the implementation: these cases fail until conversions.js exports findUom and isCartonLine.
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Uom } from '../src/models/runtime.js';
import * as conversions from '../src/shared/utils/conversions.js';

const { Decimal128 } = mongoose.Types;
const catalogue = [
  { code: 'Hộp', name: 'Hộp', isActive: true, isCarton: true },
  { code: 'Viên', name: 'Viên', isActive: true, isCarton: false },
  { code: 'CUỘN', name: 'Cuộn', isActive: false, isCarton: false },
];
const session = { id: 'session' };

function stubCatalogue() {
  const filters = [];
  mock.method(Uom, 'findOne', (filter) => {
    filters.push(filter);
    const row = catalogue.find((uom) => uom.code === filter.code && (filter.isActive === undefined || uom.isActive === filter.isActive));
    return { session: (value) => { assert.equal(value, session); return Promise.resolve(row ?? null); } };
  });
  return filters;
}

afterEach(() => mock.restoreAll());

test('findUom returns an active unit by code inside the session', async () => {
  const filters = stubCatalogue();
  const uom = await conversions.findUom('Hộp', session);
  assert.equal(uom.code, 'Hộp');
  assert.deepEqual(filters, [{ code: 'Hộp', isActive: true }]);
});

test('findUom refuses an inactive unit unless allowInactive is set', async () => {
  stubCatalogue();
  await assert.rejects(conversions.findUom('CUỘN', session), {
    statusCode: 400, message: 'Đơn vị CUỘN không tồn tại hoặc đã ngừng hoạt động',
  });
  assert.equal((await conversions.findUom('CUỘN', session, { allowInactive: true })).code, 'CUỘN');
});

test('findUom refuses a code missing from the catalogue (a renamed unit) with the same message', async () => {
  stubCatalogue();
  await assert.rejects(conversions.findUom('Thùng', session), {
    statusCode: 400, message: 'Đơn vị Thùng không tồn tại hoặc đã ngừng hoạt động',
  });
});

const cartonCodes = new Set(['Hộp']);
const line = (fields) => ({ enteredUnit: 'Thùng', baseUnitsPerUnit: '4', ...fields });

test('isCartonLine trusts the line snapshot even when the entered code left the catalogue', () => {
  assert.equal(conversions.isCartonLine(line({ packagingSnapshot: { packageUnit: 'Thùng', baseUnitsPerPackage: '4' } }), cartonCodes), true);
  assert.equal(conversions.isCartonLine(line({
    baseUnitsPerUnit: Decimal128.fromString('4'),
    packagingSnapshot: { packageUnit: 'Thùng', baseUnitsPerPackage: Decimal128.fromString('4.000') },
  }), cartonCodes), true);
});

test('isCartonLine reads a piece line that carries a carton snapshot as not a carton', () => {
  assert.equal(conversions.isCartonLine(line({
    enteredUnit: 'Viên', baseUnitsPerUnit: '1', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' },
  }), cartonCodes), false);
});

test('isCartonLine falls back to the catalogue only for a line without a snapshot', () => {
  assert.equal(conversions.isCartonLine(line({ enteredUnit: 'Hộp' }), cartonCodes), true);
  assert.equal(conversions.isCartonLine(line({ enteredUnit: 'Viên', baseUnitsPerUnit: '1' }), cartonCodes), false);
  assert.equal(conversions.isCartonLine(line({ packagingSnapshot: {} }), cartonCodes), false);
});
