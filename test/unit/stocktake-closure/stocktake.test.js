import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { createStocktake, handOverDefects, scoped } from '../../../src/modules/stocktake-closure/stocktake-commands.service.js';
import { getStocktake, listStocktakes } from '../../../src/modules/stocktake-closure/stocktake-closure.service.js';
import { stocktakeListQuery } from '../../../src/modules/stocktake-closure/stocktake-list.query.js';
import { captureSaves, mockCommand, mockDocumentNumbers, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, warehouse } from '../../helpers/unit-purchasing.js';

const owner = actor('OWNER');
const counter = actor('WAREHOUSE');
const location = { _id: id(), warehouseId: warehouse._id, code: 'A-01', isActive: true };
const slip = {
  _id: 'KK-KTEST-261201-000001', documentNo: 'KK-KTEST-261201-000001', workflowStatus: 'RECONCILING', version: 1,
  header: { warehouseId: warehouse._id, scopeVersion: 1, scopeLocationIds: [location._id] },
};
const batch = { _id: id(), productId: product._id, manufacturerLot: 'L-TEST' };
const snapshot = { _id: id(), locationId: location._id, batchId: batch._id, bookQtyBase: '10', baseUnitSnapshot: 'Viên' };

test('closing a count keeps the defect quantity blocked and preserves its source', async (t) => {
  const hold = { stocktakeId: slip._id, status: 'ACTIVE', version: 1, allocations: [{ balanceId: id(), quantityBase: '4' }] };
  const other = { ...hold, stocktakeId: 'KK-KTEST-261201-000002' };
  const report = {
    _id: id(), version: 1, header: {}, holds: [hold, other],
    constructor: models.DefectReport, validate: async () => {},
    toObject() { return { header: this.header, holds: this.holds, version: this.version }; },
  };
  read(t, models.DefectReport, 'find', [report]);
  const write = read(t, models.DefectReport, 'findOneAndUpdate', report);
  await handOverDefects(slip, null);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(report.header.sourceRef.documentId, slip._id);
  assert.equal(hold.stocktakeId, undefined);
  assert.equal(hold.status, 'ACTIVE');
  assert.equal(hold.allocations[0].quantityBase, '4');
  assert.equal(hold.version, 2);
  assert.equal(other.stocktakeId, 'KK-KTEST-261201-000002');
});

function mockDetail(t, countedQty) {
  mockTransaction(t);
  read(t, models.Stocktake, 'findById', slip);
  read(t, models.StocktakeSnapshot, 'find', [snapshot]);
  read(t, models.StocktakeCount, 'find', countedQty == null ? [] : [{
    _id: id(), snapshotId: snapshot._id, countedQtyBase: countedQty, attemptNo: 1,
    countedBy: counter._id, countedAt: new Date('2026-12-01T02:00:00Z'), quantityEntries: [],
  }]);
  read(t, models.StocktakeLocationLock, 'find', []);
  read(t, models.Warehouse, 'find', [warehouse]);
  read(t, models.WarehouseLocation, 'find', [location]);
  read(t, models.ProductBatch, 'find', [batch]);
  read(t, models.Product, 'find', [product]);
  read(t, models.Conversion, 'find', []);
}

const createInput = (locationIds = [String(location._id)]) => ({
  idempotencyKey: 'stocktake-test', warehouseId: String(warehouse._id), reason: 'Kiểm theo lịch',
  assignedCounterIds: [String(counter._id)], scope: { locationIds },
});

function mockCreate(t, locations = [location]) {
  mockCommand(t, owner);
  t.mock.method(models.User, 'findById', (id) => query(String(id) === String(counter._id) ? counter : owner));
  read(t, models.Warehouse, 'findOne', warehouse);
  read(t, models.WarehouseLocation, 'find', locations);
  mockDocumentNumbers(t, warehouse, [models.Stocktake]);
  return captureSaves(t, models.Stocktake);
}

test('UTC-BH-001 danh sách kiểm kê giới hạn ở kho được gán', async (t) => {
  mockTransaction(t);
  const find = read(t, models.Stocktake, 'find', [slip]);
  read(t, models.Stocktake, 'countDocuments', 1);
  const result = await listStocktakes(counter, stocktakeListQuery.parse({}));
  assert.deepEqual(find.mock.calls[0].arguments[0], { 'header.warehouseId': { $in: counter.warehouseIds } });
  assert.deepEqual(result.items.map(({ id }) => id), [slip._id]);
});

test('UTC-BH-002 tài khoản thiếu quyền không được liệt kê kiểm kê', async (t) => {
  mockTransaction(t);
  const find = read(t, models.Stocktake, 'find', []);
  await assert.rejects(listStocktakes(actor('SALES'), stocktakeListQuery.parse({})), { statusCode: 403 });
  assert.equal(find.mock.callCount(), 0);
});

test('UTC-BH-003 biên trang và số phiếu trên một trang', () => {
  assert.deepEqual(stocktakeListQuery.parse({ limit: 100, page: 1 }), { limit: 100, page: 1 });
  assert.equal(stocktakeListQuery.safeParse({ limit: 101 }).success, false);
  assert.equal(stocktakeListQuery.safeParse({ page: 0 }).success, false);
});

test('UTC-BH-004 hiển thị chênh lệch 8 so với 10 theo đơn vị gốc', async (t) => {
  mockDetail(t, '8');
  const { lines: [line] } = await getStocktake(counter, slip._id);
  assert.deepEqual([line.status, line.differenceBase, line.uomCode, line.sku], ['DIFFERENCE', '-2', 'Viên', product.sku]);
});

test('UTC-BH-005 chi tiết phiếu không tồn tại trả 404', async (t) => {
  mockTransaction(t);
  read(t, models.Stocktake, 'findById', null);
  await assert.rejects(getStocktake(counter, slip._id), { statusCode: 404 });
});

test('UTC-BH-006 thủ kho chưa được gán kho hiện hành không đọc được phiếu', async (t) => {
  mockTransaction(t);
  read(t, models.Stocktake, 'findById', slip);
  await assert.rejects(getStocktake(actor('WAREHOUSE', []), slip._id), { statusCode: 403 });
});

test('UTC-BH-007 phân biệt khớp số lượng với chưa đếm', async (t) => {
  mockDetail(t, '10');
  let detail = await getStocktake(counter, slip._id);
  assert.deepEqual([detail.lines[0].status, detail.lines[0].differenceBase], ['MATCHED', '0']);
  read(t, models.StocktakeCount, 'find', []);
  detail = await getStocktake(counter, slip._id);
  assert.deepEqual([detail.lines[0].status, detail.lines[0].differenceBase], ['NOT_COUNTED', null]);
});

test('UTC-BH-008 tạo phiếu kiểm kê PLANNED theo phạm vi cố định', async (t) => {
  const saves = mockCreate(t);
  const result = await createStocktake(owner, createInput());
  assert.deepEqual([result.workflowStatus, result.version], ['PLANNED', 1]);
  assert.match(result.id, /^KK-KTEST-\d{6}-\d{6}$/u);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].header.mode, 'FROZEN');
  assert.equal(saves[0].header.assignedCounterIds?.length ?? 0, 0);
});

test('UTC-BH-009 thiếu khóa thao tác bị từ chối trước khi mở giao dịch', async (t) => {
  mockTransaction(t);
  const lookup = read(t, models.User, 'findById', owner);
  const { idempotencyKey, ...input } = createInput();
  await assert.rejects(createStocktake(owner, input), { statusCode: 409 });
  assert.equal(lookup.mock.callCount(), 0);
});

test('UTC-BH-010 từ chối người đếm chưa được gán kho hiện hành', async (t) => {
  read(t, models.Stocktake, 'findById', slip);
  await assert.rejects(scoped(actor('WAREHOUSE', []), slip._id, null), { statusCode: 403 });
  assert.equal(await scoped(counter, slip._id, null), slip);
});

test('UTC-BH-011 gộp vị trí trùng và từ chối phạm vi trống', async (t) => {
  const saves = mockCreate(t);
  const bin = String(location._id);
  await createStocktake(owner, createInput([bin, bin]));
  assert.deepEqual(saves[0].header.scopeLocationIds.map(String), [bin]);
  read(t, models.WarehouseLocation, 'find', []);
  await assert.rejects(createStocktake(owner, { ...createInput([]), idempotencyKey: 'stocktake-empty' }), {
    statusCode: 400, message: 'Phạm vi phải có ít nhất một vị trí',
  });
  assert.equal(saves.length, 1);
});
