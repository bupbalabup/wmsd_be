import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApprovalHistory, Conversion, GoodsArrival, GoodsInspection, Product, PurchaseOrder, PurchaseReceipt,
  ReplenishmentRequest, CustomerRequest, Supplier, Warehouse,
} from '../../../src/models/runtime.js';
import {
  cancelPurchaseOrder, closeRemainder, confirmPurchaseOrder, createPurchaseOrder,
  reopenPurchaseOrder, rescheduleExpectedOn, returnPurchaseOrderToDraft, updatePurchaseOrder,
} from '../../../src/modules/purchase-orders/purchase-order.commands.js';
import { isRrPo, purchaseOrderQuantities } from '../../../src/modules/purchase-orders/purchase-order.service.js';
import { createPurchaseOrderSchema, listPurchaseOrdersSchema } from '../../../src/modules/purchase-orders/purchase-order.validation.js';
import { groupWithinApproved } from '../../../src/shared/utils/conversions.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, query, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, purchaseOrder, replenishment, supplier, warehouse } from '../../helpers/unit-purchasing.js';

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
  productId: String(product._id), uomCode: 'Viên', enteredQty: '10',
  priceUnit: 'Viên', unitPurchasePrice: '1000', ...overrides,
});

const form = (lines) => ({
  warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND', lines,
});

function mockCatalogue(t) {
  read(t, Warehouse, 'exists', { _id: warehouse._id });
  read(t, Supplier, 'findOne', supplier);
  read(t, Product, 'findOne', product);
}

function mockRrSource(t, workflowStatus = 'APPROVED', existingOrders = []) {
  const decisionId = id();
  const rr = replenishment(actor('SALES'), { workflowStatus });
  rr.header.approvedRevision = 1;
  rr.header.latestDecisionId = decisionId;
  const approval = {
    _id: decisionId, itemDecisions: [{ itemId: rr.items[0]._id, approvedQtyBase: '10' }],
  };
  read(t, ReplenishmentRequest, 'findOne', rr);
  read(t, PurchaseOrder, 'find', existingOrders);
  read(t, ApprovalHistory, 'findOne', approval);
  t.mock.method(ReplenishmentRequest, 'updateOne', async () => ({ matchedCount: 1 }));
  return {
    rr,
    line: {
      rrLineId: String(rr.items[0]._id), approvalId: String(decisionId), enteredQty: '6',
      priceUnit: 'Viên', unitPurchasePrice: '1000',
    },
  };
}

function mockPoCommand(t, user, po) {
  mockCommand(t, user);
  read(t, PurchaseOrder, 'findOne', po);
  return captureVersionWrites(t, PurchaseOrder);
}

function mockReceiving(t, po, receivedQty = '6', { draft = false, arrival = false } = {}) {
  read(t, PurchaseReceipt, 'find', receivedQty === '0' ? [] : [{
    workflowStatus: 'POSTED', items: [{ purchaseOrderItemId: po.items[0]._id, qtyBase: receivedQty }],
  }]);
  read(t, GoodsArrival, 'find', draft ? [id()] : []);
  read(t, GoodsInspection, 'exists', draft ? { _id: id() } : null);
  read(t, GoodsArrival, 'exists', arrival ? { _id: id() } : null);
  read(t, PurchaseReceipt, 'exists', null);
  read(t, Product, 'findOne', product);
  t.mock.method(Product, 'updateOne', async () => ({ matchedCount: 1 }));
  read(t, CustomerRequest, 'find', []);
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

test('Lịch nhập mua lọc độc lập ngày dự kiến và ngày tạo', () => {
  const query = { expectedFrom: '2026-12-31', expectedTo: '2027-01-01', createdTo: '2026-12-30' };
  const parsed = listPurchaseOrdersSchema.parse({ params: {}, body: {}, query });
  assert.equal(parsed.query.expectedFrom, query.expectedFrom);
  assert.equal(parsed.query.expectedTo, query.expectedTo);
  assert.equal(listPurchaseOrdersSchema.safeParse({ params: {}, body: {}, query: { ...query, expectedTo: '2026-12-01' } }).success, false);
});

test('UT-MTD-PO-03 nhận diện PO cũ còn nguồn RR ở dòng', () => {
  assert.equal(isRrPo({ items: [{ requestItemId: id() }] }), true);
  assert.equal(isRrPo({ items: [{ productId: product._id }] }), false);
});

test('UTC-PO-001 / UT-MTD-PO-05 tạo PO nháp từ dòng RR đã duyệt', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  mockDocumentNumbers(t, warehouse, [PurchaseOrder]);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  const { rr, line } = mockRrSource(t);
  const saves = captureSaves(t, PurchaseOrder);
  const result = await createPurchaseOrder(user, {
    creationKey: 'po-rr', expectedOn: '2026-12-14T08:00:00Z',
    ...form([{ ...line, enteredQty: '10', unitPurchasePrice: '50000' }]),
  });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 1);
  assert.equal(saves[0].replenishmentRequestId, rr._id);
  assert.equal(String(saves[0].items[0].requestItemId), line.rrLineId);
  assert.equal(String(saves[0].items[0].qtyBase), '10');
  assert.equal(String(saves[0].totalAmount), '500000');
  assert.equal(saves[0].header.expectedOn.toISOString(), '2026-12-14T08:00:00.000Z');
  assert.match(saves[0].documentNo, /^ĐMH-KTEST-\d{6}-\d{6}$/u);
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

test('UTC-PO-005 / UT-MTD-PO-08 không lập PO từ RR chưa duyệt', async (t) => {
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

test('UTC-PO-011 / UT-MTD-PO-13 sửa nháp PO từ RR giữ nguyên ID và nguồn dòng', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'DRAFT' });
  const writes = mockPoCommand(t, user, po);
  mockCatalogue(t);
  const { rr, line } = mockRrSource(t);
  po.replenishmentRequestId = rr._id;
  po.items[0].requestItemId = rr.items[0]._id;
  po.items[0].enteredQty = '4';
  po.items[0].qtyBase = '4';
  const savedId = String(po.items[0]._id);
  const result = await updatePurchaseOrder(user, po._id, commandInput(po, form([{
    ...line, id: savedId, enteredQty: '8', unitPurchasePrice: '55000',
  }])));
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 2);
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.items[0]._id), savedId);
  assert.equal(String($set.items[0].requestItemId), line.rrLineId);
  assert.equal(String($set.items[0].qtyBase), '8');
  assert.equal(String($set.totalAmount), '440000');
});

test('UTC-PO-012 / UT-MTD-PO-14 chặn sửa trực tiếp PO đang mở', async (t) => {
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
  for (const [Model, row] of [[Product, product], [Supplier, supplier], [Warehouse, warehouse]]) {
    read(t, Model, 'exists', { _id: row._id });
  }
  assert.equal((await confirmPurchaseOrder(user, po._id, commandInput(po))).workflowStatus, 'OPEN');
  assert.ok(writes.mock.calls[0].arguments[1].$set.header.issuedAt instanceof Date);
});

test('UTC-PO-019 / UT-MTD-PO-16 đổi ngày giao và lưu ngày cũ, ngày mới trong audit', async (t) => {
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
  reason: 'NCC thiếu hàng', lines: [{ poLineId: String(po.items[0]._id), qty, unit: 'Viên' }],
});

for (const [caseId, qty, status] of [
  ['UTC-PO-022 / UT-MTD-PO-18', '2', 'PARTIAL'], ['UTC-PO-021 / UT-MTD-PO-19', '4', 'CLOSED'],
]) {
  test(`${caseId} chốt ${qty} trong 4 viên còn lại, trạng thái ${status}`, async (t) => {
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
  ['UTC-PO-023 / UT-MTD-PO-19', '5', false, /vượt phần chưa cam kết/],
  ['UTC-PO-024 / UT-MTD-PO-20', '4', true, /còn phiếu nhập kho nháp/],
]) {
  test(`${caseId} chặn chốt thiếu ${draft ? 'khi còn nháp nhập' : 'vượt lượng còn nhận'}`, async (t) => {
    const user = actor('ACCOUNTANT');
    const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
    const writes = mockPoCommand(t, user, po);
    mockReceiving(t, po, '6', { draft });
    await assert.rejects(closeRemainder(user, po._id, closeInput(po, qty)), { statusCode: 400, message });
    assert.equal(writes.mock.callCount(), 0);
  });
}

test('UTC-PO-025 / UT-MTD-PO-21 mở lại đúng lượng đã đảo và giữ nguyên phần chốt thiếu', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'CLOSED' });
  po.items[0].cancelledRemainderQtyBase = '4';
  po.header.closedAt = new Date('2026-12-11T08:00:00Z');
  const writes = mockPoCommand(t, user, po);
  mockReceiving(t, po, '0');
  const reversed = { workflowStatus: 'REVERSED', items: [{ purchaseOrderItemId: po.items[0]._id, qtyBase: '6' }] };
  const receipts = t.mock.method(PurchaseReceipt, 'find', (filter) => {
    assert.equal(filter['header.purchaseOrderId'], po._id);
    return query(filter.workflowStatus.$in.includes(reversed.workflowStatus) ? [reversed] : []);
  });
  const result = await reopenPurchaseOrder(user, po._id, commandInput(po, { reason: 'Nhập lại sau đảo' }));
  assert.equal(result.workflowStatus, 'OPEN');
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.items[0].cancelledRemainderQtyBase), '4');
  assert.equal($set.header.closedAt, undefined);
  const [quantities] = await purchaseOrderQuantities(po);
  assert.equal(quantities.outstandingQtyBase, '6');
  assert.equal(quantities.receivedQtyBase, '0');
  assert.ok(receipts.mock.callCount() >= 1);
});

test('UTC-PO-027 / UT-MTD-PO-22 không mở lại nếu lượng chưa nhận bằng 0', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'CLOSED' });
  po.items[0].cancelledRemainderQtyBase = '4';
  const writes = mockPoCommand(t, user, po);
  mockReceiving(t, po, '6');
  await assert.rejects(reopenPurchaseOrder(user, po._id, commandInput(po, { reason: 'Mở lại' })), {
    statusCode: 400, message: 'PO không có lượng chưa nhận để mở lại',
  });
  assert.equal(writes.mock.callCount(), 0);
});

for (const linked of [false, true]) {
  test(linked ? 'UTC-PO-029 / UT-MTD-PO-24 chặn hủy PO khi đã có chứng từ nhận' : 'UT-MTD-PO-23 hủy PO chưa có chứng từ nhận', async (t) => {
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

for (const [caseId, enteredQty, uomCode, expectedQtyBase, errorMessage] of [
  ['UTC-PO-002', '3', 'Hộp', '12'],
  ['UTC-PO-003', '4', 'Hộp', null, 'Sản phẩm hoặc lượng PO vượt nguồn được duyệt'],
  ['UTC-PO-004', '11', 'Viên', null, 'Sản phẩm hoặc lượng PO vượt nguồn được duyệt'],
  ['UTC-PO-010', '1.5', 'Hộp', null, 'Số hộp phải là số nguyên'],
]) {
  test(`${caseId} kiểm hạn mức cho ${enteredQty} ${uomCode} từ RR duyệt 10 Viên`, async (t) => {
    const user = actor('ACCOUNTANT');
    mockCommand(t, user);
    mockCatalogue(t);
    mockDocumentNumbers(t, warehouse, [PurchaseOrder]);
    const { line } = mockRrSource(t);
    t.mock.method(Conversion, 'aggregate', () => query([]));
    read(t, Conversion, 'findOne', { basePerUnit: '4', productBatchId: null });
    const saves = captureSaves(t, PurchaseOrder);
    const input = {
      creationKey: 'po-rr-limit', ...form([{ ...line, enteredQty, uomCode, unitPurchasePrice: '50000' }]),
    };

    if (errorMessage) {
      await assert.rejects(createPurchaseOrder(user, input), { statusCode: 400, message: errorMessage });
      assert.equal(saves.length, 0);
      return;
    }
    const result = await createPurchaseOrder(user, input);
    assert.equal(result.workflowStatus, 'DRAFT');
    assert.equal(saves.length, 1);
    const [item] = saves[0].items;
    assert.deepEqual([item.enteredUnit, String(item.baseUnitsPerUnit), String(item.qtyBase)], ['Hộp', '4', expectedQtyBase]);
  });
}

test('UTC-PO-006 RR cho lập thêm PO khi còn hạn mức, chặn khi dòng đã đặt đủ', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  mockDocumentNumbers(t, warehouse, [PurchaseOrder]);
  const orders = [];
  const { rr, line } = mockRrSource(t, 'APPROVED', orders);
  const existing = purchaseOrder({ replenishmentRequestId: rr._id });
  existing.items[0].requestItemId = rr.items[0]._id;
  existing.items[0].qtyBase = '4';
  orders.push(existing.toObject());
  const saves = captureSaves(t, PurchaseOrder);

  const next = await createPurchaseOrder(user, { creationKey: 'po-remaining', ...form([line]) });
  assert.equal(next.workflowStatus, 'DRAFT');
  assert.equal(String(saves[0].items[0].qtyBase), '6');
  orders.push(saves[0]);
  await assert.rejects(createPurchaseOrder(user, {
    creationKey: 'po-after-limit', ...form([{ ...line, enteredQty: '10' }]),
  }), { statusCode: 400, message: 'Dòng yêu cầu bổ sung đã được lập đủ đơn mua' });
  assert.equal(saves.length, 1);
});

test('UT-MTD-PO-25 PO đã hủy không chiếm hạn mức của dòng RR', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  mockDocumentNumbers(t, warehouse, [PurchaseOrder]);
  const { rr, line } = mockRrSource(t);
  const historicalPo = purchaseOrder({ workflowStatus: 'CANCELLED', replenishmentRequestId: rr._id });
  historicalPo.items[0].requestItemId = rr.items[0]._id;
  const existingOrders = t.mock.method(PurchaseOrder, 'find', (filter) => query(
    filter.workflowStatus?.$ne === historicalPo.workflowStatus ? [] : [historicalPo.toObject()],
  ));
  const saves = captureSaves(t, PurchaseOrder);

  const result = await createPurchaseOrder(user, {
    creationKey: 'po-released-allowance', ...form([{ ...line, enteredQty: '10' }]),
  });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.deepEqual(existingOrders.mock.calls[0].arguments[0], {
    replenishmentRequestId: rr._id, workflowStatus: { $ne: 'CANCELLED' },
  });
  assert.equal(saves.length, 1);
  assert.equal(String(saves[0].items[0].qtyBase), '10');
});

test('UTC-PO-007 chặn lập PO khi nhà cung cấp đã tạm ngừng', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  const { line } = mockRrSource(t);
  const suspended = { ...supplier, _id: id(), status: 'SUSPENDED' };
  const lookup = t.mock.method(Supplier, 'findOne', (filter) => query(
    String(filter._id) === String(suspended._id) && filter.status === suspended.status ? suspended : null,
  ));
  const saves = captureSaves(t, PurchaseOrder);
  await assert.rejects(createPurchaseOrder(user, {
    creationKey: 'po-suspended', ...form([line]), supplierId: String(suspended._id),
  }), { statusCode: 400, message: 'Kho hoặc nhà cung cấp không hoạt động' });
  assert.equal(lookup.mock.calls[0].arguments[0].status, 'ACTIVE');
  assert.equal(saves.length, 0);
});

test('UTC-PO-008 chặn tạo PO có ngày dự kiến giao trước hôm nay tại Việt Nam', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  const { line } = mockRrSource(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  const saves = captureSaves(t, PurchaseOrder);
  await assert.rejects(createPurchaseOrder(user, {
    creationKey: 'po-date', ...form([line]), expectedOn: '2026-12-10T08:00:00Z',
  }), { statusCode: 400, message: 'Ngày dự kiến giao không được trước hôm nay' });
  assert.equal(saves.length, 0);
});

test('UTC-PO-009 không lưu hai dòng cùng tham chiếu một dòng RR trong một PO', async (t) => {
  const user = actor('ACCOUNTANT');
  mockCommand(t, user);
  mockCatalogue(t);
  const { line } = mockRrSource(t);
  const saves = captureSaves(t, PurchaseOrder);
  const duplicate = { ...line, enteredQty: '5' };
  await assert.rejects(createPurchaseOrder(user, {
    creationKey: 'po-duplicate-rr-line', ...form([duplicate, { ...duplicate }]),
  }), { statusCode: 400, message: 'Gộp lượng của cùng dòng RR' });
  assert.equal(saves.length, 0);
});

test('UTC-PO-013 từ chối đổi nguồn RR của PO nháp', async (t) => {
  const user = actor('ACCOUNTANT');
  const originalRr = replenishment(actor('SALES'), {
    _id: 'YCBS-KTEST-261211-000002', documentNo: 'YCBS-KTEST-261211-000002', workflowStatus: 'APPROVED',
  });
  const po = purchaseOrder({ workflowStatus: 'DRAFT', replenishmentRequestId: originalRr._id });
  po.items[0].requestItemId = originalRr.items[0]._id;
  const writes = mockPoCommand(t, user, po);
  mockCatalogue(t);
  const { line } = mockRrSource(t);

  await assert.rejects(updatePurchaseOrder(user, po._id, commandInput(po, form([line]))), {
    statusCode: 400, message: 'Không đổi RR nguồn của PO',
  });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(po.replenishmentRequestId, originalRr._id);
});

test('UTC-PO-014 sửa PO nháp với phiên bản cũ trả xung đột 409', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'DRAFT', version: 2 });
  const writes = mockPoCommand(t, user, po);
  await assert.rejects(updatePurchaseOrder(user, po._id, commandInput(po, {
    ...form([orderLine()]), expectedVersion: 1,
  })), { statusCode: 409, message: 'Chứng từ đã thay đổi, hãy tải lại', details: { currentVersion: 2 } });
  assert.equal(writes.mock.callCount(), 0);
});

test('UTC-PO-015 xác nhận PO nháp từ RR còn hiệu lực', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'DRAFT' });
  const writes = mockPoCommand(t, user, po);
  const { rr } = mockRrSource(t);
  po.replenishmentRequestId = rr._id;
  po.header.approvedRequestRevision = rr.header.approvedRevision;
  po.items[0].requestItemId = rr.items[0]._id;
  read(t, ReplenishmentRequest, 'findById', rr);
  for (const [Model, row] of [[Product, product], [Supplier, supplier], [Warehouse, warehouse]]) {
    read(t, Model, 'exists', { _id: row._id });
  }
  const result = await confirmPurchaseOrder(user, po._id, commandInput(po));
  assert.deepEqual([result.workflowStatus, result.version], ['OPEN', 2]);
  assert.ok(writes.mock.calls[0].arguments[1].$set.header.issuedAt instanceof Date);
});

for (const [caseId, status, availableProduct, availableSupplier, message] of [
  ['UTC-PO-016', 'OPEN', true, true, 'PO không phải nháp có dòng hàng'],
  ['UTC-PO-017', 'DRAFT', true, false, 'NCC đã ngừng hoạt động'],
  ['UTC-PO-018', 'DRAFT', false, true, 'Sản phẩm đã ngừng hoạt động'],
]) {
  test(`${caseId} xác nhận PO bị chặn: ${message}`, async (t) => {
    const user = actor('ACCOUNTANT');
    const po = purchaseOrder({ workflowStatus: status });
    const writes = mockPoCommand(t, user, po);
    read(t, Product, 'exists', availableProduct ? { _id: product._id } : null);
    read(t, Supplier, 'exists', availableSupplier ? { _id: supplier._id } : null);
    await assert.rejects(confirmPurchaseOrder(user, po._id, commandInput(po)), { statusCode: 400, message });
    assert.equal(writes.mock.callCount(), 0);
  });
}

test('UTC-PO-020 không đổi lịch giao trên PO còn nháp', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'DRAFT' });
  const writes = mockPoCommand(t, user, po);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  await assert.rejects(rescheduleExpectedOn(user, po._id, commandInput(po, {
    expectedOn: '2026-12-18T08:00:00Z', reason: 'Đổi lịch giao',
  })), { statusCode: 400, message: 'PO không còn mở' });
  assert.equal(writes.mock.callCount(), 0);
});

test('UTC-PO-026 không mở lại PO đang OPEN', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  const writes = mockPoCommand(t, user, po);
  await assert.rejects(reopenPurchaseOrder(user, po._id, commandInput(po, { reason: 'Nhập lại' })), {
    statusCode: 400, message: 'PO không ở trạng thái đã đóng',
  });
  assert.equal(writes.mock.callCount(), 0);
});

test('UTC-PO-028 hủy PO OPEN chưa nhận và bỏ liên kết RR đang hiệu lực', async (t) => {
  const user = actor('ACCOUNTANT');
  const rr = replenishment(actor('SALES'), { workflowStatus: 'APPROVED' });
  const po = purchaseOrder({ replenishmentRequestId: rr._id });
  po.items[0].requestItemId = rr.items[0]._id;
  const writes = mockPoCommand(t, user, po);
  mockReceiving(t, po, '0');
  read(t, ReplenishmentRequest, 'findById', rr);
  t.mock.method(ReplenishmentRequest, 'updateOne', async () => ({ matchedCount: 1 }));
  const unlink = t.mock.method(PurchaseOrder, 'updateOne', async () => ({ matchedCount: 1 }));

  const result = await cancelPurchaseOrder(user, po._id, commandInput(po, { reason: 'Đổi NCC' }));
  assert.equal(result.workflowStatus, 'CANCELLED');
  assert.equal(writes.mock.calls[0].arguments[1].$set.cancelReason, 'Đổi NCC');
  assert.equal(unlink.mock.callCount(), 1);
  const [filter, update] = unlink.mock.calls[0].arguments;
  assert.deepEqual(filter, { _id: po._id, version: result.version });
  assert.deepEqual(update, { $unset: { replenishmentRequestId: 1 } });
});

test('UTC-PO-030 không hủy PO PARTIAL đã nhận một phần', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder({ workflowStatus: 'PARTIAL' });
  const writes = mockPoCommand(t, user, po);
  await assert.rejects(cancelPurchaseOrder(user, po._id, commandInput(po, { reason: 'Đổi NCC' })), {
    statusCode: 400, message: 'Chỉ hủy PO nháp hoặc PO đã phát hành chưa nhận hàng',
  });
  assert.equal(writes.mock.callCount(), 0);
});

test('UT-MTD-PO-26 chặn hủy PO đang mở có phiếu nhập nháp cũ, dù không có hồ sơ hàng đến', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  const writes = mockPoCommand(t, user, po);
  read(t, GoodsArrival, 'exists', null);
  const receipt = { _id: id(), header: { purchaseOrderId: po._id }, workflowStatus: 'DRAFT' };
  const lookup = t.mock.method(PurchaseReceipt, 'exists', (filter) => query(
    filter['header.purchaseOrderId'] === receipt.header.purchaseOrderId ? { _id: receipt._id } : null,
  ));
  const unlink = t.mock.method(PurchaseOrder, 'updateOne', async () => ({ matchedCount: 1 }));

  await assert.rejects(cancelPurchaseOrder(user, po._id, commandInput(po, { reason: 'Đổi NCC' })), {
    statusCode: 400, message: 'PO đã có chứng từ nhận hàng liên kết',
  });
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(unlink.mock.callCount(), 0);
  assert.equal(po.workflowStatus, 'OPEN');
  assert.equal(receipt.workflowStatus, 'DRAFT');
});

test('UT-MTD-PO-27 thu hồi đơn đang mở khi hồ sơ nhận hàng liên kết đã hủy', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  po.header.issuedAt = new Date('2026-12-11T05:00:00Z');
  const writes = mockPoCommand(t, user, po);
  mockReceiving(t, po, '0');
  const arrival = { _id: id(), workflowStatus: 'CANCELLED' };
  const lookup = t.mock.method(GoodsArrival, 'exists', (filter) => query(
    filter.workflowStatus?.$ne === arrival.workflowStatus ? null : { _id: arrival._id },
  ));

  const result = await returnPurchaseOrderToDraft(user, po._id, commandInput(po, { reason: 'Đổi số lượng đặt' }));
  assert.deepEqual([result.id, result.workflowStatus, result.version], [po.id, 'DRAFT', 2]);
  assert.deepEqual(lookup.mock.calls[0].arguments[0].workflowStatus, { $ne: 'CANCELLED' });
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(writes.mock.calls[0].arguments[1].$set.header.issuedAt, undefined);
});

test('UT-MTD-PO-28 chặn thu hồi đơn khi vẫn có hồ sơ nhận hàng chưa hủy', async (t) => {
  const user = actor('ACCOUNTANT');
  const po = purchaseOrder();
  const writes = mockPoCommand(t, user, po);
  read(t, GoodsArrival, 'exists', { _id: id() });

  await assert.rejects(returnPurchaseOrderToDraft(user, po._id, commandInput(po, { reason: 'Đổi số lượng đặt' })), {
    statusCode: 400, message: 'PO còn chứng từ nhận hàng chưa hủy',
  });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(po.workflowStatus, 'OPEN');
});

test('PO đặt theo Hộp trả receivedDisplay và draftDisplay tách Hộp + Viên theo quy cách từng lô', async (t) => {
  // 1. Nhận lẻ cùng quy cách (4 Viên/Hộp) + có phiếu nháp lẻ
  const cartonPo = purchaseOrder({
    workflowStatus: 'PARTIAL',
    items: [{
      _id: id(), lineNo: 1, lineKind: 'STANDARD', productId: product._id, productNameSnapshot: product.name,
      enteredUnit: 'Hộp', enteredQty: '10', baseUnitsPerUnit: '4', qtyBase: '40', baseUnitSnapshot: 'Viên',
      packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' },
      priceUnit: 'Viên', priceUnitsPerBase: '1', unitPurchasePrice: '1000', lineAmount: '40000',
    }],
  });
  const lineId = cartonPo.items[0]._id;
  const mockReceipts = (rows) => read(t, PurchaseReceipt, 'find', rows);

  let receiptMock = mockReceipts([
    {
      workflowStatus: 'POSTED',
      items: [{ purchaseOrderItemId: lineId, qtyBase: '5', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } }],
    },
    {
      workflowStatus: 'DRAFT',
      items: [{ purchaseOrderItemId: lineId, qtyBase: '6', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } }],
    },
  ]);
  let [q] = await purchaseOrderQuantities(cartonPo);
  assert.equal(q.countsCartons, true);
  assert.equal(q.quantityUnit, 'Hộp');
  assert.equal(q.orderedQtyBase, '10');
  assert.equal(q.receivedQtyBase, '1.25');
  assert.equal(q.openDraftCommitmentQtyBase, '1.5');
  assert.equal(q.outstandingQtyBase, '8.75');
  assert.deepEqual(q.receivedDisplay, { cartons: '1', looseBase: '1' });
  assert.deepEqual(q.draftDisplay, { cartons: '1', looseBase: '2' });

  // 2. Nhận lẻ nhiều lô khác quy cách (6 Viên/Hộp + 4 Viên/Hộp)
  receiptMock.mock.restore();
  receiptMock = mockReceipts([
    {
      workflowStatus: 'POSTED',
      items: [{ purchaseOrderItemId: lineId, qtyBase: '3', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '6' } }],
    },
    {
      workflowStatus: 'POSTED',
      items: [{ purchaseOrderItemId: lineId, qtyBase: '5', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '4' } }],
    },
  ]);
  [q] = await purchaseOrderQuantities(cartonPo);
  assert.equal(q.receivedQtyBase, '1.75');
  assert.equal(q.outstandingQtyBase, '8.25');
  assert.deepEqual(q.receivedDisplay, { cartons: '1', looseBase: '4' });

  // 3. Nhận nguyên hộp khác quy cách (10/12/2026)
  receiptMock.mock.restore();
  receiptMock = mockReceipts([
    {
      workflowStatus: 'POSTED',
      items: [{ purchaseOrderItemId: lineId, qtyBase: '60', packagingSnapshot: { packageUnit: 'Hộp', baseUnitsPerPackage: '6' } }],
    },
  ]);
  [q] = await purchaseOrderQuantities(cartonPo);
  assert.equal(q.receivedQtyBase, '10');
  assert.equal(q.outstandingQtyBase, '0');
  assert.deepEqual(q.receivedDisplay, { cartons: '10', looseBase: '0' });

  // 4. Dòng đặt theo Viên (không đếm hộp)
  receiptMock.mock.restore();
  const basePo = purchaseOrder({ workflowStatus: 'PARTIAL' });
  mockReceipts([
    {
      workflowStatus: 'POSTED',
      items: [{ purchaseOrderItemId: basePo.items[0]._id, qtyBase: '5' }],
    },
  ]);
  [q] = await purchaseOrderQuantities(basePo);
  assert.equal(q.countsCartons, false);
  assert.equal(q.receivedDisplay, undefined);
  assert.equal(q.draftDisplay, undefined);
});
