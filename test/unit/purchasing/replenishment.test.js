import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApprovalHistory, AuditLog, Product, ProductBatch, PurchaseOrder, PurchaseReceipt,
  ReplenishmentRequest, Uom, User, Warehouse, WarehouseLocation,
} from '../../../src/models/runtime.js';
import { canReadReplenishment } from '../../../src/modules/replenishments/replenishment.access.js';
import {
  cancelReplenishment, createReplenishment, reviewReplenishment,
  submitReplenishment, updateReplenishment,
} from '../../../src/modules/replenishments/replenishment.commands.js';
import { listReplenishmentsSchema, reviewReplenishmentSchema } from '../../../src/modules/replenishments/replenishment.validation.js';
import { getReplenishment } from '../../../src/modules/replenishments/replenishment.service.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, id, mockPieceCatalogue, product, purchaseOrder, replenishment, warehouse } from '../../helpers/unit-purchasing.js';
import { packagingSnapshot } from '../../helpers/unit-stock.js';

const warehouseId = '64b000000000000000000001';
const requesterId = '64b000000000000000000002';
const lineId = '64b000000000000000000003';
const request = { createdBy: requesterId, header: { warehouseId } };
const requester = { _id: requesterId, isActive: true, roleId: { code: 'SALES' }, warehouseIds: [warehouseId] };

test('UT-MTD-RR-01 canReadReplenishment cho Sales đọc RR do mình lập tại kho được giao', () => {
  assert.equal(canReadReplenishment(requester, request), true);
});

test('UT-MTD-RR-02 canReadReplenishment từ chối RR của người khác dù cùng kho', () => {
  const colleague = { ...requester, _id: '64b000000000000000000004' };
  assert.equal(canReadReplenishment(colleague, request), false);
});

test('UT-MTD-RR-03 canReadReplenishment từ chối RR do mình lập sau khi mất quyền vào kho', () => {
  assert.equal(canReadReplenishment({ ...requester, warehouseIds: [] }, request), false);
});

const review = {
  params: { id: 'RR-KHOTEST-261211-000001' },
  query: {},
  body: { expectedVersion: 1, operationKey: 'review-rr-1', decision: 'APPROVE', reason: 'Đủ căn cứ' },
};

test('UT-MTD-RR-14 reviewReplenishmentSchema giữ lượng duyệt hợp lệ trên dòng', () => {
  const body = { ...review.body, lines: [{ lineId, approvedQtyBase: '10' }] };
  assert.equal(reviewReplenishmentSchema.parse({ ...review, body }).body.lines[0].approvedQtyBase, '10');
});

test('UT-MTD-RR-15 reviewReplenishmentSchema chỉ rõ dòng thiếu lượng duyệt', () => {
  const body = { ...review.body, lines: [{ lineId }] };
  const result = reviewReplenishmentSchema.safeParse({ ...review, body });
  assert.equal(result.success, false);
  assert.deepEqual(result.error.issues.map(({ path }) => path), [['body', 'lines', 0, 'approvedQtyBase']]);
});

test('UT-MTD-RR-04 giới hạn trang RR là 100', () => {
  assert.equal(listReplenishmentsSchema.parse({ query: { limit: '100' } }).query.limit, 100);
  const tooLarge = listReplenishmentsSchema.safeParse({ query: { limit: '101' } });
  assert.equal(tooLarge.success, false);
  assert.deepEqual(tooLarge.error.issues[0].path, ['query', 'limit']);
});

test('UT-MTD-RR-05 chi tiết RR đánh dấu PO liên quan không có quyền mở', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user);
  doc.items[0].packagingSnapshot = packagingSnapshot;
  const po = purchaseOrder({ replenishmentRequestId: doc._id });
  po.items[0].requestItemId = doc.items[0]._id;
  mockTransaction(t);
  read(t, ReplenishmentRequest, 'findById', doc);
  read(t, Warehouse, 'findById', warehouse);
  read(t, PurchaseOrder, 'find', [po]);
  read(t, User, 'find', [user]);
  read(t, Product, 'find', [product]);
  read(t, Uom, 'distinct', ['BOX']);
  for (const Model of [ApprovalHistory, AuditLog, PurchaseReceipt, Uom, ProductBatch]) read(t, Model, 'find', []);
  const detail = await getReplenishment(user, doc._id);
  assert.equal(detail.id, doc._id);
  assert.deepEqual(detail.purchaseOrders, [{
    id: po._id, _id: po._id, documentNo: po.documentNo, workflowStatus: po.workflowStatus, access: 'UNAVAILABLE',
  }]);
  assert.equal(detail.purchaseLineLinks[0].purchaseOrder.access, 'UNAVAILABLE');
  assert.equal(detail.purchaseLineLinks[0].purchaseOrder.unitPurchasePrice, undefined);
});

function rrInput(overrides = {}) {
  return {
    warehouseId: String(warehouse._id), neededOn: '2026-12-11', triggerReason: 'Bổ sung hàng',
    action: 'SAVE_DRAFT', creationKey: 'rr-create-test',
    lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '10', source: { triggerType: 'MANUAL_OTHER' } }],
    ...overrides,
  };
}

function mockEmptySupply(t) {
  mockPieceCatalogue(t);
  for (const Model of [Warehouse, WarehouseLocation, ProductBatch, ReplenishmentRequest, PurchaseOrder, PurchaseReceipt]) {
    read(t, Model, 'find', []);
  }
  read(t, Product, 'findOne', product);
  read(t, Product, 'findById', product);
  read(t, Warehouse, 'findOne', warehouse);
  read(t, Warehouse, 'exists', { _id: warehouse._id });
}

function mockCreate(t, user) {
  mockCommand(t, user);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  mockEmptySupply(t);
  mockDocumentNumbers(t, warehouse, [ReplenishmentRequest]);
  return captureSaves(t, ReplenishmentRequest);
}

function mockExisting(t, user, doc) {
  mockCommand(t, user);
  read(t, ReplenishmentRequest, 'findById', doc);
  return captureVersionWrites(t, ReplenishmentRequest);
}

function reviewInput(doc, overrides = {}) {
  return {
    expectedVersion: doc.version, operationKey: 'rr-review-test', reason: 'Đủ căn cứ', decision: 'APPROVE',
    lines: [{ lineId: String(doc.items[0]._id), approvedQtyBase: '10' }], ...overrides,
  };
}

test('UT-MTD-RR-06 tạo RR nháp v1 đúng kho và lượng', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  const result = await createReplenishment(user, rrInput());
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 1);
  assert.equal(saves.length, 1);
  assert.equal(String(saves[0].header.warehouseId), String(warehouse._id));
  assert.equal(String(saves[0].items[0].productId), String(product._id));
  assert.equal(String(saves[0].items[0].qtyBase), '10');
});

test('UT-MTD-RR-07 tạo và gửi RR lưu snapshot duyệt', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  const result = await createReplenishment(user, rrInput({ action: 'SUBMIT' }));
  assert.equal(result.workflowStatus, 'SUBMITTED');
  const [submission] = saves[0].submissions;
  assert.equal(submission.documentVersion, 1);
  assert.equal(submission.warehouseCodeSnapshot, warehouse.code);
  assert.equal(submission.lines[0].productSkuSnapshot, product.sku);
  assert.equal(String(submission.lines[0].qtyBase), '10');
});

test('UT-MTD-RR-09 chấp nhận ngày cần hôm nay và chặn hôm qua', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  await assert.rejects(createReplenishment(user, rrInput({ neededOn: '2026-12-10' })), {
    statusCode: 400, message: 'Ngày cần hàng không được trước hôm nay',
  });
  assert.equal(saves.length, 0);
  const result = await createReplenishment(user, rrInput());
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(saves[0].header.neededOn.toISOString(), '2026-12-10T17:00:00.000Z');
});

test('UT-MTD-RR-10 / UT-MTD-RR-12 chỉ sửa nháp đúng phiên bản, giữ ID dòng', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'DRAFT', version: 2 });
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  read(t, PurchaseOrder, 'findOne', null);
  const line = String(doc.items[0]._id);
  const { warehouseId, neededOn, triggerReason, lines } = rrInput();
  const update = { warehouseId, neededOn, triggerReason, lines: [{ ...lines[0], id: line, enteredQty: '12' }], operationKey: 'rr-edit' };
  await assert.rejects(updateReplenishment(user, doc._id, { ...update, expectedVersion: 1 }), { statusCode: 409 });
  assert.equal(writes.mock.callCount(), 0);
  const result = await updateReplenishment(user, doc._id, { ...update, expectedVersion: 2 });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 3);
  const [{ version }, { $set }] = writes.mock.calls[0].arguments;
  assert.equal(version, 2);
  assert.equal(String($set.items[0]._id), line);
  assert.equal(String($set.items[0].qtyBase), '12');
});

test('UT-MTD-RR-11 không sửa RR đã duyệt có PO', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'APPROVED' });
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'findOne', { documentNo: 'ĐMH-KTEST-261211-000001' });
  await assert.rejects(updateReplenishment(user, doc._id, { ...rrInput(), expectedVersion: 1 }), { statusCode: 400 });
  assert.equal(writes.mock.callCount(), 0);
});

test('UT-MTD-RR-13 người lập gửi nháp, lưu snapshot của phiên bản mới', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'DRAFT', version: 2 });
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, Warehouse, 'findById', warehouse);
  const result = await submitReplenishment(user, doc._id, { operationKey: 'rr-submit', expectedVersion: 2 });
  assert.equal(result.workflowStatus, 'SUBMITTED');
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal($set.submissions[0].documentVersion, 3);
  assert.equal(String($set.submissions[0].lines[0].qtyBase), '10');
});

function mockReview(t, reviewer, doc) {
  const writes = mockExisting(t, reviewer, doc);
  read(t, Product, 'find', [product]);
  read(t, Uom, 'find', [{ code: 'PIECE' }]);
  return { writes, decisions: captureSaves(t, ApprovalHistory) };
}

test('UT-MTD-RR-16 duyệt đủ lượng và ghi lịch sử cho đúng phiên bản', async (t) => {
  const reviewer = actor('OWNER');
  const doc = replenishment(actor('SALES'));
  const { writes, decisions } = mockReview(t, reviewer, doc);
  const result = await reviewReplenishment(reviewer, doc._id, reviewInput(doc));
  assert.equal(result.workflowStatus, 'APPROVED');
  assert.equal(result.version, 2);
  assert.equal(decisions[0].subjectRevision, 1);
  assert.equal(String(decisions[0].decidedBy), String(reviewer._id));
  assert.equal(String(decisions[0].itemDecisions[0].approvedQtyBase), '10');
  assert.equal(writes.mock.calls[0].arguments[1].$set.header.approvedRevision, 1);
});

test('UT-MTD-RR-17 không tự duyệt RR', async (t) => {
  const reviewer = actor('OWNER');
  const doc = replenishment(reviewer);
  const { writes, decisions } = mockReview(t, reviewer, doc);
  await assert.rejects(reviewReplenishment(reviewer, doc._id, reviewInput(doc)), {
    statusCode: 403, message: 'Người duyệt phải khác người lập',
  });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(decisions.length, 0);
});

for (const quantity of ['9', '11']) {
  test(`UT-MTD-RR-18 không duyệt ${quantity} viên khi đề nghị 10`, async (t) => {
    const reviewer = actor('OWNER');
    const doc = replenishment(actor('SALES'));
    const { writes, decisions } = mockReview(t, reviewer, doc);
    const input = reviewInput(doc, { lines: [{ lineId: String(doc.items[0]._id), approvedQtyBase: quantity }] });
    await assert.rejects(reviewReplenishment(reviewer, doc._id, input), {
      statusCode: 400, message: /Lượng duyệt phải bằng lượng đề nghị/,
    });
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(decisions.length, 0);
  });
}

for (const [caseId, decision, status] of [['RR-19', 'REVISE', 'DRAFT'], ['RR-20', 'REJECT', 'REJECTED']]) {
  test(`UT-MTD-${caseId} ${decision} chuyển RR sang ${status}`, async (t) => {
    const reviewer = actor('OWNER');
    const doc = replenishment(actor('SALES'));
    const { decisions } = mockReview(t, reviewer, doc);
    const result = await reviewReplenishment(reviewer, doc._id, reviewInput(doc, { decision, lines: [] }));
    assert.equal(result.workflowStatus, status);
    assert.equal(decisions[0].decision, decision);
    assert.equal(decisions[0].reason, 'Đủ căn cứ');
  });
}

test('UT-MTD-RR-21 người lập được rút RR chưa có PO', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user);
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'exists', null);
  const result = await cancelReplenishment(user, doc._id, { expectedVersion: 1, operationKey: 'rr-cancel', reason: 'Không còn nhu cầu' });
  assert.equal(result.workflowStatus, 'CANCELLED');
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal($set.cancelReason, 'Không còn nhu cầu');
  assert.equal(String($set.cancelledBy), String(user._id));
});

test('UT-MTD-RR-22 Owner không hủy RR đã duyệt có PO', async (t) => {
  const user = actor('OWNER');
  const doc = replenishment(actor('SALES'), { workflowStatus: 'APPROVED' });
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'exists', { _id: 'ĐMH-KTEST-261211-000001' });
  await assert.rejects(cancelReplenishment(user, doc._id, { expectedVersion: 1, operationKey: 'rr-cancel', reason: 'Không còn nhu cầu' }), { statusCode: 400 });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(doc.workflowStatus, 'APPROVED');
});
