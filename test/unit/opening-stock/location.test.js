import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Conversion, InventoryBalance, OpeningStock, Product, ProductBatch, StockHoldingPoint,
  StocktakeLocationLock, TransferOrder, Warehouse, WarehouseLocation,
} from '../../../src/models/runtime.js';
import { locationSuggestions, preview } from '../../../src/modules/opening-stock/service.js';
import { locationSuggestionsBody } from '../../../src/modules/opening-stock/validation.js';
import { read } from '../../helpers/unit-persistence.js';
import { actor, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot } from '../../helpers/unit-stock.js';

const openingAt = '2026-01-01T00:00:00.000Z';
const owner = actor('OWNER');
const bin = {
  _id: id(), warehouseId: warehouse._id, code: 'A01', locationType: 'STORAGE',
  isActive: true, usableLengthMm: 600, usableWidthMm: 600, rack: { heightMm: 1000 }, maxLoadKg: '1000',
};
const other = { ...bin, _id: id(), code: 'B02' };
const point = { _id: id(), type: 'LOCATION', locationId: bin._id };

function row(rowNo, qty, locationCode = 'A01', enteredUnit = 'Viên') {
  return { rowNo, sku: product.sku, manufacturerLot: lot.manufacturerLot,
    enteredQty: String(qty), enteredUnit, locationCode };
}

// A01 holds 100 pieces of 600 × 600 × 10 mm. Keep the real conversion,
// reservation, capacity and row validation code, replacing only data access.
function fixture(t, { slot = {}, locked = false, closed = false, mode = 'MONITOR', stock = [], holds = [], products = [{ ...product, unitWeightKg: '2' }], lots = [lot] } = {}) {
  read(t, Warehouse, 'findOne', { ...warehouse, openingClosedAt: closed ? new Date() : null, openingCutoffAt: new Date(openingAt), weightEnforcement: mode });
  read(t, OpeningStock, 'exists', { _id: 'existing' });
  read(t, OpeningStock, 'find', []);
  read(t, WarehouseLocation, 'find', [{ ...bin, ...slot }, other]);
  read(t, StocktakeLocationLock, 'find', locked ? [{ locationId: bin._id }] : []);
  read(t, Product, 'find', products);
  read(t, ProductBatch, 'find', lots);
  read(t, Conversion, 'find', [{ productId: product._id, productBatchId: lot._id, uomId: 'Hộp', basePerUnit: '6' }]);
  read(t, StockHoldingPoint, 'find', [point]);
  read(t, InventoryBalance, 'find', stock);
  read(t, TransferOrder, 'find', [{ destinationReservations: holds }]);
  const check = rows => preview(owner, { warehouseId: String(warehouse._id), openingAt, rows });
  check.suggest = (rows, targetIndex, user = owner) => locationSuggestions(user, { warehouseId: String(warehouse._id), rows, targetIndex });
  return check;
}

test('UC-77 | 10 cartons plus 40 pieces fill A01, duplicate lot and bin only warn', async t => {
  const check = fixture(t);
  const result = await check([row(2, 10, 'A01', 'Hộp'), row(3, 40)]);
  assert.equal(result.valid, true, JSON.stringify(result.rows));
  assert.deepEqual(result.rows.map(r => [r.quantityBase, r.status]), [['60', 'OK'], ['40', 'WARNING']]);
  assert.match(result.rows[1].warnings[0].message, /dòng 2/);
});

test('UC-77 | one extra piece flags both A01 rows only, moving the second row clears the error', async t => {
  const check = fixture(t);
  const rows = [row(2, 60), row(3, 41), row(4, 1, 'B02')];
  const result = await check(rows);
  assert.equal(result.valid, false);
  assert.deepEqual(result.rows.map(r => r.status), ['ERROR', 'ERROR', 'OK']);
  for (const r of result.rows.slice(0, 2)) {
    assert.equal(r.errors[0].field, 'locationCode');
    assert.match(r.errors[0].message, /A01.*vượt/i);
  }
  rows[1].locationCode = 'B02';
  assert.equal((await check(rows)).valid, true);
});

test('UC-77 | 10 on hand and 8 of 12 still reserved leave exactly 82 pieces', async t => {
  const hold = { locationId: bin._id, productId: product._id, reservedQty: '12',
    consumedQty: '4', status: 'ACTIVE', expiresAt: new Date(Date.now() + 60_000) };
  const check = fixture(t, {
    stock: [{ holdingPointId: point._id, batchId: lot._id, quantityBase: '10',
      packagingPortions: [{ packagingState: 'LOOSE', quantityBase: '10' }] }],
    holds: [hold, { ...hold, expiresAt: new Date(0) }, { ...hold, status: 'RELEASED' }],
  });
  assert.equal((await check([row(2, 82)])).valid, true);
  const overflow = await check([row(2, 83)]);
  assert.equal(overflow.valid, false);
  assert.match(overflow.rows[0].errors[0].message, /A01.*vượt/i);
});

test('UC-77 | missing or unknown Excel cells keep their row numbers and can be corrected', async t => {
  const check = fixture(t);
  const blank = row(3, 1);
  delete blank.locationCode;
  const result = await check([row(2, 10), blank, row(4, 1, 'UNKNOWN')]);
  assert.equal(result.valid, false);
  assert.deepEqual(result.rows.filter(r => r.status === 'ERROR').map(r => [r.rowNo, r.errors[0].field]),
    [[3, 'locationCode'], [4, 'locationCode']]);
  assert.equal((await check([row(2, 10), row(3, 1, 'B02'), row(4, 1)])).valid, true);
});

for (const [name, options, message] of [
  ['inactive', { slot: { isActive: false } }, /ngừng hoạt động/],
  ['unfinished rack', { slot: { rackSetupPending: true } }, /cấu hình kệ/],
  ['staging', { slot: { locationType: 'STAGING' } }, /không phải khu lưu trữ/],
  ['stocktake lock', { locked: true }, /khóa kiểm kê/],
  ['missing load limit', { mode: 'ENFORCED', slot: { maxLoadKg: null } }, /chưa khai báo tải trọng/],
]) {
  test('UC-77 | reject ' + name, async t => {
    const check = fixture(t, options);
    const result = await check([row(2, 1)]);
    assert.equal(result.valid, false);
    assert.equal(result.rows[0].errors[0].field, 'locationCode');
    assert.match(result.rows[0].errors[0].message, message);
  });
}

test('UC-77 | reject a 600 × 600 tile in a 500 × 500 × 1000 bin despite spare volume', async t => {
    const check = fixture(t, { slot: { usableLengthMm: 500, usableWidthMm: 500 } });
    const result = await check([row(2, 1), row(3, 1, 'B02')]);
    assert.deepEqual(result.rows.map(r => r.status), ['ERROR', 'OK']);
    assert.equal(result.rows[0].errors[0].field, 'locationCode');
    assert.match(result.rows[0].errors[0].message, /kích thước|không vừa/i);
    const a01 = (await check.suggest([row(2, 1, '')], 0)).bins.find(bin => bin.code === 'A01');
    assert.match(a01.reason, /không vừa/i);
  });

test('UC-77 | rotated tile fits at exact dimension equality', async t => {
  const check = fixture(t, { slot: { usableLengthMm: 10, usableWidthMm: 600, rack: { heightMm: 600 } } });
  assert.equal((await check([row(2, 1)])).valid, true);
  assert.equal((await check.suggest([row(2, 1, '')], 0)).bins.find(bin => bin.code === 'A01').remainingQuantityBase, '1');
});

test('UC-77 | suggestions exclude the current row, keep loose pieces, and isolate an incomplete other row', async t => {
  const check = fixture(t);
  const source = [row(2, 10, 'A01', 'Hộp'), row(1001, 40, 'A01')];
  const a01 = async () => (await check.suggest(source, 1)).bins.find(bin => bin.code === 'A01');
  let result = await a01();
  assert.deepEqual([result.group, result.remainingQuantityBase, result.fitsWholeRemaining], ['SAME_PRODUCT_SAME_LOT', '40', true]);
  source[1].enteredQty = '41';
  assert.equal((await a01()).excessQuantityBase, '1');
  source[0].locationCode = 'B02';
  assert.equal((await a01()).remainingQuantityBase, '100');
  source[0] = { ...row(2, 10), enteredUnit: 'SAI' };
  const { bins } = await check.suggest(source, 1);
  assert.equal(bins.find(bin => bin.code === 'A01').remainingQuantityBase, null);
  assert.match(bins.find(bin => bin.code === 'A01').reason, /dòng 2/);
  assert.equal(bins.find(bin => bin.code === 'B02').remainingQuantityBase, '100');
  source[1].manufacturerLot = '';
  const incomplete = await check.suggest(source, 1);
  assert.equal(incomplete.target.errors[0].field, 'manufacturerLot');
  assert.equal(incomplete.bins[0].group, 'UNCHECKED');
  assert.equal(incomplete.bins[0].remainingQuantityBase, null);
});

test('UC-77 | mixed stock and partially consumed reservations reduce room by their own volume', async t => {
  const small = { ...product, _id: id(), sku: 'G30', lengthMm: 300, widthMm: 300, unitWeightKg: '1' };
  const smallLot = { ...lot, _id: id(), productId: small._id };
  const check = fixture(t, {
    products: [{ ...product, unitWeightKg: '2' }, small], lots: [lot, smallLot],
    stock: [{ holdingPointId: point._id, batchId: smallLot._id, quantityBase: '40' }],
    holds: [{ locationId: bin._id, productId: product._id, reservedQty: '12', consumedQty: '4',
      status: 'ACTIVE', expiresAt: new Date(Date.now() + 60_000) }],
  });
  const a01 = (await check.suggest([row(2, 82, '')], 0)).bins.find(bin => bin.code === 'A01');
  assert.deepEqual([a01.group, a01.remainingQuantityBase, a01.load.projectedKg], ['OTHER_PRODUCTS', '82', '220']);
});

for (const mode of ['MONITOR', 'ENFORCED']) {
  test('UC-77 | combined load of two rows at and above the limit in ' + mode, async t => {
    const check = fixture(t, { slot: { maxLoadKg: '20' }, mode });
    assert.equal((await check([row(2, 6), row(3, 4)])).valid, true);
    const over = await check([row(2, 6), row(3, 5)]);
    assert.equal(over.valid, mode === 'MONITOR');
    if (mode === 'ENFORCED') assert.match(over.rows[1].errors[0].message, /vượt tải trọng/);
    const slot = (await check.suggest([row(2, 6), row(3, 5)], 1)).bins.find(bin => bin.code === 'A01');
    assert.equal(slot.load.projectedKg, '22');
    assert.equal(slot.remainingQuantityBase, mode === 'ENFORCED' ? '4' : '94');
    assert.equal(slot.reason, null);
    assert.match(slot.note, /22\/20 kg/);
  });
}

test('UC-77 | warehouse staff cannot preview opening stock', async () => {
  await assert.rejects(preview(actor('WAREHOUSE'), {
    warehouseId: String(warehouse._id), openingAt, rows: [row(2, 1)],
  }), { statusCode: 403 });
});

test('UC-77 | suggestions reject closed periods, unauthorized roles, and an out-of-range index', async t => {
  const check = fixture(t, { closed: true });
  await assert.rejects(check.suggest([row(2, 1)], 0), /đã chốt tồn đầu/);
  await assert.rejects(check.suggest([row(2, 1)], 0, actor('WAREHOUSE')), { statusCode: 403 });
  assert.equal(locationSuggestionsBody.safeParse({
    warehouseId: String(warehouse._id), rows: [row(2, 1)], targetIndex: 1,
  }).success, false);
});
