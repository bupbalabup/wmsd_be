import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { createStocktake, recordCount, reconcileStocktake, scoped, stocktakeOptions } from '../../../src/modules/stocktake-closure/stocktake-commands.service.js';
import { approveStocktakeDifferences, recountStocktake } from '../../../src/modules/stocktake-closure/stocktake-reconciliation.service.js';
import { approveBody, recountBody } from '../../../src/modules/stocktake-closure/stocktake-closure.routes.js';
import { rules } from '../../../src/modules/notifications/rules.js';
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

test('Kích hoạt phiếu báo cho chủ cửa hàng và nhân viên cùng kho', () => {
  const doc = { ...slip, header: { ...slip.header, activatedByName: 'Thủ kho A' } };
  const [notice, staff] = rules.ACTIVATE_STOCKTAKE({ doc });
  assert.equal(notice.permission, 'stock_adjustment:post');
  assert.ok(notice.message.includes(slip.documentNo));
  assert.match(notice.message, /Thủ kho A/);
  assert.equal(staff.roleCode, 'WAREHOUSE');
});

function mockNotificationCommand(t, user, workflowStatus, recountLines = []) {
  mockCommand(t, user);
  const doc = {
    ...slip, workflowStatus, header: { ...slip.header, settledLines: [], recountLines },
    constructor: models.Stocktake, validate: async () => {}, toObject: () => ({}),
  };
  read(t, models.Stocktake, 'findById', doc);
  read(t, models.Stocktake, 'findOneAndUpdate', doc);
  read(t, models.StocktakeSnapshot, 'find', [snapshot]);
  read(t, models.StocktakeCount, 'find', [{ _id: id(), snapshotId: snapshot._id, attemptNo: 2 }]);
  return doc;
}

for (const retry of [false, true]) {
  test(retry ? 'Gửi lại báo đúng số dòng đã đếm lại' : 'Gửi lần đầu báo chủ cửa hàng dù đã sửa số đếm', async (t) => {
    const doc = mockNotificationCommand(t, counter, 'COUNTING', retry ? [{ snapshotId: snapshot._id, afterAttemptNo: 1 }] : []);
    await reconcileStocktake(counter, slip._id, { expectedVersion: 1, idempotencyKey: 'submit-count' });
    assert.deepEqual(doc.header.recountLines, []);
    const event = models.SystemEvent.prototype.save.mock.calls[0].this;
    const [notice] = rules[event.eventType]({ doc, ...event.payload });
    assert.equal(notice.permission, 'stock_adjustment:post');
    assert.equal(notice.title.includes('gửi lại'), retry);
    assert.ok(notice.message.includes(counter.username));
    assert.equal(notice.message.includes('đếm lại 1 dòng'), retry);
  });
}

test('Yêu cầu đếm lại giữ số dòng và lý do cho thủ kho dù phiếu đã được gửi lại', async (t) => {
  mockNotificationCommand(t, owner, 'RECONCILING');
  await recountStocktake(owner, slip._id, {
    expectedVersion: 1, idempotencyKey: 'recount-test', snapshotIds: [String(snapshot._id)], note: 'Kiểm tra hộp lẻ',
  });
  const event = models.SystemEvent.prototype.save.mock.calls[0].this;
  const [notice] = rules[event.eventType]({ doc: slip, ...event.payload });
  assert.equal(notice.roleCode, 'WAREHOUSE');
  assert.equal(notice.warehouseId, warehouse._id);
  assert.match(notice.message, /đếm lại 1 dòng.*Kiểm tra hộp lẻ/);
});

const closeInput = { expectedVersion: 1, idempotencyKey: 'close-whole-slip', all: true };

test('Chỉ yêu cầu đếm lại được chọn từng dòng', async (t) => {
  const snapshotId = String(snapshot._id);
  const operation = { expectedVersion: 1, idempotencyKey: 'partial' };
  assert.ok(approveBody.safeParse(closeInput).success);
  assert.ok(recountBody.safeParse({ ...operation, snapshotIds: [snapshotId] }).success);
  for (const input of [{}, { all: false }, { lines: [{ snapshotId }] }, { all: true, lines: [{ snapshotId }] }, { all: true, snapshotIds: [snapshotId] }])
    assert.equal(approveBody.safeParse({ ...operation, ...input }).success, false);
  const doc = mockNotificationCommand(t, owner, 'RECONCILING');
  await assert.rejects(approveStocktakeDifferences(owner, slip._id, { ...operation, lines: [{ snapshotId }] }), /toàn bộ phiếu/);
  assert.equal(doc.workflowStatus, 'RECONCILING');
  assert.equal(models.Stocktake.findOneAndUpdate.mock.callCount(), 0);
});

for (const legacy of [false, true]) {
  test(legacy ? 'Chốt phiếu cũ không ghi lại dòng đã xử lý' : 'Ghi nhận toàn bộ phiếu và mở khóa cùng lúc', async (t) => {
    const doc = mockNotificationCommand(t, owner, 'RECONCILING');
    const rows = [snapshot, { ...snapshot, _id: id() }].map(row => ({ ...row, sourceBalanceId: id() }));
    const counts = rows.map(row => ({ _id: id(), snapshotId: row._id, countedQtyBase: '10', countedBy: counter._id, attemptNo: 1 }));
    doc.header.lastReconciledAt = new Date();
    doc.header.selectedCounts = counts.map(row => ({ snapshotId: row.snapshotId, countId: row._id }));
    if (legacy) doc.header.settledLines.push({ ...doc.header.selectedCounts[0], outcome: 'POSTED' });
    models.StocktakeSnapshot.find.mock.mockImplementation(() => query(rows));
    models.StocktakeCount.find.mock.mockImplementation(() => query(counts));
    const lock = { _id: id(), locationId: location._id, status: 'LOCKED', version: 1,
      constructor: models.StocktakeLocationLock, validate: async () => {}, toObject: () => ({}) };
    read(t, models.StocktakeLocationLock, 'find', [lock]);
    read(t, models.StocktakeLocationLock, 'findOneAndUpdate', lock);
    read(t, models.WarehouseLocation, 'findOneAndUpdate', location);
    read(t, models.WarehouseLocation, 'findById', location);
    read(t, models.StockHoldingPoint, 'findById', { locationId: location._id });
    read(t, models.ProductBatch, 'findById', batch);
    read(t, models.Product, 'findById', product);
    read(t, models.StockReservation, 'find', []);
    const balances = read(t, models.InventoryBalance, 'findById', { quantityBase: '10', batchId: batch._id });
    await approveStocktakeDifferences(owner, slip._id, closeInput);
    assert.equal(doc.workflowStatus, 'COMPLETED');
    assert.equal(lock.status, 'RELEASED');
    assert.deepEqual(doc.header.settledLines.map(row => row.outcome), [legacy ? 'POSTED' : 'MATCHED', 'MATCHED']);
    if (legacy) assert.ok(balances.mock.calls.every(call => call.arguments[0] === rows[1].sourceBalanceId));
  });
}

const countInput = {
  expectedVersion: 1, idempotencyKey: 'count-line', targetType: 'STOCK',
  snapshotId: String(snapshot._id), countedQtyBase: '8',
};

function mockSharedCount(t, latest = null) {
  const doc = mockNotificationCommand(t, counter, 'COUNTING');
  doc.version = 2;
  read(t, models.StocktakeSnapshot, 'findOne', snapshot);
  read(t, models.StocktakeCount, 'findOne', latest);
  read(t, models.ProductBatch, 'findById', batch);
  read(t, models.Product, 'findById', product);
  return { doc, counts: captureSaves(t, models.StocktakeCount) };
}

test('Chấp nhận phiên bản cũ khi chỉ dòng khác thay đổi, ghi đúng người đếm', async t => {
  const { counts } = mockSharedCount(t);
  const result = await recordCount(counter, slip._id, countInput);
  assert.equal(result.version, 3);
  assert.equal(String(counts[0].countedBy), String(counter._id));
  assert.equal(counts[0].attemptNo, 1);
});

test('Hai người cùng đếm lần đầu trên một dòng, từ chối người lưu sau', async t => {
  const { counts } = mockSharedCount(t, { _id: id(), attemptNo: 1, countedBy: id() });
  await assert.rejects(recordCount(counter, slip._id, countInput), { statusCode: 409 });
  assert.equal(counts.length, 0);
});

test('Không ghi đè dòng đã sửa dù phiên bản phiếu mới nhất', async t => {
  const { counts } = mockSharedCount(t, { _id: id(), attemptNo: 2, countedBy: id() });
  await assert.rejects(recordCount(counter, slip._id, {
    ...countInput, expectedVersion: 2, previousCountId: String(id()), recountReason: 'Sửa số đếm',
  }), { statusCode: 409 });
  assert.equal(counts.length, 0);
});

test('Cho sửa dòng có đúng lần đếm trước khi dòng khác đã thay đổi', async t => {
  const previousCountId = String(id());
  const { counts } = mockSharedCount(t, { _id: previousCountId, attemptNo: 1, countedBy: id() });
  await recordCount(counter, slip._id, { ...countInput, previousCountId, recountReason: 'Sửa số đếm' });
  assert.equal(counts[0].attemptNo, 2);
  assert.equal(String(counts[0].previousCountId), previousCountId);
});

test('Không nhận bản nhập của vòng trước khi chủ cửa hàng vừa yêu cầu đếm lại', async t => {
  const previousCountId = String(id());
  const { doc, counts } = mockSharedCount(t, { _id: previousCountId, attemptNo: 1 });
  doc.header.recountLines = [{ snapshotId: snapshot._id, afterAttemptNo: 1 }];
  await assert.rejects(recordCount(counter, slip._id, {
    ...countInput, previousCountId, recountAfterAttemptNo: null, recountReason: 'Sửa số đếm',
  }), { statusCode: 409 });
  assert.equal(counts.length, 0);
});

test('Sau khi gửi kết quả, không nhận số đếm từ máy khác', async t => {
  const { doc, counts } = mockSharedCount(t);
  doc.workflowStatus = 'RECONCILING';
  await assert.rejects(recordCount(counter, slip._id, countInput), /không nhận thêm kết quả/);
  assert.equal(counts.length, 0);
});

function mockDetail(t, countedQty) {
  mockTransaction(t);
  read(t, models.User, 'find', [{ ...counter, fullName: 'Thủ kho A' }]);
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
  assert.equal(line.countedByName, 'Thủ kho A');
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

test('stocktakeOptions shows a relocation once, excludes completed lines and keeps unrelated reservations', async t => {
  const point = { _id: id(), locationId: location._id };
  const balance = { _id: id(), holdingPointId: point._id, batchId: batch._id, quantityBase: '12' };
  const destination = { _id: id(), code: 'B-02' };
  const emptyPoint = { _id: id(), locationId: destination._id };
  const task = { _id: 'LCV-TEST', workflowStatus: 'PARTIAL', header: { taskKind: 'RELOCATE' },
    items: ['10', '5'].map(qtyBase => ({ _id: id(), qtyBase, details: { sourceBalanceId: balance._id, toLocationId: destination._id } })) };
  const hold = (documentType, documentId) => ({ balanceId: balance._id, demandRef: { documentType, documentId },
    reservedQty: '7', consumedQty: '0', movedQty: '0', releasedQty: '0' });
  read(t, models.Warehouse, 'find', [warehouse]);
  read(t, models.WarehouseLocation, 'find', [location, destination]);
  read(t, models.StocktakeLocationLock, 'find', []);
  read(t, models.StockHoldingPoint, 'find', [point, emptyPoint]);
  read(t, models.InventoryBalance, 'find', [balance, { ...balance, _id: id(), holdingPointId: emptyPoint._id, quantityBase: '0.000' }]);
  read(t, models.ProductBatch, 'find', [batch]);
  read(t, models.Product, 'find', [product]);
  read(t, models.StockReservation, 'find', [hold('transfer_orders', task._id), hold('sales_goods_issues', 'PX-TEST')]);
  read(t, models.TransferOrder, 'find', [task]);
  read(t, models.StockTransaction, 'find', [{ sourceId: task._id, movements: task.items.map((item, index) => ({
    sourceLineId: item._id, fromBalanceId: balance._id, quantityBase: index ? '5' : '3',
  })) }]);
  const result = await stocktakeOptions(owner);
  assert.deepEqual(result.stockedProductIdsByLocation, { [String(location._id)]: [String(product._id)] });
  const rows = result.blockersByLocation[String(location._id)];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].moveId, task._id);
  assert.match(rows[0].reason, /LCV-TEST.*một phần.*7 Viên P-TEST.*B-02/);
  assert.match(rows[1].reason, /PX-TEST.*7 Viên P-TEST/);
});
