import assert from 'node:assert/strict';
import test from 'node:test';
import { hasPermission } from '../../../src/shared/utils/access.js';
import * as models from '../../../src/models/runtime.js';
import { commonLotPackaging, issueQuantities } from '../../../src/modules/return-workflows/native.shared.js';
import { cancelReturnPostingDraft, changeReturnDraft, createSupplierReturn } from '../../../src/modules/return-workflows/native.service.js';
import { lookupSchema, supplierCreateSchema, supplierDraftSchema, listSchema } from '../../../src/modules/return-workflows/native.validation.js';
import { executeStockOrder, listSupplierProducts, stockDraftReview } from '../../../src/modules/return-workflows/supplier-stock-return.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, query, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, supplier, warehouse } from '../../helpers/unit-purchasing.js';
import { lot } from '../../helpers/unit-stock.js';

const accountant = actor('ACCOUNTANT');
const input = {
  idempotencyKey: 'supplier-stock-order', stockOrder: true,
  warehouseId: String(warehouse._id), supplierId: String(supplier._id), note: 'Trả hàng tồn kho',
  lines: [{ productId: String(product._id), qtyBase: '3', unitReturnPrice: '1000' }],
};

test('Lịch trả hàng chấp nhận ngày biên, cho xóa hẹn và từ chối khoảng đảo', () => {
  const query = { plannedFrom: '2026-12-31', plannedTo: '2026-12-31' };
  assert.equal(listSchema.parse({ query }).query.plannedTo, query.plannedTo);
  assert.equal(listSchema.safeParse({ query: { ...query, plannedFrom: '2027-01-01' } }).success, false);
  assert.equal(supplierDraftSchema.parse({ params: { id: String(id()) },
    body: { ...input, expectedVersion: 1, plannedDate: null } }).body.plannedDate, null);
});

test('Bộ chọn phiếu xuất chỉ nhận bộ lọc đề nghị trả tồn kho đã duyệt', () => {
  const query = { status: 'READY', stockOrder: 'true', compact: 'true' };
  assert.deepEqual(listSchema.parse({ query }).query.status, ['READY']);
  assert.equal(listSchema.safeParse({ query: { ...query, stockOrder: 'all' } }).success, false);
});

test('Không cho hẹn bàn giao mới trong quá khứ', async t => {
  const { requests } = mockPurchaseHistory(t, '3');
  await assert.rejects(createSupplierReturn(accountant, { ...input, plannedDate: '2000-01-01' }), /Ngày hẹn/);
  assert.equal(requests.length, 0);
});

function mockPurchaseHistory(t, receivedQty, receivedLot = lot._id) {
  const receiptLine = id();
  const receipt = { _id: 'PNM-KTEST-261211-000001', workflowStatus: 'POSTED',
    header: { warehouseId: warehouse._id, receivedAt: new Date('2026-12-11'), purchaseOrderId: id() },
    items: [{ _id: receiptLine, productId: product._id, lotId: receivedLot, purchaseOrderItemId: id(),
      packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } }] };
  const receipts = [receipt];
  const balance = { _id: id(), batchId: lot._id, quantityBase: '3' };
  mockCommand(t, accountant);
  mockDocumentNumbers(t, warehouse, [models.SupplierReturn]);
  read(t, models.Supplier, 'exists', supplier);
  read(t, models.ReturnSourceLock, 'updateOne', { matchedCount: 1 });
  read(t, models.PurchaseReceipt, 'find', receipts);
  const posting = { _id: id(), sourceId: receipt._id, movements: [{ sourceLineId: receiptLine, toBalanceId: balance._id, quantityBase: receivedQty }] };
  t.mock.method(models.StockTransaction, 'find', filter => query(filter.sourceId?.$in?.includes(receipt._id) ? [posting] : []));
  read(t, models.Product, 'find', [product]);
  read(t, models.Product, 'findById', product);
  read(t, models.SupplierReturn, 'find', []);
  read(t, models.SupplierReturnIssue, 'find', []);
  read(t, models.WarehouseLocation, 'find', [{ _id: id() }]);
  read(t, models.StocktakeLocationLock, 'find', []);
  read(t, models.StockHoldingPoint, 'find', [{ _id: id() }]);
  read(t, models.ProductBatch, 'find', [lot]);
  t.mock.method(models.InventoryBalance, 'find', filter =>
    query(filter.batchId.$in.some(batch => batch.equals(balance.batchId)) ? [balance] : []));
  read(t, models.StockReservation, 'find', []);
  read(t, models.TransferOrder, 'find', []);
  return {
    receipts, requests: captureSaves(t, models.SupplierReturn),
    issues: captureSaves(t, models.SupplierReturnIssue), movements: captureSaves(t, models.StockTransaction),
  };
}

test('Chỉ quy đổi tổng nguồn khách trả khi các lô cùng quy cách', () => {
  const lot = { packageUnit: 'Hộp', baseUnitsPerPackage: '4' };
  assert.deepEqual(commonLotPackaging([lot, { ...lot, baseUnitsPerPackage: '4.0' }]), lot);
  assert.deepEqual(commonLotPackaging([lot, { ...lot, baseUnitsPerPackage: '6' }]), {});
  assert.deepEqual(commonLotPackaging([lot, {}]), {});
});

test('Giá theo đúng dòng mua của lần nhập hiệu lực gần nhất tại kho, quy về Viên', async t => {
  const { receipts } = mockPurchaseHistory(t, '8');
  const [receipt] = receipts;
  receipts.push({ ...receipt, header: { ...receipt.header, receivedAt: new Date('2026-12-10'), purchaseOrderId: id() } },
    { ...receipt, header: { ...receipt.header, receivedAt: new Date('2026-12-12'), warehouseId: id() } },
    { ...receipt, header: { ...receipt.header, receivedAt: new Date('2026-12-13') },
      items: [{ ...receipt.items[0], _id: id() }] });
  read(t, models.Product, 'countDocuments', 1);
  read(t, models.PurchaseOrder, 'find', [{ _id: receipt.header.purchaseOrderId, items: [
    { _id: id(), productId: product._id, unitPurchasePrice: '1' },
    { _id: receipt.items[0].purchaseOrderItemId, productId: product._id, unitPurchasePrice: '172000', priceUnitsPerBase: '0.25' },
  ] }]);
  const { items: [row] } = await listSupplierProducts(accountant, { ...input, page: 1, limit: 10 });
  assert.equal(row.baseUnitsPerPackage, '4');
  assert.deepEqual(row.purchaseReference, { documentNo: receipt._id, receivedAt: '2026-12-11T00:00:00.000Z', unitPrice: '43000' });
  delete receipt.items[0].purchaseOrderItemId;
  const [review] = await stockDraftReview({ header: input, items: receipt.items }, null);
  assert.equal(review.purchaseReference.unitPrice, undefined);
  assert.equal(review.baseUnitsPerPackage, '4');
});

test('Kho được xuất trả nhưng không được lập hoặc sửa đề nghị NCC', () => {
  const worker = actor('WAREHOUSE');
  assert.equal(hasPermission(worker, 'supplier_return:dispatch'), true);
  assert.equal(hasPermission(worker, 'supplier_return:create'), false);
  assert.equal(hasPermission(worker, 'supplier_return:update'), false);
});

test('Chỉ đúng vai trò được lập, duyệt và thao tác kho cho hai luồng trả hàng', () => {
  const grants = {
    SALES: ['customer_return:create'],
    ACCOUNTANT: ['supplier_return:create', 'supplier_return:update'],
    OWNER: ['customer_return:review', 'supplier_return:review'],
    WAREHOUSE: ['customer_return:inspect', 'customer_return:post', 'supplier_return:dispatch'],
  };
  for (const [role, allowed] of Object.entries(grants)) {
    const user = actor(role);
    for (const permission of Object.values(grants).flat()) {
      assert.equal(hasPermission(user, permission), allowed.includes(permission), role + ' ' + permission);
    }
  }
});

test('Chủ cửa hàng không được lập đề nghị trả tồn kho', async t => {
  const owner = actor('OWNER');
  mockCommand(t, owner);
  await assert.rejects(listSupplierProducts(owner, { ...input, page: 1, limit: 10 }), { statusCode: 403 });
  await assert.rejects(createSupplierReturn(owner, input), { statusCode: 403 });
});

for (const status of ['DRAFT', 'PENDING_APPROVAL', 'READY']) test(`accountant can resubmit ${status} after stock checks`, async t => {
  mockPurchaseHistory(t, '3');
  const doc = new models.SupplierReturn({ _id: 'DTNCC-KTEST-261217-000001', documentNo: 'DTNCC-KTEST-261217-000001',
    version: 2, workflowStatus: status, createdBy: accountant._id,
    header: { stockOrder: true, wasSubmitted: true, warehouseId: warehouse._id, supplierId: supplier._id } });
  read(t, models.SupplierReturn, 'findById', doc);
  captureVersionWrites(t, models.SupplierReturn);
  const result = await changeReturnDraft(models.SupplierReturn, accountant, doc._id,
    { ...input, expectedVersion: doc.version }, 'submit');
  assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
  assert.equal(result.version, 3);
});

test('UTC-SR-001 gửi yêu cầu trả NCC trong hạn mức và chờ duyệt', async (t) => {
  const { requests, issues, movements } = mockPurchaseHistory(t, '3');
  const { body } = supplierCreateSchema.parse({ body: { ...input, plannedDate: '2099-12-31' } });
  const result = await createSupplierReturn(accountant, body);
  assert.equal(requests[0].header.plannedDate, '2099-12-31');
  assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
  assert.equal(String(requests[0].items[0].qtyBase), '3');
  assert.equal(String(requests[0].items[0].packagingSnapshot.baseUnitsPerPackage), '4');
  assert.equal(String(requests[0].items[0].details.unitReturnPrice), '1000');
  assert.deepEqual([issues.length, movements.length], [0, 0]);
});

test('Không tính tồn cùng sản phẩm thuộc lô chưa nhập từ NCC', async t => {
  const { requests } = mockPurchaseHistory(t, '10', id());
  await assert.rejects(createSupplierReturn(accountant, input), /vượt hạn mức mua hoặc tồn khả dụng/);
  assert.equal(requests.length, 0);
});

test('Tra lô xuất trả yêu cầu đúng bộ lọc, tra tồn thông thường vẫn độc lập', () => {
  const filters = { kind: 'balances', stockOrderPick: 'true', warehouseId: input.warehouseId,
    supplierId: input.supplierId, productId: input.lines[0].productId };
  assert.ok(lookupSchema.safeParse({ query: filters }).success);
  assert.ok(lookupSchema.safeParse({ query: { ...filters, stockOrderPick: 'lots' } }).success);
  for (const key of ['warehouseId', 'productId', 'supplierId']) {
    assert.equal(lookupSchema.safeParse({ query: { ...filters, [key]: undefined } }).success, false);
  }
  assert.ok(lookupSchema.safeParse({ query: { kind: 'balances' } }).success);
});

test('executeStockOrder kiểm tra lại lô theo NCC trên đơn trước khi giữ hoặc xuất trực tiếp', async t => {
  mockPurchaseHistory(t, '10', id());
  const line = { _id: id(), productId: product._id, qtyBase: '4' };
  const doc = { _id: id(), workflowStatus: 'ISSUE_DRAFT', header: { stockOrder: true,
    warehouseId: warehouse._id, supplierId: supplier._id }, items: Object.assign([line], { id: () => line }) };
  const balance = { _id: id(), holdingPointId: id(), batchId: lot._id, ownerType: 'STORE', qualityStatus: 'GOOD' };
  read(t, models.SupplierReturnIssue, 'findOne', { items: [] });
  read(t, models.InventoryBalance, 'findById', balance);
  read(t, models.StockHoldingPoint, 'findById', { locationId: id() });
  read(t, models.ProductBatch, 'findById', lot);
  read(t, models.WarehouseLocation, 'findById', { warehouseId: warehouse._id, locationType: 'STORAGE', isPickable: true, isActive: true });
  const reservations = captureSaves(t, models.StockReservation);
  for (const step of ['pick', 'post']) await assert.rejects(executeStockOrder(step, doc, actor(), null, {
    lines: [{ lineId: String(line._id), balanceId: String(balance._id), qtyBase: '4' }],
  }), /Lô hàng không có phiếu nhập mua/);
  assert.equal(doc.workflowStatus, 'ISSUE_DRAFT');
  assert.equal(reservations.length, 0);
});

test('Hủy phiếu nháp giữ đơn đã duyệt và không cho hủy sau xuất', async t => {
  const doc = { _id: id(), workflowStatus: 'ISSUE_DRAFT', header: { stockOrder: true, warehouseId: warehouse._id } };
  const issue = new models.SupplierReturnIssue({ _id: 'PXNCC-KTEST-261217-000001', documentNo: 'PXNCC-KTEST-261217-000001',
    version: 1, workflowStatus: 'DRAFT', createdBy: actor()._id, occurredAt: new Date(),
    header: { warehouseId: warehouse._id, supplierReturnId: 'DTNCC-KTEST-261217-000001' }, items: [] });
  read(t, models.SupplierReturnIssue, 'findOne', issue);
  t.mock.method(models.SupplierReturnIssue, 'findOneAndUpdate', async () => issue);
  await executeStockOrder('cancel', doc, actor(), null, {});
  assert.equal(doc.workflowStatus, 'READY');
  assert.equal(issue.workflowStatus, 'CANCELLED');
  doc.workflowStatus = 'COMPLETED';
  await assert.rejects(executeStockOrder('cancel', doc, actor(), null, {}), /Trạng thái/);
});

test('Không cho hủy phiếu đã tập kết bằng đường hủy nháp thông thường', async t => {
  const worker = actor();
  mockCommand(t, worker);
  const doc = new models.SupplierReturn({ _id: 'DTNCC-KTEST-261217-000001', version: 2,
    workflowStatus: 'PACKED', header: { stockOrder: true, warehouseId: warehouse._id } });
  read(t, models.SupplierReturn, 'findById', doc);
  await assert.rejects(cancelReturnPostingDraft(worker, doc._id,
    { expectedVersion: 2, idempotencyKey: 'cancel-legacy-stock' }, true), /Hủy phiếu xuất tại/);
});

test('UTC-SR-003 lượng trả vượt hạn mức mua dù tồn khả dụng đủ', async (t) => {
  const { requests, issues, movements } = mockPurchaseHistory(t, '2');
  await assert.rejects(createSupplierReturn(accountant, input), {
    statusCode: 400, message: /Số lượng trả vượt hạn mức mua hoặc tồn khả dụng/,
  });
  assert.deepEqual([requests.length, issues.length, movements.length], [0, 0, 0]);
});

test('Chỉ tính lượng thực xuất trả NCC, không cộng lần chuyển ra tập kết', async (t) => {
  const line = id(), storage = id(), staging = id();
  const issue = { _id: 'PXNCC-KTEST-261217-000001', documentKind: 'GI_SUPPLIER_RETURN',
    workflowStatus: 'POSTED', items: { id: () => ({ _id: line, lotId: lot._id }) } };
  const movement = { sourceLineId: line, quantityBase: '2' };
  read(t, models.StockTransaction, 'find', [
    { _id: id(), operation: 'PACK_SR', movements: [{ ...movement, fromBalanceId: storage, toBalanceId: staging }] },
    { _id: id(), operation: 'GI_SR', movements: [{ ...movement, fromBalanceId: staging }] },
  ]);
  read(t, models.StockTransaction, 'findOne', null);
  read(t, models.InventoryBalance, 'find', [storage, staging].map(_id => ({ _id, batchId: lot._id })));
  read(t, models.ProductBatch, 'find', [{ _id: lot._id, productId: product._id }]);
  const result = await issueQuantities(issue, line);
  assert.equal(result.posted.toFixed(), '2');
  assert.deepEqual(result.lots.map(row => row.quantityBase), ['2']);
});
