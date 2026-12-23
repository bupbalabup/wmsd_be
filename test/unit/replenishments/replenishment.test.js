import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApprovalHistory, AuditLog, CustomerRequest, InventoryBalance, Notification, OperationRecord, Product, ProductBatch,
  PurchaseOrder, PurchaseReceipt, ReplenishmentRequest, Role, SalesGoodsIssue, StockHoldingPoint, StockReservation,
  StocktakeLocationLock, TransferOrder, User, Warehouse, WarehouseLocation,
} from '../../../src/models/runtime.js';
import { canReadReplenishment, replenishmentScope } from '../../../src/modules/replenishments/replenishment.access.js';
import {
  cancelReplenishment, createReplenishment, reviewReplenishment,
  submitReplenishment, updateReplenishment,
} from '../../../src/modules/replenishments/replenishment.commands.js';
import { availableStocks, evaluateLines, suggestLines } from '../../../src/modules/replenishments/replenishment.evaluation.js';
import { listReplenishmentsSchema, reviewReplenishmentSchema } from '../../../src/modules/replenishments/replenishment.validation.js';
import { getReplenishment, listReplenishments } from '../../../src/modules/replenishments/replenishment.service.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, purchaseOrder, replenishment, warehouse } from '../../helpers/unit-purchasing.js';
import { packagingSnapshot } from '../../helpers/unit-stock.js';

const warehouseId = '64b000000000000000000001';
const requesterId = '64b000000000000000000002';
const lineId = '64b000000000000000000003';
const request = { createdBy: requesterId, workflowStatus: 'DRAFT', header: { warehouseId } };
const requester = { _id: requesterId, isActive: true, roleId: { code: 'SALES' }, warehouseIds: [warehouseId] };

test('UT-MTD-RR-01 canReadReplenishment cho Sales đọc RR do mình lập tại kho được giao', () => {
  assert.equal(canReadReplenishment(requester, request), true);
});

test('UT-MTD-RR-02 canReadReplenishment cho Sales có quyền cập nhật đọc RR cùng kho ở mọi trạng thái, chặn khác kho và tài khoản chỉ đọc', () => {
  const colleague = { ...requester, _id: '64b000000000000000000004' };
  for (const workflowStatus of ['DRAFT', 'SUBMITTED', 'APPROVED', 'CLOSED', 'REJECTED', 'CANCELLED']) {
    assert.equal(canReadReplenishment(colleague, { ...request, workflowStatus }), true, workflowStatus);
  }
  const otherWarehouse = { ...colleague, warehouseIds: ['64b000000000000000000099'] };
  assert.equal(canReadReplenishment(otherWarehouse, request), false);
  const accountant = { _id: '64b000000000000000000008', isActive: true, roleId: { code: 'ACCOUNTANT' }, warehouseIds: [warehouseId] };
  assert.equal(canReadReplenishment(accountant, request), false);
  assert.equal(canReadReplenishment(accountant, { ...request, header: { ...request.header, submittedAt: new Date('2026-12-19T02:00:00Z') } }), true);
});

test('UT-MTD-RR-03 canReadReplenishment từ chối RR do mình lập sau khi mất quyền vào kho', () => {
  assert.equal(canReadReplenishment({ ...requester, warehouseIds: [] }, request), false);
});

test('UT-MTD-RR-03B canReadReplenishment ẩn RR nháp chưa gửi với Store Owner, hiện sau khi gửi duyệt', () => {
  const owner = { _id: '64b000000000000000000009', isActive: true, roleId: { code: 'OWNER' }, warehouseIds: [] };
  assert.equal(canReadReplenishment(owner, request), false);
  assert.equal(canReadReplenishment(owner, { ...request, header: { ...request.header, submittedAt: new Date('2026-12-19T02:00:00Z') } }), true);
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
  for (const Model of [ApprovalHistory, AuditLog, PurchaseReceipt, ProductBatch]) read(t, Model, 'find', []);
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
    lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '10', source: { triggerType: 'MANUAL_OTHER' } }],
    ...overrides,
  };
}

function mockEmptySupply(t, { requests = [], currentProduct = product, activeWarehouse = warehouse } = {}) {
  for (const Model of [
    Warehouse, WarehouseLocation, ProductBatch, ReplenishmentRequest, PurchaseOrder, PurchaseReceipt, CustomerRequest,
  ]) {
    read(t, Model, 'find', Model === ReplenishmentRequest ? requests : []);
  }
  read(t, CustomerRequest, 'distinct', []);
  read(t, Product, 'findOne', currentProduct);
  read(t, Product, 'findById', currentProduct);
  read(t, Warehouse, 'findOne', activeWarehouse);
  read(t, Warehouse, 'exists', { _id: warehouse._id });
}

function mockRequestCommand(t, user) {
  mockCommand(t, user);
  read(t, Role, 'findOne', { _id: id(), code: 'OWNER', isActive: true });
  read(t, User, 'find', [actor('OWNER')]);
  captureSaves(t, Notification);
}

function mockCreate(t, user, supply) {
  mockRequestCommand(t, user);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  mockEmptySupply(t, supply);
  mockDocumentNumbers(t, warehouse, [ReplenishmentRequest]);
  return captureSaves(t, ReplenishmentRequest);
}

function mockExisting(t, user, doc) {
  mockRequestCommand(t, user);
  read(t, ReplenishmentRequest, 'findById', doc);
  return captureVersionWrites(t, ReplenishmentRequest);
}

function reviewInput(doc, overrides = {}) {
  return {
    expectedVersion: doc.version, operationKey: 'rr-review-test', reason: 'Đủ căn cứ', decision: 'APPROVE',
    lines: [{ lineId: String(doc.items[0]._id), approvedQtyBase: '10' }], ...overrides,
  };
}

test('UTC-RR-001 / UT-MTD-RR-06 tạo RR nháp v1 đúng kho và lượng', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  const result = await createReplenishment(user, rrInput());
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 1);
  assert.equal(saves.length, 1);
  assert.equal(Notification.prototype.save.mock.callCount(), 0);
  assert.equal(String(saves[0].header.warehouseId), String(warehouse._id));
  assert.equal(String(saves[0].items[0].productId), String(product._id));
  assert.equal(String(saves[0].items[0].qtyBase), '10');
});

test('UTC-RR-002 / UT-MTD-RR-07 tạo và gửi RR lưu snapshot duyệt', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  const result = await createReplenishment(user, rrInput({ action: 'SUBMIT' }));
  assert.equal(result.workflowStatus, 'SUBMITTED');
  assert.equal(Notification.prototype.save.mock.callCount(), 1);
  const notice = Notification.prototype.save.mock.calls[0].this;
  assert.equal(notice.emailDelivery.status, 'SKIPPED');
  assert.equal(String(notice.sourceId), result.id);
  assert.equal(notice.sourceVersion, result.version);
  assert.match(notice.title, /chờ duyệt/);
  const [submission] = saves[0].submissions;
  assert.equal(submission.documentVersion, 1);
  assert.equal(submission.warehouseCodeSnapshot, warehouse.code);
  assert.equal(submission.lines[0].productSkuSnapshot, product.sku);
  assert.equal(String(submission.lines[0].qtyBase), '10');
});

test('UTC-RR-003 / UT-MTD-RR-09 chấp nhận ngày cần hôm nay và chặn hôm qua', async (t) => {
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

test('UTC-RR-012 / UT-MTD-RR-10 / UT-MTD-RR-12 chỉ sửa nháp đúng phiên bản, giữ ID dòng', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'DRAFT', version: 2 });
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  read(t, PurchaseOrder, 'findOne', null);
  const line = String(doc.items[0]._id);
  const { warehouseId, neededOn, triggerReason, lines } = rrInput();
  const update = { warehouseId, neededOn, triggerReason, lines: [{ ...lines[0], id: line, enteredQty: '12' }], operationKey: 'rr-edit' };
  await assert.rejects(updateReplenishment(user, doc._id, { ...update, expectedVersion: 1 }), {
    statusCode: 409, message: 'Chứng từ đã thay đổi, hãy tải lại', details: { currentVersion: 2 },
  });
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

test('UTC-RR-014 / UT-MTD-RR-13 người lập gửi nháp, lưu snapshot của phiên bản mới', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'DRAFT' });
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, Warehouse, 'findById', warehouse);
  const result = await submitReplenishment(user, doc._id, { operationKey: 'rr-submit', expectedVersion: 1 });
  assert.equal(result.workflowStatus, 'SUBMITTED');
  assert.equal(result.version, 2);
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.header.submittedBy), String(user._id));
  assert.equal($set.submissions[0].documentVersion, 2);
  assert.equal(String($set.submissions[0].lines[0].qtyBase), '10');
});

function mockReview(t, reviewer, doc) {
  const writes = mockExisting(t, reviewer, doc);
  read(t, Product, 'find', [product]);
  read(t, User, 'findOne', { ...actor('SALES'), _id: doc.createdBy });
  return { writes, decisions: captureSaves(t, ApprovalHistory) };
}

test('UTC-RR-017 / UT-MTD-RR-16 duyệt đủ lượng và ghi lịch sử cho đúng phiên bản', async (t) => {
  const reviewer = actor('OWNER');
  const doc = replenishment(actor('SALES'), { version: 2 });
  const { writes, decisions } = mockReview(t, reviewer, doc);
  const result = await reviewReplenishment(reviewer, doc._id, reviewInput(doc));
  assert.equal(result.workflowStatus, 'APPROVED');
  assert.equal(result.version, 3);
  const notice = Notification.prototype.save.mock.calls[0].this;
  assert.equal(String(notice.recipientId), String(doc.header.submittedBy));
  assert.equal(notice.emailDelivery.status, 'SKIPPED');
  assert.match(notice.title, /đã được duyệt/);
  assert.equal(decisions[0].subjectRevision, 2);
  assert.equal(String(decisions[0].decidedBy), String(reviewer._id));
  assert.equal(String(decisions[0].itemDecisions[0].approvedQtyBase), '10');
  const { header } = writes.mock.calls[0].arguments[1].$set;
  assert.equal(header.approvedRevision, 2);
  assert.equal(String(header.latestDecisionId), result.decisionId);
  assert.equal(String(decisions[0]._id), result.decisionId);
});

test('UTC-RR-020 / UT-MTD-RR-17 không tự duyệt RR', async (t) => {
  const reviewer = actor('OWNER');
  const doc = replenishment(reviewer);
  const { writes, decisions } = mockReview(t, reviewer, doc);
  await assert.rejects(reviewReplenishment(reviewer, doc._id, reviewInput(doc)), {
    statusCode: 403, message: 'Người duyệt phải khác người lập',
  });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(decisions.length, 0);
});

test('reviewReplenishment chặn người gửi tự duyệt và ghi đúng requestedBy theo người gửi thực tế', async (t) => {
  const creator = actor('SALES');
  const owner = actor('OWNER');
  const selfSubmitted = replenishment(creator);
  selfSubmitted.header.submittedBy = owner._id;
  const selfReview = mockReview(t, owner, selfSubmitted);
  await assert.rejects(reviewReplenishment(owner, selfSubmitted._id, reviewInput(selfSubmitted)), {
    statusCode: 403, message: 'Người duyệt phải khác người gửi duyệt',
  });
  assert.equal(selfReview.writes.mock.callCount(), 0);
  assert.equal(selfReview.decisions.length, 0);
});

test('reviewReplenishment ghi ApprovalHistory.requestedBy và gửi thông báo về người gửi (submittedBy)', async (t) => {
  const creator = actor('SALES');
  const submitter = actor('SALES');
  const owner = actor('OWNER');
  const doc = replenishment(creator, { version: 2 });
  doc.header.submittedBy = submitter._id;
  const writes = mockExisting(t, owner, doc);
  read(t, Product, 'find', [product]);
  read(t, User, 'findOne', { ...submitter });
  const decisions = captureSaves(t, ApprovalHistory);

  const result = await reviewReplenishment(owner, doc._id, reviewInput(doc));
  assert.equal(result.workflowStatus, 'APPROVED');
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(String(decisions[0].requestedBy), String(submitter._id));
  const notice = Notification.prototype.save.mock.calls[0].this;
  assert.equal(String(notice.recipientId), String(submitter._id));
});

for (const [caseId, quantity, reason] of [
  ['UTC-RR-018', '6', 'Giảm ngân sách'],
  ['UTC-RR-024', '11'],
  ['UTC-RR-025', '6'],
  ['UTC-RR-026', '0'],
]) {
  test(`${caseId} / UT-MTD-RR-18 không duyệt ${quantity} viên khi đề nghị 10`, async (t) => {
    const reviewer = actor('OWNER');
    const doc = replenishment(actor('SALES'));
    const { writes, decisions } = mockReview(t, reviewer, doc);
    const input = reviewInput(doc, {
      lines: [{ lineId: String(doc.items[0]._id), approvedQtyBase: quantity, ...(reason && { reason }) }],
    });
    await assert.rejects(reviewReplenishment(reviewer, doc._id, input), {
      statusCode: 400, message: /Lượng duyệt phải bằng lượng đề nghị/,
    });
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(decisions.length, 0);
  });
}

for (const [caseId, decision, status] of [['UT-MTD-RR-19', 'REVISE', 'DRAFT'], ['UTC-RR-019 / UT-MTD-RR-20', 'REJECT', 'REJECTED']]) {
  test(`${caseId} ${decision} chuyển RR sang ${status}`, async (t) => {
    const reviewer = actor('OWNER');
    const doc = replenishment(actor('SALES'));
    const { decisions } = mockReview(t, reviewer, doc);
    const result = await reviewReplenishment(reviewer, doc._id, reviewInput(doc, { decision, lines: [] }));
    assert.equal(result.workflowStatus, status);
    assert.equal(decisions[0].decision, decision);
    assert.equal(decisions[0].reason, 'Đủ căn cứ');
  });
}

for (const [caseId, status] of [
  ['UTC-RR-028', 'DRAFT'], ['UT-MTD-RR-21', 'SUBMITTED'],
]) {
  test(`${caseId} người lập được hủy RR ${status} chưa có PO`, async (t) => {
    const user = actor('SALES');
    const doc = replenishment(user, { workflowStatus: status });
    const writes = mockExisting(t, user, doc);
    read(t, PurchaseOrder, 'exists', null);
    const result = await cancelReplenishment(user, doc._id, { expectedVersion: 1, operationKey: 'rr-cancel', reason: 'Không còn nhu cầu' });
    assert.equal(result.workflowStatus, 'CANCELLED');
    const { $set } = writes.mock.calls[0].arguments[1];
    assert.equal($set.cancelReason, 'Không còn nhu cầu');
    assert.equal(String($set.cancelledBy), String(user._id));
  });
}

test('UTC-RR-031 / UT-MTD-RR-22 Owner không hủy RR đã duyệt có PO', async (t) => {
  const user = actor('OWNER');
  const doc = replenishment(actor('SALES'), { workflowStatus: 'APPROVED' });
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'exists', { _id: 'ĐMH-KTEST-261211-000001' });
  await assert.rejects(cancelReplenishment(user, doc._id, { expectedVersion: 1, operationKey: 'rr-cancel', reason: 'Không còn nhu cầu' }), {
    statusCode: 400, message: 'Yêu cầu đã có PO; xử lý theo luồng PO',
  });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(doc.workflowStatus, 'APPROVED');
});

test('UTC-RR-004 từ chối tạo RR khi kho được giao đã ngừng hoạt động', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user, { activeWarehouse: null });
  await assert.rejects(createReplenishment(user, rrInput()), { statusCode: 400, message: 'Kho không hợp lệ' });
  assert.deepEqual(Warehouse.findOne.mock.calls[0].arguments[0], { _id: String(warehouse._id), isActive: true });
  assert.equal(saves.length, 0);
});

test('UTC-RR-005 từ chối tạo RR khi Sales không được giao kho trên đơn', async (t) => {
  const user = actor('SALES', []);
  const saves = mockCreate(t, user);
  await assert.rejects(createReplenishment(user, rrInput()), { statusCode: 403, message: 'Bạn không được phân công kho này' });
  assert.equal(Warehouse.findOne.mock.callCount(), 0);
  assert.equal(saves.length, 0);
});

test('UTC-RR-006 từ chối số lượng 2,5 Hộp', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  const [line] = rrInput().lines;
  const input = rrInput({ lines: [{ ...line, enteredUnit: 'Hộp', enteredQty: '2.5' }] });
  await assert.rejects(createReplenishment(user, input), { statusCode: 400, message: 'Số hộp phải là số nguyên' });
  assert.equal(saves.length, 0);
});

test('UTC-RR-007 cảnh báo RR đang mở khi chưa xác nhận nhu cầu độc lập', async (t) => {
  const user = actor('SALES');
  const existing = replenishment(user);
  const saves = mockCreate(t, user, {
    requests: [existing],
    currentProduct: { ...product, stockThresholds: [{ warehouseId: warehouse._id, minimumQty: '5', targetQty: '15' }] },
  });
  await assert.rejects(createReplenishment(user, rrInput()), (error) => {
    assert.equal(error.statusCode, 409);
    assert.equal(error.code, 'ERR-RR-409-004');
    assert.equal(error.details.requiresReview, true);
    assert.deepEqual(error.details.latestEvaluations[0].warnings, ['OPEN_REQUEST']);
    assert.equal(error.details.latestEvaluations[0].warningRequired, true);
    assert.equal(error.details.invalidLines[0].lineNo, 1);
    return true;
  });
  assert.equal(saves.length, 0);
});

test('UTC-RR-008 tạo lại cùng creationKey trả kết quả cũ và từ chối nội dung khác', async (t) => {
  const user = actor('SALES');
  const saves = mockCreate(t, user);
  const operations = captureSaves(t, OperationRecord);
  t.mock.method(OperationRecord, 'findOne', () => query(operations[0] ?? null));
  t.mock.method(ReplenishmentRequest, 'findById', () => query(saves[0] ?? null));

  const input = rrInput({ creationKey: 'rr-replay' });
  const created = await createReplenishment(user, input);
  assert.deepEqual(await createReplenishment(user, input), { ...created, replayed: true });
  const [line] = input.lines;
  await assert.rejects(createReplenishment(user, { ...input, lines: [{ ...line, enteredQty: '20' }] }), {
    statusCode: 409, message: 'Operation key đã được dùng với nội dung khác',
  });
  assert.equal(operations.length, 1);
  assert.equal(saves.length, 1);
  assert.equal(String(saves[0].items[0].qtyBase), '10');
});

function editInput(doc, enteredQty = '15', overrides = {}) {
  const { warehouseId, neededOn, triggerReason, lines: [line] } = rrInput();
  return {
    warehouseId, neededOn, triggerReason, expectedVersion: doc.version, operationKey: 'rr-edit-report',
    lines: [{ ...line, id: String(doc.items[0]._id), enteredQty }],
    ...overrides,
  };
}

test('UTC-RR-009 sửa nháp giữ ID dòng L1 và bỏ dòng L2', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'DRAFT' });
  doc.items.push(baseLine('5', { lineNo: 2 }));
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, PurchaseOrder, 'findOne', null);
  const lineId = String(doc.items[0]._id);

  const result = await updateReplenishment(user, doc._id, editInput(doc));
  assert.deepEqual([result.workflowStatus, result.version], ['DRAFT', 2]);
  const { items } = writes.mock.calls[0].arguments[1].$set;
  assert.deepEqual(items.map((item) => [String(item._id), String(item.qtyBase)]), [[lineId, '15']]);
  // The history keeps the whole request before and after the edit.
  const { before, after } = AuditLog.prototype.save.mock.calls[0].this.changes.find(({ field }) => field === 'snapshot');
  assert.deepEqual([before.version, after.version], [1, 2]);
  assert.deepEqual(before.lines.map((row) => row.quantity), ['10', '5']);
  assert.deepEqual(after.lines.map((row) => [row.lineId, row.quantity]), [[lineId, '15']]);
});

test('UTC-RR-010 Sales đồng nghiệp cùng kho sửa được RR nháp của người khác và giữ nguyên createdBy', async (t) => {
  const creator = actor('SALES');
  const colleague = actor('SALES');
  const doc = replenishment(creator, { workflowStatus: 'DRAFT' });
  const writes = mockExisting(t, colleague, doc);
  mockEmptySupply(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
  read(t, PurchaseOrder, 'findOne', null);

  const result = await updateReplenishment(colleague, doc._id, editInput(doc));
  assert.deepEqual([result.workflowStatus, result.version], ['DRAFT', 2]);
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.createdBy), String(creator._id));
  assert.equal(String($set.updatedBy), String(colleague._id));
});

test('Sales khác kho không sửa được RR của đồng nghiệp', async (t) => {
  const creator = actor('SALES');
  const outsider = actor('SALES', [id()]);
  const doc = replenishment(creator, { workflowStatus: 'DRAFT' });
  const writes = mockExisting(t, outsider, doc);
  await assert.rejects(updateReplenishment(outsider, doc._id, editInput(doc)), {
    statusCode: 403,
  });
  assert.equal(writes.mock.callCount(), 0);
});

for (const status of ['REJECTED', 'CLOSED', 'CANCELLED']) {
  test(`Sales đồng nghiệp cùng kho không sửa được RR ở trạng thái ${status}`, async (t) => {
    const colleague = actor('SALES');
    const doc = replenishment(actor('SALES'), { workflowStatus: status });
    const writes = mockExisting(t, colleague, doc);
    await assert.rejects(updateReplenishment(colleague, doc._id, editInput(doc)), {
      statusCode: 400, message: 'Yêu cầu không còn được sửa',
    });
    assert.equal(writes.mock.callCount(), 0);
  });
}

test('Sales đồng nghiệp cùng kho gửi duyệt được RR nháp của người khác, giữ createdBy và ghi submittedBy', async (t) => {
  const creator = actor('SALES');
  const colleague = actor('SALES');
  const doc = replenishment(creator, { workflowStatus: 'DRAFT' });
  const writes = mockExisting(t, colleague, doc);
  mockEmptySupply(t);
  read(t, Warehouse, 'findById', warehouse);

  const result = await submitReplenishment(colleague, doc._id, { expectedVersion: 1, operationKey: 'rr-submit-colleague' });
  assert.deepEqual([result.workflowStatus, result.version], ['SUBMITTED', 2]);
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.createdBy), String(creator._id));
  assert.equal(String($set.header.submittedBy), String(colleague._id));
  assert.equal(String($set.submissions.at(-1).submittedBy), String(colleague._id));
});

for (const status of ['DRAFT', 'SUBMITTED']) {
  test(`Sales đồng nghiệp cùng kho rút/hủy được RR ${status} của người khác`, async (t) => {
    const creator = actor('SALES');
    const colleague = actor('SALES');
    const doc = replenishment(creator, { workflowStatus: status });
    const writes = mockExisting(t, colleague, doc);
    read(t, PurchaseOrder, 'exists', null);

    const result = await cancelReplenishment(colleague, doc._id, {
      expectedVersion: 1, operationKey: `rr-cancel-colleague-${status}`, reason: 'Không còn nhu cầu',
    });
    assert.equal(result.workflowStatus, 'CANCELLED');
    const { $set } = writes.mock.calls[0].arguments[1];
    assert.equal(String($set.createdBy), String(creator._id));
    assert.equal(String($set.cancelledBy), String(colleague._id));
  });
}

for (const status of ['REJECTED', 'CLOSED', 'CANCELLED']) {
  test(`Sales đồng nghiệp không rút/hủy được RR ở trạng thái ${status}`, async (t) => {
    const colleague = actor('SALES');
    const doc = replenishment(actor('SALES'), { workflowStatus: status });
    const writes = mockExisting(t, colleague, doc);
    await assert.rejects(cancelReplenishment(colleague, doc._id, {
      expectedVersion: 1, operationKey: `rr-cancel-terminal-${status}`, reason: 'Hủy nhầm',
    }), { statusCode: 400, message: 'Yêu cầu không thể rút/hủy ở trạng thái hiện tại' });
    assert.equal(writes.mock.callCount(), 0);
  });
}

test('UTC-RR-011 sửa RR đã gửi và lưu snapshot của phiên bản mới', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user);
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, PurchaseOrder, 'findOne', null);
  read(t, Warehouse, 'findById', warehouse);

  const result = await updateReplenishment(user, doc._id, editInput(doc));
  assert.deepEqual([result.workflowStatus, result.version], ['SUBMITTED', 2]);
  const { submissions } = writes.mock.calls[0].arguments[1].$set;
  assert.equal(submissions.at(-1).documentVersion, 2);
  assert.equal(String(submissions.at(-1).lines[0].qtyBase), '15');
});

test('UT-MTD-RR-23 sửa RR đã duyệt chưa có PO sẽ gửi lại và bỏ hiệu lực duyệt cũ', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'APPROVED', version: 2 });
  doc.header.approvedRevision = 1;
  doc.header.latestDecisionId = id();
  doc.items[0].approvedQtyBase = '10';
  const originalLineId = String(doc.items[0]._id);
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, PurchaseOrder, 'findOne', null);
  read(t, Warehouse, 'findById', warehouse);

  const result = await updateReplenishment(user, doc._id, editInput(doc, '12'));
  assert.deepEqual([result.id, result.workflowStatus, result.version], [doc.id, 'SUBMITTED', 3]);
  assert.equal(writes.mock.callCount(), 1);
  const [filter, { $set }] = writes.mock.calls[0].arguments;
  assert.equal(filter.version, 2);
  assert.equal($set.header.approvedRevision, undefined);
  assert.equal($set.header.latestDecisionId, undefined);
  assert.equal(String($set.items[0]._id), originalLineId);
  assert.equal($set.items[0].approvedQtyBase, undefined);
  assert.equal($set.submissions.at(-1).documentVersion, 3);
  assert.equal(String($set.submissions.at(-1).lines[0].qtyBase), '12');
});

test('sửa RR đã duyệt tạo thông báo in-app tiêu đề chi tiết cho Owner và giữ emailDelivery SKIPPED', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'APPROVED', version: 2 });
  doc.header.approvedRevision = 1;
  doc.header.latestDecisionId = id();
  doc.items[0].approvedQtyBase = '10';
  mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, PurchaseOrder, 'findOne', null);
  read(t, Warehouse, 'findById', warehouse);

  await updateReplenishment(user, doc._id, editInput(doc, '12'));
  assert.equal(Notification.prototype.save.mock.callCount(), 1);
  const notice = Notification.prototype.save.mock.calls[0].this;
  assert.equal(notice.title, 'Đề nghị đã duyệt được sửa, chờ duyệt lại');
  assert.equal(notice.emailDelivery.status, 'SKIPPED');
});

test('UT-MTD-RR-25 updateReplenishment gửi lại bản sửa sau khi Chủ cửa hàng yêu cầu chỉnh sửa', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { version: 2 });
  doc.workflowStatus = 'DRAFT';
  doc.header.latestDecisionId = id();
  const writes = mockExisting(t, user, doc);
  mockEmptySupply(t);
  read(t, PurchaseOrder, 'findOne', null);
  read(t, Warehouse, 'findById', warehouse);

  const result = await updateReplenishment(user, doc._id, editInput(doc, '12'));
  assert.deepEqual([result.workflowStatus, result.version], ['SUBMITTED', 3]);
  assert.equal(writes.mock.callCount(), 1);
  const [filter, { $set }] = writes.mock.calls[0].arguments;
  assert.equal(filter.version, 2);
  assert.equal($set.workflowStatus, 'SUBMITTED');
  assert.equal($set.header.approvedRevision, undefined);
  assert.equal(String($set.header.submittedBy), String(user._id));
  assert.equal($set.submissions.at(-1).documentVersion, 3);
  assert.equal(String($set.submissions.at(-1).lines[0].qtyBase), '12');
});

test('UTC-RR-013 kho trên RR đã cấp mã là bất biến', async (t) => {
  const alternateWarehouse = id();
  const user = actor('SALES', [warehouse._id, alternateWarehouse]);
  const doc = replenishment(user, { workflowStatus: 'DRAFT' });
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'findOne', null);
  await assert.rejects(updateReplenishment(user, doc._id, editInput(doc, '10', {
    warehouseId: String(alternateWarehouse),
  })), { statusCode: 400, message: /Không đổi kho sau khi đã cấp mã yêu cầu/ });
  assert.equal(writes.mock.callCount(), 0);
});

for (const [caseId, status, message] of [
  ['UTC-RR-015', 'DRAFT', 'Sản phẩm không hoạt động'],
  ['UTC-RR-016', 'SUBMITTED', 'Yêu cầu không thể gửi ở trạng thái hiện tại'],
]) {
  test(`${caseId} chặn gửi RR: ${message}`, async (t) => {
    const user = actor('SALES');
    const doc = replenishment(user, { workflowStatus: status });
    const writes = mockExisting(t, user, doc);
    mockEmptySupply(t, { currentProduct: { ...product, isActive: false } });
    await assert.rejects(submitReplenishment(user, doc._id, { expectedVersion: 1, operationKey: 'rr-submit' }), {
      statusCode: 400, message,
    });
    assert.equal(writes.mock.callCount(), 0);
  });
}

for (const [caseId, scenario, message] of [
  ['UTC-RR-021', 'DRAFT', 'Chỉ duyệt yêu cầu đã gửi'],
  ['UTC-RR-022', 'NO_REASON', 'Cần ghi căn cứ quyết định'],
  ['UTC-RR-023', 'MISSING_LINE', 'Phải xét tất cả dòng hàng'],
  ['UTC-RR-027', 'CARTON_MISMATCH', /Lượng duyệt phải bằng lượng đề nghị/],
]) {
  test(`${caseId} reviewReplenishment chặn ${scenario}`, async (t) => {
    const owner = actor('OWNER');
    const doc = replenishment(actor('SALES'));
    if (scenario === 'DRAFT') doc.workflowStatus = 'DRAFT';
    if (scenario === 'MISSING_LINE') doc.items.push(baseLine('5', { lineNo: 2 }));
    if (scenario === 'CARTON_MISMATCH') {
      doc.items[0].set({ enteredUnit: 'Hộp', enteredQty: '2', qtyBase: '8', baseUnitsPerUnit: '4' });
    }
    const { writes, decisions } = mockReview(t, owner, doc);
    const overrides = scenario === 'NO_REASON' ? { decision: 'REJECT', reason: ' ', lines: [] }
      : scenario === 'CARTON_MISMATCH' ? { lines: [{ lineId: String(doc.items[0]._id), approvedQtyBase: '6' }] } : {};
    await assert.rejects(reviewReplenishment(owner, doc._id, reviewInput(doc, overrides)), { statusCode: 400, message });
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(decisions.length, 0);
  });
}

test('UTC-RR-029 Owner hủy RR đã duyệt chưa có PO', async (t) => {
  const user = actor('OWNER');
  const doc = replenishment(actor('SALES'), { workflowStatus: 'APPROVED' });
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'exists', null);
  const reason = 'Không còn nhu cầu';
  const result = await cancelReplenishment(user, doc._id, { expectedVersion: 1, operationKey: 'rr-cancel', reason });
  assert.equal(result.workflowStatus, 'CANCELLED');
  assert.equal(writes.mock.calls[0].arguments[1].$set.cancelReason, reason);
});

test('UTC-RR-030 Sales không có quyền hủy RR đã duyệt dù là người lập', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'APPROVED' });
  const writes = mockExisting(t, user, doc);
  await assert.rejects(cancelReplenishment(user, doc._id, {
    expectedVersion: 1, operationKey: 'rr-cancel', reason: 'Không còn nhu cầu',
  }), { statusCode: 403 });
  assert.equal(writes.mock.callCount(), 0);
});

test('UTC-RR-032 từ chối hủy nháp khi lý do chỉ có khoảng trắng', async (t) => {
  const user = actor('SALES');
  const doc = replenishment(user, { workflowStatus: 'DRAFT' });
  const writes = mockExisting(t, user, doc);
  read(t, PurchaseOrder, 'exists', null);
  await assert.rejects(cancelReplenishment(user, doc._id, {
    expectedVersion: 1, operationKey: 'rr-cancel', reason: ' ',
  }), { statusCode: 400, message: 'Cần lý do rút/hủy yêu cầu' });
  assert.equal(writes.mock.callCount(), 0);
});

test('UTC-RR-033 danh sách RR lọc theo quyền trong cùng kho (Sales có update thấy chung)', async (t) => {
  const creator = actor('SALES');
  const colleague = actor('SALES');
  const first = replenishment(creator);
  const second = replenishment(colleague, {
    _id: 'YCBS-KTEST-261211-000002', documentNo: 'YCBS-KTEST-261211-000002',
  });
  mockTransaction(t);
  const aggregate = t.mock.method(ReplenishmentRequest, 'aggregate', async ([{ $match: filter }]) => {
    const items = [first, second].filter((row) => !filter.createdBy || String(row.createdBy) === String(filter.createdBy));
    return [{ items: items.map((row) => row.toObject()), total: [{ count: items.length }] }];
  });
  read(t, User, 'find', [creator, colleague]);
  read(t, Warehouse, 'find', [warehouse]);
  read(t, Product, 'find', [product]);
  read(t, ProductBatch, 'find', []);
  for (const [user, expected] of [
    [creator, [first.id, second.id]], [colleague, [first.id, second.id]],
    [actor('ACCOUNTANT'), [first.id, second.id]], [actor('OWNER'), [first.id, second.id]],
  ]) {
    const result = await listReplenishments(user, { page: 1, limit: 10 });
    assert.deepEqual(result.items.map((row) => row.id), expected);
    assert.equal(result.total, expected.length);
  }
  const filters = aggregate.mock.calls.map(({ arguments: [[{ $match }]] }) => $match);
  for (const filter of filters.slice(0, 3)) assert.deepEqual(filter['header.warehouseId'].$in.map(String), [String(warehouse._id)]);
  assert.equal(filters[0].createdBy, undefined);
  assert.equal(filters[1].createdBy, undefined);
  assert.equal(filters[2].createdBy, undefined);
  assert.ok(Array.isArray(filters[2].$or));
  assert.ok(Array.isArray(filters[3].$or));
  assert.equal(filters[3]['header.warehouseId'], undefined);
  assert.equal(replenishmentScope(creator).createdBy, undefined);
  assert.ok(Array.isArray(replenishmentScope(actor('ACCOUNTANT')).$or));
  assert.ok(Array.isArray(replenishmentScope(actor('OWNER')).$or));
});

function mockDetail(t, user, doc, purchaseOrders = []) {
  mockTransaction(t);
  read(t, ReplenishmentRequest, 'findById', doc);
  read(t, Warehouse, 'findById', warehouse);
  read(t, PurchaseOrder, 'find', purchaseOrders);
  read(t, User, 'find', [user]);
  read(t, Product, 'find', [product]);
  for (const Model of [ApprovalHistory, AuditLog, PurchaseReceipt, ProductBatch]) read(t, Model, 'find', []);
}

test('UTC-RR-034 xem chi tiết RR của người khác cùng kho trả cờ canEdit theo quyền, trạng thái và PO chặn sửa', async (t) => {
  const creator = actor('SALES');
  const colleague = actor('SALES');
  const accountant = actor('ACCOUNTANT');

  const submitted = replenishment(creator, { workflowStatus: 'SUBMITTED' });
  mockDetail(t, colleague, submitted);
  const submittedDetail = await getReplenishment(colleague, submitted._id);
  assert.equal(submittedDetail.id, submitted._id);
  assert.equal(submittedDetail.canEdit, true);

  const approvedBlocked = replenishment(creator, { workflowStatus: 'APPROVED' });
  const livePo = purchaseOrder({ replenishmentRequestId: approvedBlocked._id });
  livePo.items[0].requestItemId = approvedBlocked.items[0]._id;
  mockDetail(t, colleague, approvedBlocked, [livePo]);
  const blockedDetail = await getReplenishment(colleague, approvedBlocked._id);
  assert.equal(blockedDetail.canEdit, false);

  const approvedReopened = replenishment(creator, { workflowStatus: 'APPROVED' });
  const cancelledPo = purchaseOrder({ workflowStatus: 'CANCELLED', replenishmentRequestId: undefined });
  cancelledPo.items[0].requestItemId = approvedReopened.items[0]._id;
  mockDetail(t, colleague, approvedReopened, [cancelledPo]);
  const reopenedDetail = await getReplenishment(colleague, approvedReopened._id);
  assert.equal(reopenedDetail.canEdit, true);
  assert.equal(reopenedDetail.purchaseOrders[0].workflowStatus, 'CANCELLED');
  assert.equal(reopenedDetail.purchaseOrders[0].replenishmentRequestId, undefined);

  for (const status of ['REJECTED', 'CLOSED', 'CANCELLED']) {
    const terminal = replenishment(creator, { workflowStatus: status });
    mockDetail(t, colleague, terminal);
    const detail = await getReplenishment(colleague, terminal._id);
    assert.equal(detail.id, terminal._id);
    assert.equal(detail.canEdit, false);
  }

  mockDetail(t, accountant, submitted);
  const accountantDetail = await getReplenishment(accountant, submitted._id);
  assert.equal(accountantDetail.canEdit, false);
});

test('UT-MTD-RR-24 Thủ kho mặc định bị chặn đọc RR trước khi truy vấn chứng từ', async (t) => {
  const user = actor('WAREHOUSE');
  const doc = replenishment(user);
  mockTransaction(t);
  const list = t.mock.method(ReplenishmentRequest, 'aggregate', async () => []);
  const detail = read(t, ReplenishmentRequest, 'findById', doc);

  await assert.rejects(listReplenishments(user, { page: 1, limit: 10 }), { statusCode: 403 });
  await assert.rejects(getReplenishment(user, doc._id), { statusCode: 403 });
  assert.equal(list.mock.callCount(), 0);
  assert.equal(detail.mock.callCount(), 0);
});

function mockSupplyWithCommitments(
  t,
  { batches, balances, reservations = [], orders = [], thresholds = [], otherWarehouses = [] },
) {
  const locId = id();
  const pointId = id();
  const currentProduct = { ...product, stockThresholds: thresholds };
  const matchesId = (value, clause) => {
    if (!clause) return true;
    if (clause.$in) return clause.$in.some((item) => String(item) === String(value));
    return String(clause) === String(value);
  };
  mockTransaction(t);
  read(t, WarehouseLocation, 'find', [
    { _id: locId, warehouseId: warehouse._id, code: 'A1', name: 'Ô A1', locationType: 'STORAGE', isPickable: true },
  ]);
  t.mock.method(ProductBatch, 'find', (filter = {}) =>
    query(batches.filter((batch) => matchesId(batch._id, filter._id))));
  t.mock.method(ProductBatch, 'findOne', (filter = {}) =>
    query(batches.find((batch) => matchesId(batch._id, filter._id)) ?? null));
  read(t, StocktakeLocationLock, 'find', []);
  read(t, StockHoldingPoint, 'find', [{ _id: pointId, locationId: locId }]);
  t.mock.method(InventoryBalance, 'find', (filter = {}) =>
    query(balances.filter((balance) => matchesId(balance.batchId, filter.batchId))));
  read(t, StockReservation, 'find', reservations);
  read(t, TransferOrder, 'find', []);
  read(t, CustomerRequest, 'find', orders);
  read(t, CustomerRequest, 'distinct', orders.map((order) => order._id));
  read(t, SalesGoodsIssue, 'find', []);
  read(t, Warehouse, 'exists', { _id: warehouse._id });
  read(t, Warehouse, 'find', otherWarehouses);
  for (const Model of [ReplenishmentRequest, PurchaseOrder, PurchaseReceipt]) read(t, Model, 'find', []);
  read(t, Product, 'find', [currentProduct]);
  read(t, Product, 'findById', currentProduct);
  return { pointId };
}

function makeBatch(overrides = {}) {
  return {
    _id: id(), productId: product._id, identificationStatus: 'VERIFIED',
    manufacturerLot: `LOT-${String(id()).slice(-6)}`, piecesPerCarton: 10, createdAt: new Date('2026-12-01'),
    ...overrides,
  };
}

function makeBalance(batchId, pointId, quantityBase) {
  return {
    _id: id(), holdingPointId: pointId, batchId, quantityBase: String(quantityBase),
    qualityStatus: 'GOOD', ownerType: 'STORE',
  };
}

function makeCommittedOrder(qtyBase, workflowStatus = 'CONFIRMED') {
  return {
    _id: id(), documentNo: `CRQ-${String(id()).slice(-6)}`, workflowStatus, createdBy: id(), version: 1,
    items: [{ _id: id(), productId: product._id, productNameSnapshot: product.name, qtyBase: String(qtyBase), closedShortQtyBase: '0' }],
  };
}

test('UT-RR-CRQ-01 suggestLines trừ cam kết CustomerRequest CONFIRMED chưa khóa ô', async (t) => {
  const user = actor('SALES');
  const lot = makeBatch();
  const balance = makeBalance(lot._id, id(), '100');
  const { pointId } = mockSupplyWithCommitments(t, {
    batches: [lot],
    balances: [balance],
    orders: [makeCommittedOrder('80')],
    thresholds: [{ warehouseId: warehouse._id, minimumQty: '50', targetQty: '70' }],
  });
  balance.holdingPointId = pointId;

  const [suggestion] = await suggestLines(user, {
    warehouseId: String(warehouse._id),
    lines: [{ productId: String(product._id) }],
  });
  assert.equal(suggestion.status, 'OK');
  assert.equal(suggestion.availableQtyBase, '20');
  assert.equal(suggestion.suggestedQtyBase, '30');
});

test('UT-RR-CRQ-02 suggestLines cộng bù phần khả dụng âm vào lượng gợi ý', async (t) => {
  const user = actor('SALES');
  const lot = makeBatch();
  const balance = makeBalance(lot._id, id(), '20');
  const { pointId } = mockSupplyWithCommitments(t, {
    batches: [lot],
    balances: [balance],
    orders: [makeCommittedOrder('30')],
    thresholds: [{ warehouseId: warehouse._id, minimumQty: '50', targetQty: '70' }],
  });
  balance.holdingPointId = pointId;

  const [suggestion] = await suggestLines(user, {
    warehouseId: String(warehouse._id),
    lines: [{ productId: String(product._id) }],
  });
  assert.equal(suggestion.status, 'OK');
  assert.equal(suggestion.availableQtyBase, '-10');
  assert.equal(suggestion.suggestedQtyBase, '60');
});

test('UT-RR-CRQ-03 evaluateLines theo lotId dùng min(lotFree, productNetAvailable) và không bật STOCK_SUFFICIENT giả', async (t) => {
  const user = actor('SALES');
  const lotA = makeBatch({ manufacturerLot: 'LOT-A' });
  const lotB = makeBatch({ manufacturerLot: 'LOT-B' });
  const balA = makeBalance(lotA._id, id(), '30');
  const balB = makeBalance(lotB._id, id(), '20');
  const { pointId } = mockSupplyWithCommitments(t, {
    batches: [lotA, lotB],
    balances: [balA, balB],
    orders: [makeCommittedOrder('45')],
    thresholds: [{ warehouseId: warehouse._id, minimumQty: '10', targetQty: '20' }],
  });
  balA.holdingPointId = pointId;
  balB.holdingPointId = pointId;

  const [evaluation] = await evaluateLines(user, {
    warehouseId: String(warehouse._id),
    neededOn: '2026-12-21',
    lines: [{
      productId: String(product._id),
      lotId: String(lotA._id),
      enteredUnit: 'Viên',
      enteredQty: '10',
      source: { triggerType: 'MANUAL_OTHER' },
    }],
  });
  assert.equal(evaluation.availableQtyBase, '5');
  assert.equal(evaluation.warnings.includes('STOCK_SUFFICIENT'), false);
});

test('UT-RR-CRQ-04 availableStocks với cặp (productId, warehouseId) trùng lặp không trừ lặp committed', async (t) => {
  const lot = makeBatch();
  const balance = makeBalance(lot._id, id(), '100');
  const { pointId } = mockSupplyWithCommitments(t, {
    batches: [lot],
    balances: [balance],
    orders: [makeCommittedOrder('40')],
  });
  balance.holdingPointId = pointId;

  const pair = { productId: product._id, warehouseId: warehouse._id };
  const result = await availableStocks([pair, pair]);
  assert.equal(result.get(`${product._id}:${warehouse._id}`).toFixed(), '60');
});

test('UT-RR-CRQ-05 schema ReplenishmentRequest chấp nhận availableQtySnapshot âm', async () => {
  const doc = replenishment(actor('SALES'));
  doc.items[0].details.availableQtySnapshot = '-10';
  await assert.doesNotReject(() => doc.validate());
});

test('Sales đồng nghiệp cùng kho gọi evaluateLines và suggestLines với requestId của người khác; sai kho bị chặn', async (t) => {
  const creator = actor('SALES');
  const colleague = actor('SALES');
  const doc = replenishment(creator, { workflowStatus: 'DRAFT' });
  mockEmptySupply(t);
  read(t, ReplenishmentRequest, 'findById', doc);

  const [evaluated] = await evaluateLines(colleague, {
    warehouseId: String(warehouse._id),
    requestId: String(doc._id),
    neededOn: '2026-12-21',
    lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '5', source: { triggerType: 'MANUAL_OTHER' } }],
  });
  assert.equal(evaluated.productId, String(product._id));

  const [suggested] = await suggestLines(colleague, {
    warehouseId: String(warehouse._id),
    requestId: String(doc._id),
    lines: [{ productId: String(product._id) }],
  });
  assert.equal(suggested.productId, String(product._id));

  const otherWh = id();
  const colleagueBoth = actor('SALES', [warehouse._id, otherWh]);
  await assert.rejects(suggestLines(colleagueBoth, {
    warehouseId: String(otherWh),
    requestId: String(doc._id),
    lines: [{ productId: String(product._id) }],
  }), { statusCode: 400, message: 'Phiếu đang sửa không thuộc phạm vi' });
});

test('openRequests tính đủ tổng lượng nhưng ẩn RR nháp chưa gửi trong relatedRequests với Owner', async (t) => {
  const creator = actor('SALES');
  const colleague = actor('SALES');
  const owner = actor('OWNER');
  const unsentDraft = replenishment(creator, { workflowStatus: 'DRAFT' });
  mockEmptySupply(t, { requests: [unsentDraft] });

  const input = {
    warehouseId: String(warehouse._id),
    neededOn: '2026-12-21',
    lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '5', source: { triggerType: 'MANUAL_OTHER' } }],
  };
  const [salesView] = await evaluateLines(colleague, input, undefined, { permission: 'replenishment_request:read' });
  assert.equal(salesView.pendingRequestQtyBase, '10');
  assert.deepEqual(salesView.relatedRequests.map((r) => r.id), [unsentDraft.id]);

  const [ownerView] = await evaluateLines(owner, input, undefined, { permission: 'replenishment_request:read' });
  assert.equal(ownerView.pendingRequestQtyBase, '10');
  assert.deepEqual(ownerView.relatedRequests, []);
});
