import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CustodyReceipt, CustomerRequest, GoodsArrival, GoodsInspection, GoodsReceipt, InternalTransferRequirement,
  Product, ProductBatch, PurchaseOrder, PurchaseReceipt, StockReservation, StockReversal,
  StocktakeCount, StockTransaction, Supplier, TransferOrder, User, Warehouse, WarehouseLocation, models,
} from '../../../src/models/runtime.js';
import { createInspection, receiveInspection, updateInspection } from '../../../src/modules/goods-inspections/goods-inspection.service.js';
import { createInspectionSchema } from '../../../src/modules/goods-inspections/goods-inspection.validation.js';
import { getGoodsReceipt, listGoodsReceipts } from '../../../src/modules/goods-receipts/goods-receipt.service.js';
import { receivingTripsSchema } from '../../../src/modules/po-receiving/po-receiving.validation.js';
import { receivingSummary, receivingTrips } from '../../../src/modules/po-receiving/purchase-read.service.js';
import { purchaseOrderQuantities } from '../../../src/modules/purchase-orders/purchase-order.service.js';
import { eligible, reverseReceipt } from '../../../src/modules/stock-reversals/stock-reversal.service.js';
import { cancelDraft } from '../../../src/shared/utils/purchase-core.js';
import { purchaseReceiptAmount } from '../../../src/shared/utils/purchase-pricing.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, purchaseOrder, supplier, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, mockIntakeCatalogue, mockStockBalance, packagingSnapshot, staging } from '../../helpers/unit-stock.js';

test('UT-MTD-GR-15 purchaseReceiptAmount lấy thành tiền đã chốt khi nhập đủ', () => {
  const poItem = { qtyBase: '10', lineAmount: '9999', unitPurchasePrice: '1000', priceUnitsPerBase: '1' };
  assert.equal(purchaseReceiptAmount(poItem, '10').toFixed(), '9999');
});

test('UT-MTD-GR-16 purchaseReceiptAmount dùng hệ số tính giá khi nhập một phần', () => {
  const poItem = { qtyBase: '10', unitPurchasePrice: '100000', priceUnitsPerBase: '0.36', baseUnitsPerUnit: '4' };
  assert.equal(purchaseReceiptAmount(poItem, '6').toFixed(), '216000');
});

test('UT-MTD-GR-17 purchaseReceiptAmount dùng hệ số đặt hàng của dòng PO cũ', () => {
  const poItem = { qtyBase: '12', unitPurchasePrice: '80000', baseUnitsPerUnit: '4' };
  assert.equal(purchaseReceiptAmount(poItem, '6').toFixed(), '120000');
});

const arrivedAt = '2026-12-11T04:59:00.000Z';

function inspectionForm(po, line = {}, extra = {}) {
  return {
    expectedPoVersion: po.version, arrivedAt, creationKey: 'inspection-test',
    lines: [{ poLineId: String(po.items[0]._id), lotId: String(lot._id), enteredQty: '1', enteredUnit: 'Hộp', ...line }],
    ...extra,
  };
}

function receivingDocs(user, po, quantity = '6') {
  const arrive = new GoodsArrival({
    _id: 'HĐK-KTEST-261211-000001', documentNo: 'HĐK-KTEST-261211-000001',
    createdBy: user._id, workflowStatus: 'DRAFT', version: 1,
    header: { warehouseId: warehouse._id, purchaseOrderId: po._id, supplierId: supplier._id, arrivedAt },
    items: [baseLine(quantity, { lotId: lot._id, packagingSnapshot, packagingCondition: 'LOOSE', purchaseOrderItemId: po.items[0]._id })],
  });
  const inspection = new GoodsInspection({
    _id: 'PKN-KTEST-261211-000001', documentNo: 'PKN-KTEST-261211-000001',
    createdBy: user._id, workflowStatus: 'DRAFT', version: 1,
    header: { warehouseId: warehouse._id, arrivalId: arrive._id, participants: [user._id] },
    items: [baseLine(quantity, {
      lineKind: 'INSPECTION', lotId: lot._id, packagingSnapshot,
      details: { inspectedSourceLineId: arrive.items[0]._id, qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'LOOSE', inspectedBy: user._id, inspectedAt: arrivedAt },
    })],
  });
  return { arrive, inspection };
}

function postedReceipt(po, user, { quantity = '6', stockTransactionId } = {}) {
  return new PurchaseReceipt({
    _id: 'PNM-KTEST-261211-000001', documentNo: 'PNM-KTEST-261211-000001',
    createdBy: user._id, workflowStatus: 'POSTED', version: 2, stockTransactionId,
    header: { warehouseId: warehouse._id, purchaseOrderId: po._id, supplierId: supplier._id },
    items: [baseLine(quantity, { lotId: lot._id, packagingSnapshot, purchaseOrderItemId: po.items[0]._id, destinationLocationId: staging._id })],
  });
}

function mockOpenPo(t, po) {
  read(t, PurchaseOrder, 'findOne', po);
  t.mock.method(PurchaseOrder, 'updateOne', async () => ({ matchedCount: 1 }));
}

function mockCreateInspection(t, user, po) {
  mockCommand(t, user);
  mockOpenPo(t, po);
  mockIntakeCatalogue(t);
  mockDocumentNumbers(t, warehouse, [GoodsArrival, GoodsInspection]);
  return { arrivals: captureSaves(t, GoodsArrival), inspections: captureSaves(t, GoodsInspection) };
}

function mockInspectionDoc(t, { arrive, inspection }) {
  read(t, GoodsInspection, 'findOne', inspection);
  read(t, GoodsArrival, 'findById', arrive);
  return { arrivalWrites: captureVersionWrites(t, GoodsArrival), inspectionWrites: captureVersionWrites(t, GoodsInspection) };
}

test('UT-MTD-GR-01 danh sách nhập mua gộp phiếu kiểm nháp trong kho', async (t) => {
  const user = actor('WAREHOUSE');
  mockTransaction(t);
  const po = purchaseOrder();
  const { inspection } = receivingDocs(user, po);
  const receipt = postedReceipt(po, user);
  const rows = [receipt.toObject(), { ...inspection.toObject(), documentKind: 'PURCHASE', draftSource: 'INSPECTION' }];
  const pipeline = t.mock.method(GoodsReceipt, 'aggregate', () => ({ readConcern: async () => [{ rows, count: [{ total: 2 }] }] }));
  read(t, Warehouse, 'find', [warehouse]);
  read(t, Supplier, 'find', [supplier]);
  const result = await listGoodsReceipts(user, { page: 1, limit: 10, kind: 'PURCHASE', includePurchaseDrafts: true });
  const [stages] = pipeline.mock.calls[0].arguments;
  const inspectionUnion = stages.find((stage) => stage.$unionWith);
  assert.equal(inspectionUnion.$unionWith.coll, GoodsInspection.collection.name);
  assert.deepEqual(inspectionUnion.$unionWith.pipeline[0].$match['header.warehouseId'], { $in: [warehouse._id] });
  assert.deepEqual(result.items.map((row) => [row.id, row.workflowStatus, row.draftSource]), [
    [receipt._id, 'POSTED', undefined], [inspection._id, 'DRAFT', 'INSPECTION'],
  ]);
  assert.equal(result.total, 2);
});

test('UT-MTD-GR-02 chi tiết phiếu nhập đã ghi trả nguồn PO và lượng theo lô', async (t) => {
  const user = actor('WAREHOUSE');
  mockTransaction(t);
  const po = purchaseOrder();
  const receipt = postedReceipt(po, user);
  read(t, GoodsReceipt, 'findById', receipt.toObject());
  read(t, PurchaseReceipt, 'findOne', receipt);
  read(t, Supplier, 'findById', supplier);
  read(t, Warehouse, 'findById', warehouse);
  read(t, PurchaseOrder, 'findById', po);
  read(t, Product, 'find', [product]);
  read(t, ProductBatch, 'find', [lot]);
  read(t, WarehouseLocation, 'find', [staging]);
  read(t, GoodsInspection, 'find', []);
  read(t, InternalTransferRequirement, 'find', []);
  const result = await getGoodsReceipt(user, receipt._id);
  assert.equal(result.id, receipt._id);
  assert.equal(result.workflowStatus, 'POSTED');
  assert.equal(result.header.purchaseOrderNo, po.documentNo);
  assert.equal(result.items[0].lotId, String(lot._id));
  assert.equal(result.items[0].qtyBase, '6');
});

test('UT-MTD-GR-04 / UT-MTD-GR-06 một hộp L6 tạo nháp 6 viên, hộp lẻ bị chặn', async (t) => {
  const user = actor();
  const po = purchaseOrder();
  const { arrivals, inspections } = mockCreateInspection(t, user, po);
  await assert.rejects(createInspection(user, po._id, inspectionForm(po, { enteredQty: '1.5' })), { statusCode: 400, message: /phải là số nguyên/ });
  assert.equal(arrivals.length, 0);
  assert.equal(inspections.length, 0);
  const result = await createInspection(user, po._id, inspectionForm(po));
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(inspections.length, 1);
  assert.equal(String(inspections[0].items[0].qtyBase), '6');
  assert.equal(inspections[0].header.arrivalId, arrivals[0]._id);
});

test('UT-MTD-GR-05 chặn dòng kiểm thuộc PO khác', async (t) => {
  const user = actor();
  const po = purchaseOrder();
  const { arrivals, inspections } = mockCreateInspection(t, user, po);
  await assert.rejects(createInspection(user, po._id, inspectionForm(po, { poLineId: String(id()) })), { statusCode: 400, message: 'Dòng không thuộc PO' });
  assert.equal(arrivals.length, 0);
  assert.equal(inspections.length, 0);
});

test('UT-MTD-GR-07 thời điểm đến bằng hiện tại hợp lệ, sau 1 ms bị chặn', (t) => {
  const now = new Date(arrivedAt);
  t.mock.timers.enable({ apis: ['Date'], now });
  const po = purchaseOrder();
  const request = (time) => ({ body: inspectionForm(po, {}, { arrivedAt: time }), params: { id: po._id }, query: {} });
  assert.ok(createInspectionSchema.safeParse(request(arrivedAt)).success);
  const invalid = createInspectionSchema.safeParse(request(new Date(+now + 1).toISOString()));
  assert.equal(invalid.success, false);
  assert.deepEqual(invalid.error.issues[0].path, ['body', 'arrivedAt']);
});

for (const swapSource of [false, true]) {
  test(`UT-MTD-GR-${swapSource ? '09 chặn đổi nguồn dòng kiểm đã lưu' : '08 sửa lượng nháp giữ cùng hồ sơ và ID dòng'}`, async (t) => {
    const user = actor();
    const po = purchaseOrder();
    po.items.push(baseLine());
    const docs = receivingDocs(user, po, '2');
    const inspectionId = String(docs.inspection.items[0]._id);
    mockCommand(t, user);
    mockOpenPo(t, po);
    mockIntakeCatalogue(t);
    const { arrivalWrites, inspectionWrites } = mockInspectionDoc(t, docs);
    const input = inspectionForm(po, {
      id: inspectionId, enteredQty: '4', enteredUnit: 'Viên',
      poLineId: String(po.items[swapSource ? 1 : 0]._id),
    }, { expectedVersion: 1, operationKey: 'inspection-edit' });
    if (swapSource) {
      await assert.rejects(updateInspection(user, docs.inspection._id, input), { statusCode: 400, message: 'Không đổi nguồn của dòng đã lưu' });
      assert.equal(inspectionWrites.mock.callCount(), 0);
      assert.equal(arrivalWrites.mock.callCount(), 0);
      return;
    }
    const result = await updateInspection(user, docs.inspection._id, input);
    assert.equal(result.id, docs.inspection._id);
    assert.equal(result.version, 2);
    const { $set } = inspectionWrites.mock.calls[0].arguments[1];
    assert.equal(String($set.items[0]._id), inspectionId);
    assert.equal(String($set.items[0].qtyBase), '4');
    assert.equal(String($set.items[0].details.inspectedSourceLineId), String(docs.arrive.items[0]._id));
  });
}

for (const confirmed of [false, true]) {
  test(`UT-MTD-GR-${confirmed ? '11 chặn hủy kiểm nhận đã xác nhận' : '10 hủy nháp kiểm và hồ sơ hàng đến'}`, async (t) => {
    const user = actor();
    const docs = receivingDocs(user, purchaseOrder());
    if (confirmed) docs.inspection.workflowStatus = 'CONFIRMED';
    mockCommand(t, user);
    const { arrivalWrites, inspectionWrites } = mockInspectionDoc(t, docs);
    const input = { expectedVersion: 1, operationKey: 'inspection-cancel', reason: 'Chuyến giao hủy' };
    const result = cancelDraft(user, docs.inspection._id, 'INSPECTION', input);
    if (confirmed) {
      await assert.rejects(result, { statusCode: 400, message: 'Chỉ hủy phiếu nháp' });
      assert.equal(inspectionWrites.mock.callCount(), 0);
      assert.equal(arrivalWrites.mock.callCount(), 0);
      return;
    }
    assert.equal((await result).workflowStatus, 'CANCELLED');
    assert.equal(arrivalWrites.mock.calls[0].arguments[1].$set.workflowStatus, 'CANCELLED');
    assert.equal(inspectionWrites.mock.calls[0].arguments[1].$set.cancelReason, input.reason);
  });
}

function mockReceive(t, user, po, docs, postedBefore = []) {
  mockCommand(t, user);
  mockOpenPo(t, po);
  mockIntakeCatalogue(t);
  mockDocumentNumbers(t, warehouse, [PurchaseReceipt, TransferOrder, InternalTransferRequirement]);
  const versions = mockInspectionDoc(t, docs);
  const receiptSaves = captureSaves(t, PurchaseReceipt);
  const receiptWrites = captureVersionWrites(t, PurchaseReceipt);
  const poWrites = captureVersionWrites(t, PurchaseOrder);
  t.mock.method(PurchaseReceipt, 'find', () => query([
    ...postedBefore,
    ...receiptSaves.map((draft) => receiptWrites.mock.calls.find(({ arguments: [filter] }) => filter._id === draft._id)?.arguments[1].$set ?? draft),
  ]));
  read(t, InternalTransferRequirement, 'findOne', null);
  t.mock.method(User, 'updateMany', async () => ({ matchedCount: 1 }));
  captureSaves(t, InternalTransferRequirement);
  captureSaves(t, TransferOrder);
  return { ...mockStockBalance(t), ...versions, poWrites, receiptSaves, receiptWrites };
}

for (const [caseId, quantity, prior, status] of [['12', '6', false, 'PARTIAL'], ['14', '4', true, 'COMPLETED'], ['14', '5', true, null]]) {
  test(`UT-MTD-GR-${caseId} nhập ${quantity} viên ${status ? `và cập nhật PO ${status}` : 'vượt phần còn nhận bị từ chối'}`, async (t) => {
    const user = actor();
    const po = purchaseOrder();
    const docs = receivingDocs(user, po, quantity);
    const stock = mockReceive(t, user, po, docs, prior ? [postedReceipt(po, user)] : []);
    const result = receiveInspection(user, docs.inspection._id, { expectedVersion: 1, expectedPoVersion: 1, operationKey: 'inspect-receive' });
    if (!status) {
      await assert.rejects(result, { statusCode: 400, message: /vượt phần PO còn được nhận/ });
      assert.equal(stock.writes.mock.callCount(), 0);
      assert.equal(stock.receiptSaves.length, 0);
      return;
    }
    const receiptRef = (await result).resultRefs.find((ref) => ref.documentType === 'goods_receipts');
    const { $set: receipt } = stock.receiptWrites.mock.calls[0].arguments[1];
    assert.equal(receiptRef.documentId, stock.receiptSaves[0]._id);
    assert.equal(receipt.workflowStatus, 'POSTED');
    assert.equal(String(receipt.items[0].destinationLocationId), String(staging._id));
    assert.equal(String(receipt.items[0].lotId), String(lot._id));
    assert.equal(stock.inspectionWrites.mock.calls[0].arguments[1].$set.workflowStatus, 'CONFIRMED');
    assert.equal(stock.arrivalWrites.mock.calls[0].arguments[1].$set.workflowStatus, 'RECORDED');
    assert.equal(stock.poWrites.mock.calls.at(-1).arguments[1].$set.workflowStatus, status);
    const [quantities] = await purchaseOrderQuantities(po);
    assert.equal(quantities.outstandingQtyBase, prior ? '0' : '4');
    assert.equal(stock.postings.length, 1);
    assert.equal(String(stock.postings[0].movements[0].quantityBase), quantity);
  });
}

test('UT-MTD-GR-13 không ghi tồn khi kho thiếu ô tập kết', async (t) => {
  const user = actor();
  const po = purchaseOrder();
  const docs = receivingDocs(user, po);
  mockCommand(t, user);
  mockOpenPo(t, po);
  const { inspectionWrites } = mockInspectionDoc(t, docs);
  read(t, WarehouseLocation, 'findOne', null);
  const receipts = captureSaves(t, PurchaseReceipt);
  await assert.rejects(receiveInspection(user, docs.inspection._id, { expectedVersion: 1, expectedPoVersion: 1, operationKey: 'no-staging' }), {
    statusCode: 400, message: /chưa có khu tập kết/,
  });
  assert.equal(inspectionWrites.mock.callCount(), 0);
  assert.equal(receipts.length, 0);
});

function mockReversibleStock(t, quantity, user, po) {
  mockIntakeCatalogue(t);
  const stock = mockStockBalance(t, quantity);
  const originalId = id();
  const receipt = postedReceipt(po, user, { stockTransactionId: originalId });
  const original = {
    _id: originalId, recordedAt: new Date(arrivedAt),
    movements: [{ _id: id(), sourceLineId: receipt.items[0]._id, toBalanceId: stock.balance._id, quantityBase: '6' }],
  };
  for (const Model of new Set(models.values())) {
    if (Model.schema.path('items')) read(t, Model, 'findOne', null);
  }
  read(t, StockTransaction, 'findById', original);
  read(t, StockTransaction, 'exists', null);
  read(t, StockTransaction, 'find', []);
  read(t, TransferOrder, 'exists', null);
  read(t, StocktakeCount, 'exists', null);
  read(t, StockReservation, 'find', []);
  read(t, InternalTransferRequirement, 'findOne', null);
  return { ...stock, receipt, original };
}

test('UT-MTD-GR-18 đảo đúng phiếu và ghi giảm đúng 6 viên', async (t) => {
  const user = actor();
  const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
  mockCommand(t, user);
  mockDocumentNumbers(t, warehouse, [StockReversal]);
  const stock = mockReversibleStock(t, '6', user, po);
  t.mock.method(PurchaseReceipt, 'findOne', (filter) => query(filter.documentNo === stock.receipt.documentNo ? stock.receipt : null));
  read(t, PurchaseReceipt, 'find', []);
  t.mock.method(PurchaseOrder, 'findOne', (filter) => query(filter.documentNo === po.documentNo ? po : null));
  const receiptWrites = captureVersionWrites(t, PurchaseReceipt);
  captureVersionWrites(t, PurchaseOrder);
  const reversals = captureSaves(t, StockReversal);
  t.mock.method(Product, 'updateOne', () => query({ matchedCount: 1 }));
  read(t, CustomerRequest, 'find', []);
  const result = await reverseReceipt(user, stock.receipt._id, { expectedVersion: 2, expectedPoVersion: 1, operationKey: 'reverse-gr', reason: 'Nhập sai' });
  assert.equal(result.workflowStatus, 'POSTED');
  assert.equal(receiptWrites.mock.calls[0].arguments[1].$set.workflowStatus, 'REVERSED');
  assert.equal(reversals[0].header.sourceDocument.documentId, stock.receipt._id);
  const [posting] = stock.postings;
  assert.equal(String(posting.reversedTransactionId), String(stock.original._id));
  assert.equal(String(posting.movements[0].fromBalanceId), String(stock.balance._id));
  assert.equal(String(posting.movements[0].quantityBase), '6');
  assert.equal(String(posting.movements[0].fromAfter), '0');
});

test('UT-MTD-GR-19 không đảo lại GR đã đảo', async () => {
  const user = actor();
  const receipt = postedReceipt(purchaseOrder(), user);
  receipt.workflowStatus = 'REVERSED';
  await assert.rejects(eligible(receipt, user), { statusCode: 400, message: /đã đảo/ });
});

for (const quantity of ['6', '5']) {
  test(`UT-MTD-GR-20 ${quantity} viên khả dụng khi cần đảo 6 viên`, async (t) => {
    mockTransaction(t);
    const user = actor();
    const stock = mockReversibleStock(t, quantity, user, purchaseOrder());
    const check = eligible(stock.receipt, user);
    if (quantity === '5') await assert.rejects(check, { statusCode: 400 });
    else assert.equal((await check).original._id, stock.original._id);
    assert.equal(stock.writes.mock.callCount(), 0);
  });
}

test('UT-MTD-GR-21 tái dùng số chứng từ giao khi phiếu cũ đã đảo', async (t) => {
  const user = actor();
  const po = purchaseOrder();
  const { inspections } = mockCreateInspection(t, user, po);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  const old = receivingDocs(user, po);
  old.inspection.workflowStatus = 'CONFIRMED';
  read(t, GoodsArrival, 'find', [old.arrive]);
  read(t, GoodsInspection, 'findOne', old.inspection);
  read(t, PurchaseReceipt, 'find', [{ workflowStatus: 'REVERSED' }]);
  t.mock.method(GoodsArrival.collection, 'find', () => ({ toArray: async () => [{ _id: old.arrive._id }] }));
  t.mock.method(GoodsInspection.collection, 'find', () => ({ toArray: async () => [{ _id: old.inspection._id }] }));
  const result = await createInspection(user, po._id, inspectionForm(po, {}, { deliveryReference: 'GIAO-01' }));
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.notEqual(inspections[0].header.arrivalId, old.arrive._id);
});

function poSummaryArrival(po, user, suffix, workflowStatus, createdAt) {
  return new GoodsArrival({
    _id: `HĐK-KTEST-261211-0000${suffix}`,
    documentNo: `HĐK-KTEST-261211-0000${suffix}`,
    createdBy: user._id, workflowStatus, version: 1, createdAt, occurredAt: createdAt,
    header: { warehouseId: warehouse._id, purchaseOrderId: po._id, supplierId: supplier._id, arrivedAt: createdAt },
    items: [baseLine('2', { lotId: lot._id, packagingSnapshot, packagingCondition: 'LOOSE', purchaseOrderItemId: po.items[0]._id })],
  });
}

function poSummaryInspection(arrival, user, suffix, workflowStatus, createdAt, extra = {}) {
  return new GoodsInspection({
    _id: `PKN-KTEST-261211-0000${suffix}`,
    documentNo: `PKN-KTEST-261211-0000${suffix}`,
    createdBy: user._id, workflowStatus, version: 1, createdAt, occurredAt: createdAt,
    header: { warehouseId: warehouse._id, arrivalId: arrival._id, participants: [user._id] },
    items: [baseLine('2', {
      lineKind: 'INSPECTION', lotId: lot._id, packagingSnapshot,
      details: { inspectedSourceLineId: arrival.items[0]._id, qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'LOOSE', inspectedBy: user._id, inspectedAt: createdAt },
    })],
    ...extra,
  });
}

test('UT-MTD-GR-22 receivingSummary gộp PKN nháp/hủy và PNM thành một loại GR_PURCHASE, bỏ PKN CONFIRMED trùng lặp và giữ CUSTODY_RECEIPT', async (t) => {
  const user = actor('WAREHOUSE');
  mockTransaction(t);
  read(t, Product, 'find', [product]);
  read(t, ProductBatch, 'find', [lot]);
  const po = purchaseOrder({
    workflowStatus: 'PARTIAL',
    items: [baseLine('10', { packagingSnapshot, priceUnit: 'Viên', priceUnitsPerBase: '1', unitPurchasePrice: '1000', lineAmount: '10000' })],
  });

  const t1 = new Date('2026-12-11T01:00:00.000Z');
  const t2 = new Date('2026-12-11T02:00:00.000Z');
  const t3 = new Date('2026-12-11T03:00:00.000Z');
  const t4 = new Date('2026-12-11T04:00:00.000Z');
  const t5 = new Date('2026-12-11T05:00:00.000Z');
  const t6 = new Date('2026-12-11T06:00:00.000Z');

  const arrDraft = poSummaryArrival(po, user, '01', 'DRAFT', t1);
  const insDraft = poSummaryInspection(arrDraft, user, '01', 'DRAFT', t1);

  const arrPosted = poSummaryArrival(po, user, '02', 'RECORDED', t2);
  const insPosted = poSummaryInspection(arrPosted, user, '02', 'CONFIRMED', t2);
  const grPosted = new PurchaseReceipt({
    _id: 'PNM-KTEST-261211-000001', documentNo: 'PNM-KTEST-261211-000001',
    createdBy: user._id, workflowStatus: 'POSTED', version: 2, createdAt: t2, occurredAt: t2,
    header: { warehouseId: warehouse._id, purchaseOrderId: po._id, supplierId: supplier._id, arrivalId: arrPosted._id },
    items: [baseLine('2', { lotId: lot._id, packagingSnapshot, purchaseOrderItemId: po.items[0]._id, inspectionId: insPosted._id, inspectionResultId: insPosted.items[0]._id })],
  });

  const arrReversed = poSummaryArrival(po, user, '03', 'RECORDED', t3);
  const insReversed = poSummaryInspection(arrReversed, user, '03', 'CONFIRMED', t3);
  const grReversed = new PurchaseReceipt({
    _id: 'PNM-KTEST-261211-000002', documentNo: 'PNM-KTEST-261211-000002',
    createdBy: user._id, workflowStatus: 'REVERSED', version: 3, createdAt: t3, occurredAt: t3,
    header: { warehouseId: warehouse._id, purchaseOrderId: po._id, supplierId: supplier._id, arrivalId: arrReversed._id },
    items: [baseLine('2', { lotId: lot._id, packagingSnapshot, purchaseOrderItemId: po.items[0]._id, inspectionId: insReversed._id, inspectionResultId: insReversed.items[0]._id })],
  });

  const arrCancelled = poSummaryArrival(po, user, '04', 'CANCELLED', t4);
  const insCancelled = poSummaryInspection(arrCancelled, user, '04', 'CANCELLED', t4);

  const custodyDoc = new CustodyReceipt({
    _id: 'PNGH-KTEST-261211-000001', documentNo: 'PNGH-KTEST-261211-000001',
    createdBy: user._id, workflowStatus: 'POSTED', version: 2, createdAt: t5, occurredAt: t5,
    header: { warehouseId: warehouse._id, ownerType: 'SUPPLIER', ownerId: supplier._id },
    sources: [{ subjectCollection: 'goods_inspections', documentId: insPosted._id, relationCode: 'CUSTODY_FROM_INSPECTION' }],
    items: [baseLine('1', {
      lotId: lot._id, packagingSnapshot,
      sources: [{ subjectCollection: 'goods_inspections', documentId: insPosted._id, itemId: insPosted.items[0]._id, relationCode: 'CUSTODY_FROM_INSPECTION', linkedQty: '1' }],
    })],
  });

  const insReinspect = poSummaryInspection(arrPosted, user, '05', 'CONFIRMED', t6, {
    sources: [{ subjectCollection: 'custody_receipts', documentId: custodyDoc._id }],
  });

  const allArrivals = [arrDraft, arrPosted, arrReversed, arrCancelled];
  const allInspections = [insDraft, insPosted, insReversed, insCancelled, insReinspect];

  read(t, PurchaseOrder, 'findOne', po);
  read(t, Warehouse, 'findById', warehouse);
  t.mock.method(GoodsArrival, 'find', () => {
    const chain = query(allArrivals);
    chain.distinct = () => query(allArrivals.map((a) => a._id));
    return chain;
  });
  read(t, GoodsArrival, 'exists', null);
  read(t, GoodsInspection, 'find', allInspections);
  read(t, GoodsInspection, 'exists', null);
  read(t, PurchaseReceipt, 'find', [grPosted, grReversed]);
  read(t, PurchaseReceipt, 'exists', null);
  read(t, CustodyReceipt, 'find', [custodyDoc]);

  const summary = await receivingSummary(user, po._id);
  assert.equal(summary.tripCount, 3, 'tripCount phải loại bỏ chuyến hàng đã CANCELLED');
  assert.equal(summary.documents.length, 5, 'phải loại hết 3 phiếu PKN CONFIRMED trùng lặp / kiểm lại');

  const byId = new Map(summary.documents.map((doc) => [doc.id, doc]));
  for (const excluded of [insPosted._id, insReversed._id, insReinspect._id]) {
    assert.equal(byId.has(excluded), false, `không được trả phiếu PKN CONFIRMED ${excluded}`);
  }
  for (const [docId, expectedStatus, expectedDraftSource] of [
    [grPosted._id, 'POSTED', undefined],
    [grReversed._id, 'REVERSED', undefined],
    [insDraft._id, 'DRAFT', 'INSPECTION'],
    [insCancelled._id, 'CANCELLED', 'INSPECTION'],
  ]) {
    const doc = byId.get(docId);
    assert.ok(doc, `thiếu chứng từ ${docId}`);
    assert.equal(doc.kind, 'GR_PURCHASE');
    assert.equal(doc.workflowStatus, expectedStatus);
    assert.equal(doc.draftSource, expectedDraftSource);
  }
  const custodyRow = byId.get(custodyDoc._id);
  assert.ok(custodyRow, 'phải giữ CUSTODY_RECEIPT');
  assert.equal(custodyRow.kind, 'CUSTODY_RECEIPT');
  assert.equal(custodyRow.draftSource, undefined);
  assert.equal(custodyRow.lines[0].poLineId, String(po.items[0]._id));
});

test('UT-MTD-GR-23 receivingTrips gộp PNM và PKN nháp/hủy bằng snapshot aggregate, chuẩn hóa thông tin chuyến giao', async (t) => {
  const user = actor('WAREHOUSE');
  mockTransaction(t);
  const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
  read(t, PurchaseOrder, 'findOne', po);
  // Stub legacy listDocuments reads so the test fails on the behavioral assertion before BE is updated.
  t.mock.method(GoodsArrival, 'find', () => {
    const chain = query([]);
    chain.distinct = () => query([]);
    return chain;
  });
  read(t, GoodsInspection, 'find', []);
  read(t, GoodsInspection, 'countDocuments', 0);

  const grRow = {
    _id: 'PNM-KTEST-261211-000010', documentNo: 'PNM-KTEST-261211-000010',
    documentKind: 'PURCHASE', workflowStatus: 'POSTED', version: 2,
    createdAt: new Date('2026-12-11T04:00:00.000Z'), occurredAt: new Date('2026-12-11T04:00:00.000Z'),
    header: { warehouseId: warehouse._id, purchaseOrderId: po._id, supplierId: supplier._id },
    listArrival: {
      header: { arrivedAt: new Date(arrivedAt), deliveredBy: 'Anh Minh - 0901234567', deliveryReference: 'CHUYEN-01' },
    },
  };
  const insRow = {
    _id: 'PKN-KTEST-261211-000011', documentNo: 'PKN-KTEST-261211-000011',
    documentKind: 'PURCHASE', draftSource: 'INSPECTION', workflowStatus: 'DRAFT', version: 1,
    createdAt: new Date('2026-12-11T05:00:00.000Z'), occurredAt: new Date('2026-12-11T05:00:00.000Z'),
    header: { warehouseId: warehouse._id, arrivalId: 'HĐK-KTEST-261211-000011' },
    listArrival: {
      header: { arrivedAt: new Date(arrivedAt), deliveredBy: 'Chị Lan', deliveryReference: 'CHUYEN-02' },
    },
  };
  const aggregate = t.mock.method(GoodsReceipt, 'aggregate', () => ({
    readConcern: async (level) => {
      assert.equal(level, 'snapshot');
      return [{ rows: [insRow, grRow], count: [{ total: 2 }] }];
    },
  }));

  const res = await receivingTrips(user, po._id, { page: 1, limit: 10 });
  assert.equal(aggregate.mock.callCount(), 1, 'receivingTrips phải dùng GoodsReceipt.aggregate snapshot');
  const [stages] = aggregate.mock.calls[0].arguments;
  const match = stages.find((stage) => stage.$match)?.$match;
  assert.equal(match?.documentKind, 'PURCHASE');
  assert.equal(match?.['header.purchaseOrderId'], po._id);
  const union = stages.find((stage) => stage.$unionWith);
  assert.equal(union?.$unionWith?.coll, GoodsInspection.collection.name);
  assert.deepEqual(union.$unionWith.pipeline[0].$match.workflowStatus, { $in: ['DRAFT', 'CANCELLED'] });
  assert.ok(stages.find((stage) => stage.$facet), 'pipeline phải có $facet');

  assert.equal(res.total, 2);
  assert.equal(res.items.length, 2);
  const [first, second] = res.items;
  assert.equal(first.id, insRow._id);
  assert.equal(first.documentNo, insRow.documentNo);
  assert.equal(first.workflowStatus, 'DRAFT');
  assert.equal(first.draftSource, 'INSPECTION');
  assert.equal(first.header.delivererName, 'Chị Lan');
  assert.equal(first.header.deliveryReference, 'CHUYEN-02');
  assert.equal(second.id, grRow._id);
  assert.equal(second.documentNo, grRow.documentNo);
  assert.equal(second.workflowStatus, 'POSTED');
  assert.equal(second.draftSource, undefined);
  assert.equal(second.header.delivererName, 'Anh Minh');
  assert.equal(second.header.delivererContact, '0901234567');
  assert.equal(second.header.deliveryReference, 'CHUYEN-01');
  assert.equal(second.receiptId, undefined);
  assert.equal(second.receiptCode, undefined);
});

test('UT-MTD-GR-24 receivingTrips lọc status=POSTED không union GoodsInspection và schema nhận DRAFT/POSTED/REVERSED/CANCELLED, chặn CONFIRMED', async (t) => {
  for (const status of ['DRAFT', 'POSTED', 'REVERSED', 'CANCELLED']) {
    assert.ok(
      receivingTripsSchema.safeParse({ body: {}, params: { id: 'ĐMH-KTEST-261211-000001' }, query: { status } }).success,
      `schema phải chấp nhận status=${status}`,
    );
  }
  assert.equal(
    receivingTripsSchema.safeParse({ body: {}, params: { id: 'ĐMH-KTEST-261211-000001' }, query: { status: 'CONFIRMED' } }).success,
    false,
    'schema không còn chấp nhận status=CONFIRMED',
  );

  const user = actor('WAREHOUSE');
  mockTransaction(t);
  const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
  read(t, PurchaseOrder, 'findOne', po);
  t.mock.method(GoodsArrival, 'find', () => {
    const chain = query([]);
    chain.distinct = () => query([]);
    return chain;
  });
  read(t, GoodsInspection, 'find', []);
  read(t, GoodsInspection, 'countDocuments', 0);

  const aggregate = t.mock.method(GoodsReceipt, 'aggregate', () => ({
    readConcern: async () => [{ rows: [], count: [] }],
  }));
  await receivingTrips(user, po._id, { page: 1, limit: 10, status: 'POSTED' });
  assert.equal(aggregate.mock.callCount(), 1, 'status=POSTED phải dùng GoodsReceipt.aggregate');
  const [stages] = aggregate.mock.calls[0].arguments;
  assert.equal(stages.some((stage) => stage.$unionWith), false, 'status=POSTED không được $unionWith GoodsInspection');
  assert.equal(stages[0].$match.workflowStatus, 'POSTED');

  await assert.rejects(
    receivingTrips(actor('SALES'), po._id, { page: 1, limit: 10 }),
    { statusCode: 403 },
  );
});

test('UT-MTD-GR-25 listGoodsReceipts trả totalsByDisplayUnit theo Hộp + Viên và giữ nguyên totalsByBaseUnit', async (t) => {
  const user = actor('OWNER');
  mockTransaction(t);
  const rows = [
    {
      _id: 'PNM-1', documentNo: 'PNM-1', documentKind: 'PURCHASE', workflowStatus: 'POSTED',
      header: { warehouseId: warehouse._id, supplierId: supplier._id },
      items: [{ qtyBase: '20', baseUnitSnapshot: 'Viên', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '10' } }],
    },
    {
      _id: 'PNM-2', documentNo: 'PNM-2', documentKind: 'PURCHASE', workflowStatus: 'POSTED',
      header: { warehouseId: warehouse._id, supplierId: supplier._id },
      items: [
        { qtyBase: '14', baseUnitSnapshot: 'Viên', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '6' } },
        { qtyBase: '3', baseUnitSnapshot: 'Mét vuông' },
      ],
    },
    {
      _id: 'PNKHT-1', documentNo: 'PNKHT-1', documentKind: 'CUSTOMER_RETURN', workflowStatus: 'POSTED',
      header: { warehouseId: warehouse._id },
      items: [
        { qtyBase: '14', cartonQtyBase: '6', baseUnitSnapshot: 'Viên', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '6' } },
        { qtyBase: '5', cartonQtyBase: '0', baseUnitSnapshot: 'Viên', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '6' } },
      ],
    },
    {
      _id: 'PNK-1', documentNo: 'PNK-1', documentKind: 'OTHER', workflowStatus: 'DRAFT',
      header: { warehouseId: warehouse._id },
      items: [{ qtyBase: '5', baseUnitSnapshot: 'Viên' }],
    },
  ];
  t.mock.method(GoodsReceipt, 'aggregate', () => ({ readConcern: async () => [{ rows, count: [{ total: rows.length }] }] }));
  read(t, Warehouse, 'find', [warehouse]);
  read(t, Supplier, 'find', [supplier]);

  const result = await listGoodsReceipts(user, { page: 1, limit: 10, includePurchaseDrafts: true });
  const byId = new Map(result.items.map((row) => [row.id, row]));

  assert.deepEqual(byId.get('PNM-1').totalsByDisplayUnit, [{ unit: 'Hộp', quantity: '2' }]);
  assert.deepEqual(byId.get('PNM-1').totalsByBaseUnit, [{ unit: 'Viên', quantity: '20' }]);
  assert.deepEqual(byId.get('PNM-2').totalsByDisplayUnit, [
    { unit: 'Hộp', quantity: '2' },
    { unit: 'Viên', quantity: '2' },
    { unit: 'Mét vuông', quantity: '3' },
  ]);
  assert.deepEqual(byId.get('PNKHT-1').totalsByDisplayUnit, [
    { unit: 'Hộp', quantity: '1' },
    { unit: 'Viên', quantity: '13' },
  ]);
  assert.deepEqual(byId.get('PNK-1').totalsByDisplayUnit, [{ unit: 'Viên', quantity: '5' }]);
});
