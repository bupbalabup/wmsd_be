import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApprovalHistory, GoodsArrival, GoodsInspection, Product, PurchaseOrder, PurchaseReceipt,
  ReplenishmentRequest, SalesOrder, Supplier, Warehouse,
} from '../../../src/models/runtime.js';
import {
  cancelPurchaseOrder, closeRemainder, confirmPurchaseOrder, createPurchaseOrder,
  reopenPurchaseOrder, rescheduleExpectedOn, updatePurchaseOrder,
} from '../../../src/modules/purchase-orders/purchase-order.commands.js';
import { isRrPo, purchaseOrderQuantities } from '../../../src/modules/purchase-orders/purchase-order.service.js';
import { createPurchaseOrderSchema, listPurchaseOrdersSchema } from '../../../src/modules/purchase-orders/purchase-order.validation.js';
import { groupWithinApproved } from '../../../src/shared/utils/conversions.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, read } from '../../helpers/unit-persistence.js';
import { actor, id, mockPieceCatalogue, product, purchaseOrder, replenishment, supplier, warehouse } from '../../helpers/unit-purchasing.js';

test('UT-MTD-PO-09 nhiều PO cùng dùng đúng lượng duyệt của một dòng RR', () => {
  const lines = [{ qtyBase: '4' }, { qtyBase: '6' }];
  assert.equal(groupWithinApproved(lines, '10'), true);
});

test('UT-MTD-PO-10 groupWithinApproved cho phép bù 2 viên để mua đủ hộp 4 viên', () => {
  const lines = [{ qtyBase: '4' }, { qtyBase: '8', isCarton: true, enteredQty: '2', baseUnitsPerUnit: '4' }];
  assert.equal(groupWithinApproved(lines, '10'), true);
});

test('UT-MTD-PO-11 groupWithinApproved chặn lượng vượt bằng cả một hộp', () => {
  const lines = [{ qtyBase: '6' }, { qtyBase: '8', isCarton: true, enteredQty: '2', baseUnitsPerUnit: '4' }];
  assert.equal(groupWithinApproved(lines, '10'), false);
});

test('UT-MTD-PO-12 groupWithinApproved chặn mượn dung sai khi dòng lẻ đã dùng hết lượng duyệt', () => {
  const lines = [{ qtyBase: '10' }, { qtyBase: '4', isCarton: true, enteredQty: '1', baseUnitsPerUnit: '4' }];
  assert.equal(groupWithinApproved(lines, '10'), false);
});

const orderLine = (overrides = {}) => ({
  productId: String(product._id), uomCode: 'PIECE', enteredQty: '10',
  priceUnit: 'PIECE', unitPurchasePrice: '1000', ...overrides,
});

const form = (lines) => ({
  warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND', lines,
});

function mockCatalogue(t) {
  mockPieceCatalogue(t);
  read(t, Warehouse, 'exists', { _id: warehouse._id });
  read(t, Supplier, 'findOne', supplier);
  read(t, Product, 'findOne', product);
}

function mockRrSource(t, workflowStatus = 'APPROVED') {
  const decisionId = id();
  const rr = replenishment(actor('SALES'), { workflowStatus });
  rr.header.approvedRevision = 1;
  rr.header.latestDecisionId = decisionId;
  read(t, ReplenishmentRequest, 'findOne', rr);
  read(t, PurchaseOrder, 'find', []);
  read(t, ApprovalHistory, 'findOne', {
    _id: decisionId, itemDecisions: [{ itemId: rr.items[0]._id, approvedQtyBase: '10' }],
  });
  t.mock.method(ReplenishmentRequest, 'updateOne', async () => ({ matchedCount: 1 }));
  return {
    rr,
    line: {
      rrLineId: String(rr.items[0]._id), approvalId: String(decisionId), enteredQty: '6',
      priceUnit: 'PIECE', unitPurchasePrice: '1000',
    },
  };
}

function mockPoCommand(t, user, po) {
  mockCommand(t, user);
  read(t, PurchaseOrder, 'findOne', po);
  return captureVersionWrites(t, PurchaseOrder);
}

function mockReceiving(t, po, receivedQty = '6', { draft = false, arrival = false } = {}) {
  mockPieceCatalogue(t);
  read(t, PurchaseReceipt, 'find', receivedQty === '0' ? [] : [{
    workflowStatus: 'POSTED', items: [{ purchaseOrderItemId: po.items[0]._id, qtyBase: receivedQty }],
  }]);
  read(t, GoodsArrival, 'find', draft ? [id()] : []);
  read(t, GoodsInspection, 'exists', draft ? { _id: id() } : null);
  read(t, GoodsArrival, 'exists', arrival ? { _id: id() } : null);
  read(t, PurchaseReceipt, 'exists', null);
  read(t, Product, 'findOne', product);
  t.mock.method(Product, 'updateOne', async () => ({ matchedCount: 1 }));
  read(t, SalesOrder, 'find', []);
}

const commandInput = (po, overrides = {}) => ({
  expectedVersion: po.version, operationKey: 'po-test-operation', ...overrides,
});

test('UT-MTD-PO-02 chỉ cho tối đa 100 dòng PO trên một trang', () => {
  const request = (limit) => ({ params: {}, body: {}, query: { limit } });
  assert.equal(listPurchaseOrdersSchema.parse(request('100')).query.limit, 100);
  const invalid = listPurchaseOrdersSchema.safeParse(request('101'));
  assert.equal(invalid.success, false);
  assert.deepEqual(invalid.error.issues[0].path, ['query', 'limit']);
});

test('UT-MTD-PO-03 nhận diện PO cũ còn nguồn RR ở dòng', () => {
  assert.equal(isRrPo({ items: [{ requestItemId: id() }] }), true);
  assert.equal(isRrPo({ items: [{ productId: product._id }] }), false);
});

test('UT-MTD-PO-05 tạo PO nháp từ dòng RR đã duyệt', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  mockDocumentNumbers(t, warehouse, [PurchaseOrder]);
  const { rr, line } = mockRrSource(t);
  const saves = captureSaves(t, PurchaseOrder);
  const result = await createPurchaseOrder(user, { creationKey: 'po-rr', ...form([line]) });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 1);
  assert.equal(saves[0].replenishmentRequestId, rr._id);
  assert.equal(String(saves[0].items[0].requestItemId), line.rrLineId);
  assert.equal(String(saves[0].items[0].qtyBase), '6');
});

test('UT-MTD-PO-06 tạo PO độc lập từ NCC và dòng sản phẩm', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  mockDocumentNumbers(t, warehouse, [PurchaseOrder]);
  const saves = captureSaves(t, PurchaseOrder);
  const result = await createPurchaseOrder(user, { creationKey: 'po-direct', ...form([orderLine()]) });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(isRrPo(saves[0]), false);
  assert.equal(String(saves[0].header.supplierId), String(supplier._id));
  assert.equal(String(saves[0].items[0].qtyBase), '10');
  assert.equal(String(saves[0].totalAmount), '10000');
});

test('UT-MTD-PO-07 không trộn dòng RR và dòng PO độc lập', () => {
  const { priceUnit, unitPurchasePrice } = orderLine();
  const rrLine = { rrLineId: String(id()), approvalId: String(id()), enteredQty: '4', priceUnit, unitPurchasePrice };
  const data = { params: {}, query: {}, body: { creationKey: 'mixed', ...form([rrLine, orderLine()]) } };
  const result = createPurchaseOrderSchema.safeParse(data);
  assert.equal(result.success, false);
  assert.deepEqual(result.error.issues.map(({ path }) => path), [['body', 'lines']]);
});

test('UT-MTD-PO-08 không lập PO từ RR chưa duyệt', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  const { line } = mockRrSource(t, 'SUBMITTED');
  const saves = captureSaves(t, PurchaseOrder);
  await assert.rejects(createPurchaseOrder(user, { creationKey: 'po-unapproved', ...form([line]) }), {
    statusCode: 400, message: /không ở trạng thái Duyệt/,
  });
  assert.equal(saves.length, 0);
});

test('UT-MTD-PO-13 sửa nháp PO từ RR giữ nguyên ID và nguồn dòng', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'DRAFT', version: 2 });
  const writes = mockPoCommand(t, user, po);
  mockCatalogue(t);
  const { rr, line } = mockRrSource(t);
  po.replenishmentRequestId = rr._id;
  po.items[0].requestItemId = rr.items[0]._id;
  po.items[0].enteredQty = '4';
  po.items[0].qtyBase = '4';
  const savedId = String(po.items[0]._id);
  const result = await updatePurchaseOrder(user, po._id, commandInput(po, form([{ ...line, id: savedId }])));
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 3);
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.items[0]._id), savedId);
  assert.equal(String($set.items[0].requestItemId), line.rrLineId);
  assert.equal(String($set.items[0].qtyBase), '6');
});

test('UT-MTD-PO-14 chặn sửa trực tiếp PO đang mở', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  const writes = mockPoCommand(t, user, po);
  await assert.rejects(updatePurchaseOrder(user, po._id, commandInput(po, form([orderLine()]))), {
    statusCode: 400, message: 'Chỉ sửa trực tiếp PO nháp',
  });
  assert.equal(writes.mock.callCount(), 0);
});

test('UT-MTD-PO-15 mở PO nháp khi hàng, kho và NCC còn hoạt động', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'DRAFT' });
  const writes = mockPoCommand(t, user, po);
  mockPieceCatalogue(t);
  for (const [Model, row] of [[Product, product], [Supplier, supplier], [Warehouse, warehouse]]) {
    read(t, Model, 'exists', { _id: row._id });
  }
  assert.equal((await confirmPurchaseOrder(user, po._id, commandInput(po))).workflowStatus, 'OPEN');
  assert.ok(writes.mock.calls[0].arguments[1].$set.header.issuedAt instanceof Date);
});

test('UT-MTD-PO-16 đổi ngày giao và lưu ngày cũ, ngày mới trong audit', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  po.header.expectedOn = new Date('2026-12-11T08:00:00Z');
  const audits = mockCommand(t, user);
  read(t, PurchaseOrder, 'findOne', po);
  const writes = captureVersionWrites(t, PurchaseOrder);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  const expectedOn = '2026-12-12T08:00:00.000Z';
  const result = await rescheduleExpectedOn(user, po._id, commandInput(po, { expectedOn, reason: 'Đổi lịch giao' }));
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(writes.mock.calls[0].arguments[1].$set.header.expectedOn.toISOString(), expectedOn);
  assert.equal(audits[0].reason, 'Đổi lịch giao');
  assert.equal(audits[0].changes[0].field, 'header.expectedOn');
  assert.equal(audits[0].changes[0].before, '2026-12-11T08:00:00.000Z');
  assert.equal(audits[0].changes[0].after, expectedOn);
});

test('UT-MTD-PO-17 từ chối ngày giao trong quá khứ', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  const writes = mockPoCommand(t, user, po);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  const input = commandInput(po, { expectedOn: '2026-12-10T08:00:00Z', reason: 'Đổi lịch giao' });
  await assert.rejects(rescheduleExpectedOn(user, po._id, input), { statusCode: 400, message: /trước hôm nay/ });
  assert.equal(writes.mock.callCount(), 0);
});

const closeInput = (po, qty) => commandInput(po, {
  reason: 'NCC thiếu hàng', lines: [{ poLineId: String(po.items[0]._id), qty, unit: 'PIECE' }],
});

for (const [caseId, qty, status] of [['18', '2', 'PARTIAL'], ['19', '4', 'CLOSED']]) {
  test(`UT-MTD-PO-${caseId} chốt ${qty} trong 4 viên còn lại, trạng thái ${status}`, async (t) => {
    const user = actor('ACCOUNTANT');
    const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
    const writes = mockPoCommand(t, user, po);
    mockReceiving(t, po);
    const result = await closeRemainder(user, po._id, closeInput(po, qty));
    assert.equal(result.workflowStatus, status);
    const { $set } = writes.mock.calls[0].arguments[1];
    assert.equal(String($set.items[0].cancelledRemainderQtyBase), qty);
    assert.equal(Boolean($set.header.closedAt), status === 'CLOSED');
  });
}

for (const [caseId, qty, draft, message] of [
  ['19', '5', false, /vượt phần chưa cam kết/], ['20', '4', true, /còn phiếu nhập kho nháp/],
]) {
  test(`UT-MTD-PO-${caseId} chặn chốt thiếu ${draft ? 'khi còn nháp nhập' : 'vượt lượng còn nhận'}`, async (t) => {
    const user = actor('ACCOUNTANT');
    const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
    const writes = mockPoCommand(t, user, po);
    mockReceiving(t, po, '6', { draft });
    await assert.rejects(closeRemainder(user, po._id, closeInput(po, qty)), { statusCode: 400, message });
    assert.equal(writes.mock.callCount(), 0);
  });
}

test('UT-MTD-PO-21 mở lại đúng lượng đã đảo và giữ nguyên phần chốt thiếu', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'CLOSED' });
  po.items[0].cancelledRemainderQtyBase = '4';
  po.header.closedAt = new Date('2026-12-11T08:00:00Z');
  const writes = mockPoCommand(t, user, po);
  mockReceiving(t, po, '0');
  const result = await reopenPurchaseOrder(user, po._id, commandInput(po, { reason: 'Nhập lại sau đảo' }));
  assert.equal(result.workflowStatus, 'OPEN');
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.items[0].cancelledRemainderQtyBase), '4');
  assert.equal($set.header.closedAt, undefined);
  const [quantities] = await purchaseOrderQuantities(po);
  assert.equal(quantities.outstandingQtyBase, '6');
});

test('UT-MTD-PO-22 không mở lại nếu lượng chưa nhận bằng 0', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'CLOSED' });
  po.items[0].cancelledRemainderQtyBase = '4';
  const writes = mockPoCommand(t, user, po);
  mockReceiving(t, po, '6');
  await assert.rejects(reopenPurchaseOrder(user, po._id, commandInput(po, { reason: 'Mở lại' })), { statusCode: 400 });
  assert.equal(writes.mock.callCount(), 0);
});

for (const linked of [false, true]) {
  test(`UT-MTD-PO-${linked ? '24 chặn hủy PO khi đã có chứng từ nhận' : '23 hủy PO chưa có chứng từ nhận'}`, async (t) => {
    const user = actor('ACCOUNTANT');
    const po = purchaseOrder();
    const writes = mockPoCommand(t, user, po);
    mockReceiving(t, po, '0', { arrival: linked });
    const input = commandInput(po, { reason: 'Đổi NCC' });
    if (linked) {
      await assert.rejects(cancelPurchaseOrder(user, po._id, input), { statusCode: 400, message: /chứng từ nhận hàng liên kết/ });
      assert.equal(writes.mock.callCount(), 0);
      return;
    }
    assert.equal((await cancelPurchaseOrder(user, po._id, input)).workflowStatus, 'CANCELLED');
    assert.equal(writes.mock.calls[0].arguments[1].$set.cancelReason, 'Đổi NCC');
  });
}
