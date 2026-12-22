import assert from 'node:assert/strict';
import test from 'node:test';
import { Types } from 'mongoose';
import * as models from '../../../src/models/runtime.js';
import { createCustomerReturn, reviewCustomerRequest, reviewSupplierRequest, changeReturnDraft, eligibility, inspectCustomerReturn, receiveCustomerReturn } from '../../../src/modules/return-workflows/native.service.js';
import { combineSaleSources } from '../../../src/modules/return-workflows/native.lookup.js';
import { lookupSchema, customerCreateSchema, requestReviewSchema } from '../../../src/modules/return-workflows/native.validation.js';
import { canResubmitReturn, claimTotal, remainingClaim, standaloneSaleReturnAllowance, validateCartonQuantity } from '../../../src/modules/return-workflows/native.shared.js';
import { combineAcceptedCartonsAndPieces, correctionState, reopenArrival } from '../../../src/modules/return-workflows/customer-arrivals.js';
import { prepareCustomerPosting } from '../../../src/modules/return-workflows/posting-drafts.js';
import { transaction } from '../../../src/shared/utils/persistence.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, mockIntakeCatalogue, mockStockBalance, staging } from '../../helpers/unit-stock.js';

const sales = actor('SALES');
const keeper = actor('WAREHOUSE');
const secondLot = { ...lot, _id: id(), manufacturerLot: 'L6-B' };
const returnId = 'YCKT-KTEST-261211-000001';
const postedIssueId = 'PXK-KTEST-261211-000001';
const facts = { installationStatus: 'UNUSED', damageCause: 'NONE', deadlineStatus: 'WITHIN', deadlineReference: 'Điều khoản 30 ngày' };

function issueFixture(t, { issued = '5', multiLot = false, customerName = 'Khách thử' } = {}) {
  const line = baseLine(issued, { lotId: lot._id });
  const issue = new models.SalesGoodsIssue({
    _id: postedIssueId, documentNo: postedIssueId, workflowStatus: 'POSTED', version: 1, createdBy: keeper._id,
    header: { warehouseId: warehouse._id, issueKind: 'SALE', referenceNo: 'SALE-UT', ...(customerName && { customerName }) },
    items: [line],
  });
  const balance = { _id: id(), batchId: lot._id };
  const other = { _id: id(), batchId: secondLot._id };
  mockCommand(t, sales);
  mockDocumentNumbers(t, warehouse, [models.CustomerReturn]);
  mockIntakeCatalogue(t);
  read(t, models.SalesGoodsIssue, 'findOne', issue);
  read(t, models.ReturnSourceLock, 'updateOne', { matchedCount: 1 });
  read(t, models.StockTransaction, 'find', [{ _id: id(), movements: [
    { sourceLineId: line._id, fromBalanceId: balance._id, quantityBase: multiLot ? '4' : issued },
    ...(multiLot ? [{ sourceLineId: line._id, fromBalanceId: other._id, quantityBase: '4' }] : []),
  ] }]);
  read(t, models.StockTransaction, 'findOne', null);
  read(t, models.InventoryBalance, 'find', multiLot ? [balance, other] : [balance]);
  read(t, models.ProductBatch, 'find', multiLot ? [lot, secondLot] : [lot]);
  read(t, models.FailedDeliveryReceipt, 'find', []);
  read(t, models.Conversion, 'aggregate', []);
  read(t, models.CustomerReturn, 'find', []);
  read(t, models.ReturnQuantityClaim, 'find', []);
  return {
    line, issue, requests: captureSaves(t, models.CustomerReturn), claims: captureSaves(t, models.ReturnQuantityClaim),
    stock: captureSaves(t, models.StockTransaction),
  };
}

const request = (line, qtyBase, overrides = {}, fields = {}) => ({
  idempotencyKey: 'customer-return-test', warehouseId: String(warehouse._id),
  lines: [{ salesIssueLineId: String(line._id), qtyBase, reason: 'Trả hàng còn nguyên', ...overrides }], ...fields,
});

function returnDocument({ mode = 'MULTIPLE', status = 'OPEN' } = {}) {
  const line = baseLine('4', { lotId: lot._id, lineKind: 'CUSTOMER_RETURN', details: { reason: 'Khách trả', originalIssueLineId: id() } });
  return new models.CustomerReturn({
    _id: returnId, documentNo: returnId, createdBy: sales._id, occurredAt: new Date('2026-12-11T02:00:00Z'),
    workflowStatus: status, version: 1, items: [line],
    header: { warehouseId: warehouse._id, customerName: 'Khách thử', openedBy: sales._id,
      openedAt: new Date('2026-12-11T02:00:00Z'), arrivalMode: mode, intakeMode: 'DIRECT', inspectionMode: 'ACCEPTED_ONLY' },
  });
}

for (const supplier of [false, true]) {
  const Model = supplier ? models.SupplierReturn : models.CustomerReturn;
  const review = supplier ? reviewSupplierRequest : reviewCustomerRequest;
  const creator = supplier ? actor('ACCOUNTANT') : sales;
  const pending = () => supplier ? new Model({
    _id: 'DTNCC-KTEST-261217-000001', documentNo: 'DTNCC-KTEST-261217-000001', workflowStatus: 'PENDING_APPROVAL', version: 1,
    createdBy: creator._id, items: [baseLine('4')], header: { supplierId: id(), warehouseId: warehouse._id, stockOrder: true },
  }) : returnDocument({ status: 'PENDING_APPROVAL' });
  const input = { expectedVersion: 1, idempotencyKey: 'return-review-test', reason: 'Sai số lượng' };

  for (const [decision, status] of Object.entries({ APPROVE: supplier ? 'READY' : 'OPEN', REJECT: 'REJECTED', REVISE: 'DRAFT' })) {
    test(`${Model.modelName} owner ${decision} -> ${status}`, async t => {
      const doc = pending(), owner = actor('OWNER');
      mockCommand(t, owner);
      read(t, Model, 'findById', doc);
      captureVersionWrites(t, Model);
      const history = captureSaves(t, models.ApprovalHistory);
      const reservation = { reservedQty: '4', consumedQty: '0', releasedQty: '0', movedQty: '0', version: 1, save: async () => {} };
      const claim = { _id: id(), requestLineId: doc.items[0]._id, version: 1, claimedQtyBase: '4', events: [], validate: async () => {} };
      read(t, models.StockReservation, 'find', [reservation]);
      read(t, models.ReturnQuantityClaim, 'find', [claim]);
      read(t, models.ReturnQuantityClaim, 'findOne', claim);
      read(t, models.ReturnQuantityClaim, 'updateOne', { matchedCount: 1 });
      const { body } = requestReviewSchema.parse({ params: { id: doc._id }, body: { ...input, decision } });
      const result = await review(owner, doc._id, body);
      assert.equal(result.workflowStatus, status);
      assert.equal(history[0].decision, decision);
      assert.equal(doc.header.wasSubmitted, true);
      if (supplier) assert.equal(reservation.releasedQty, decision === 'APPROVE' ? '0' : '4');
      else assert.equal(remainingClaim(claim).toString(), decision === 'APPROVE' ? '4' : '0');
      if (decision !== 'APPROVE') assert.equal(history[0].reason, input.reason);
    });
  }

  for (const user of [creator, keeper, actor('OWNER')]) {
    test(`${Model.modelName} blocks review by ${user.roleId.code} on own or unauthorized request`, async t => {
      const doc = pending();
      if (user.roleId.code === 'OWNER') doc.createdBy = user._id;
      mockCommand(t, user);
      read(t, Model, 'findById', doc);
      await assert.rejects(review(user, doc._id, { ...input, decision: 'REJECT' }), { statusCode: 403 });
    });
  }

  test(`${Model.modelName} requires reasons for both negative decisions`, async t => {
    const doc = pending(), owner = actor('OWNER');
    mockCommand(t, owner);
    read(t, Model, 'findById', doc);
    for (const decision of ['REJECT', 'REVISE'])
      await assert.rejects(review(owner, doc._id, { ...input, decision, reason: ' ' }), /lý do/);
  });

  test(`${Model.modelName} another creator cannot edit a returned draft`, async t => {
    const doc = pending(), other = actor(creator.roleId.code);
    doc.workflowStatus = 'DRAFT';
    doc.header.wasSubmitted = true;
    mockCommand(t, other);
    read(t, Model, 'findById', doc);
    await assert.rejects(changeReturnDraft(Model, other, doc._id, input, 'edit'), { statusCode: 404 });
  });

  test(`${Model.modelName} only original creator can resubmit after approval`, async t => {
    const doc = pending(), other = actor(creator.roleId.code);
    doc.workflowStatus = supplier ? 'READY' : 'OPEN';
    mockCommand(t, other);
    read(t, Model, 'findById', doc);
    await assert.rejects(changeReturnDraft(Model, other, doc._id, input, 'submit'), { statusCode: 404 });
  });

  test(`${Model.modelName} blocks editing after warehouse starts`, async t => {
    const doc = pending();
    doc.workflowStatus = supplier ? 'ISSUE_DRAFT' : 'OPEN';
    if (!supplier) doc.pendingInspection = { savedBy: keeper._id, savedAt: new Date() };
    mockCommand(t, creator);
    read(t, Model, 'findById', doc);
    await assert.rejects(changeReturnDraft(Model, creator, doc._id, input, 'submit'), /Trạng thái/);
  });

  test(`${Model.modelName} cannot bypass reapproval by saving changes as draft`, async t => {
    const doc = pending();
    doc.workflowStatus = supplier ? 'READY' : 'OPEN';
    mockCommand(t, creator);
    read(t, Model, 'findById', doc);
    await assert.rejects(changeReturnDraft(Model, creator, doc._id, input, 'edit'), /Trạng thái/);
  });

  test(`${Model.modelName} rejection cannot be resubmitted`, async t => {
    const doc = pending();
    doc.workflowStatus = 'REJECTED';
    mockCommand(t, creator);
    read(t, Model, 'findById', doc);
    await assert.rejects(changeReturnDraft(Model, creator, doc._id, input, 'submit'), /Trạng thái/);
  });
}

for (const status of ['OPEN', 'PENDING_APPROVAL']) {
  test(`sales resubmits ${status} with a replacement claim`, async t => {
    const { line, claims } = issueFixture(t);
    const doc = returnDocument({ status });
    const prior = { _id: id(), requestLineId: doc.items[0]._id, version: 1, claimedQtyBase: '4', events: [], validate: async () => {} };
    read(t, models.ReturnQuantityClaim, 'find', [prior]);
    read(t, models.ReturnQuantityClaim, 'findOne', prior);
    read(t, models.ReturnQuantityClaim, 'updateOne', { matchedCount: 1 });
    read(t, models.CustomerReturn, 'findById', doc);
    captureVersionWrites(t, models.CustomerReturn);
    const result = await changeReturnDraft(models.CustomerReturn, sales, doc._id,
      request(line, '3', {}, { expectedVersion: doc.version }), 'submit');
    assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
    assert.equal(remainingClaim(prior).toString(), '0');
    assert.equal(String(claims[0].claimedQtyBase), '3');
    const { before, after } = models.AuditLog.prototype.save.mock.calls[0].this.changes.find(({ field }) => field === 'returnRequest');
    assert.deepEqual([before.status, before.lines[0].quantity], [status, '4']);
    assert.deepEqual([after.status, after.lines[0].quantity], ['PENDING_APPROVAL', '3']);
    assert.equal(after.lines[0].sourceLineId, String(line._id));
  });
}

test('canResubmitReturn cho sửa đề nghị trả NCC theo lô đến khi có thỏa thuận hoặc biên bản kiểm', () => {
  const legacy = (workflowStatus, extra = {}) => ({ documentKind: 'SUPPLIER_RETURN', header: {}, workflowStatus, ...extra });
  assert.equal(canResubmitReturn(legacy('PENDING_APPROVAL')), true);
  assert.equal(canResubmitReturn(legacy('AGREEMENT_PENDING')), true);
  assert.equal(canResubmitReturn(legacy('AGREEMENT_PENDING', { agreements: [{}] })), false);
  assert.equal(canResubmitReturn(legacy('AGREEMENT_PENDING', { preDispatchInspections: [{}] })), false);
  assert.equal(canResubmitReturn(legacy('READY')), false);
});

test('sales author can resubmit the returned draft with a new claim', async t => {
  const { line, claims } = issueFixture(t);
  const doc = returnDocument({ status: 'DRAFT' });
  doc.header.wasSubmitted = true;
  read(t, models.CustomerReturn, 'findById', doc);
  captureVersionWrites(t, models.CustomerReturn);
  const result = await changeReturnDraft(models.CustomerReturn, sales, doc._id,
    request(line, '3', {}, { expectedVersion: doc.version }), 'submit');
  assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
  assert.equal(String(claims[0].claimedQtyBase), '3');
});

test('UTC-CR-001 đề nghị trả đủ 5 viên giữ liên kết phiếu xuất và chưa ghi tồn', async (t) => {
  const f = issueFixture(t);
  const result = await createCustomerReturn(sales, request(f.line, '5'));
  assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
  assert.equal(f.requests.length, 1);
  const [saved] = f.requests[0].items;
  assert.equal(saved.sources[0].documentId, f.issue._id);
  assert.equal(String(saved.details.originalIssueLineId), String(f.line._id));
  assert.equal(String(f.claims[0].claimedQtyBase), '5');
  assert.equal(f.stock.length, 0);
});

test('UTC-CR-002 nguồn lịch sử chưa xác minh không tạo hồ sơ hay giữ hạn mức', async (t) => {
  mockCommand(t, sales);
  mockDocumentNumbers(t, warehouse, [models.CustomerReturn]);
  const historical = { _id: id(), item: { _id: id() }, referenceKind: 'HISTORICAL_DELIVERY', status: 'RECORDED' };
  historical.items = { id: () => historical.item };
  read(t, models.ExternalReference, 'findOne', historical);
  const saves = captureSaves(t, models.CustomerReturn);
  const claims = captureSaves(t, models.ReturnQuantityClaim);
  await assert.rejects(createCustomerReturn(sales, {
    idempotencyKey: 'unverified', warehouseId: String(warehouse._id),
    lines: [{ historicalExternalLineId: String(historical.item._id), qtyBase: '1', reason: 'Nguồn ngoài' }],
  }), { statusCode: 400, message: 'Nguồn lịch sử chưa xác minh' });
  assert.deepEqual([saves.length, claims.length], [0, 0]);
});

test('UTC-CR-003 schema từ chối trường customerId của hợp đồng cũ', () => {
  const body = request({ _id: id() }, '1', {}, { customerId: String(id()) });
  const result = customerCreateSchema.safeParse({ body });
  assert.equal(result.success, false);
  assert.ok(result.error.issues.some(issue => issue.code === 'unrecognized_keys' && issue.keys.includes('customerId')));
});

for (const [caseId, qty, accepted] of [['UTC-CR-004', '3', true], ['UTC-CR-005', '4', false]]) {
  test(`${caseId} giới hạn trả hàng còn 3 viên`, async (t) => {
    const f = issueFixture(t);
    t.mock.method(models.ReturnQuantityClaim, 'find', filter => query(
      filter.sourceLineId && filter.claimKind === 'CR' ? [{ claimedQtyBase: '2', events: [] }] : [],
    ));
    const result = createCustomerReturn(sales, request(f.line, qty));
    if (accepted) {
      assert.equal((await result).workflowStatus, 'PENDING_APPROVAL');
      assert.equal(String(f.claims[0].claimedQtyBase), '3');
    } else {
      await assert.rejects(result, { statusCode: 400, message: 'Vượt lượng khách đã nhận còn được trả' });
      assert.deepEqual([f.requests.length, f.claims.length, f.stock.length], [0, 0, 0]);
    }
  });
}

test('UTC-CR-006 nháp nhập trả giữ nguyên lô, số lượng và chưa ghi tồn', async (t) => {
  const doc = returnDocument({ status: 'ACCEPTED' });
  mockTransaction(t);
  mockDocumentNumbers(t, warehouse, [models.CustomerReturnReceipt]);
  read(t, models.CustomerReturnReceipt, 'findOne', null);
  const saves = captureSaves(t, models.CustomerReturnReceipt);
  const stock = captureSaves(t, models.StockTransaction);
  const tasks = captureSaves(t, models.TransferOrder);
  const draft = await transaction(session => prepareCustomerPosting(doc, keeper, session, [{ lineId: doc.items[0]._id, qtyBase: '4' }]));
  assert.equal(draft.workflowStatus, 'DRAFT');
  assert.deepEqual([String(saves[0].items[0].lotId), String(saves[0].items[0].qtyBase)], [String(lot._id), '4']);
  assert.deepEqual([stock.length, tasks.length], [0, 0]);
});

test('UTC-CR-007 dữ liệu đủ cho phép xét điều kiện, thiếu dữ liệu giữ chờ', () => {
  assert.equal(eligibility(facts), 'CASE_REVIEW');
  assert.equal(eligibility({ ...facts, damageCause: 'UNKNOWN' }), 'PENDING');
  assert.equal(eligibility({ ...facts, deadlineReference: undefined }), 'PENDING');
});

test('UTC-CR-010 hàng đã lắp, do khách làm hỏng hoặc quá hạn đều không hợp lệ', () => {
  for (const excluded of [{ installationStatus: 'INSTALLED' }, { damageCause: 'CUSTOMER' }, { deadlineStatus: 'EXCEEDED' }]) {
    assert.equal(eligibility({ ...facts, ...excluded }), 'INELIGIBLE');
  }
});

function mockReceipt(t, priorQty = '0') {
  const doc = returnDocument({ status: 'ACCEPTED' });
  const [item] = doc.items;
  const inspectionId = id();
  doc.inspections.push({
    _id: inspectionId, returnLineId: item._id, returnVersion: 1, inspectionNo: 1, warehouseId: warehouse._id,
    inspectedBy: keeper._id, inspectedAt: new Date(), portions: [{
      quantityBase: '4', packagingCondition: 'LOOSE', damageCause: 'NONE', eligibilityStatus: 'CASE_REVIEW', reason: 'Hàng đủ điều kiện',
    }],
  });
  const approval = {
    _id: id(),
    reviewedContent: { items: [{ _id: item._id, approvedQtyBase: '4', inspection: { _id: inspectionId, portions: [{ quantityBase: '4' }] } }] },
  };
  doc.decisions.push({
    decisionId: approval._id, revision: 1, reviewedBy: sales._id, reviewedAt: new Date(), decision: 'APPROVE', reason: 'Đủ điều kiện',
  });
  mockCommand(t, keeper);
  mockIntakeCatalogue(t);
  const stock = mockStockBalance(t);
  mockDocumentNumbers(t, warehouse, [models.CustomerReturnReceipt, models.TransferOrder, models.InternalTransferRequirement]);
  read(t, models.User, 'updateMany', { matchedCount: 1 });
  read(t, models.CustomerReturn, 'findById', doc);
  read(t, models.ApprovalHistory, 'findById', approval);
  read(t, models.CustomerReturnReceipt, 'findOne', null);
  read(t, models.CustomerReturnReceipt, 'find', priorQty === '0' ? [] : [{ items: [{ qtyBase: priorQty, sources: [{ itemId: item._id }] }] }]);
  read(t, models.InternalTransferRequirement, 'findOne', null);
  const claim = new models.ReturnQuantityClaim({
    claimKind: 'CR', requestLineId: item._id, sourceKind: 'GOODS_ISSUE', sourceLineId: id(),
    claimedQtyBase: '4', createdBy: sales._id, operationId: id(), version: 1, events: [],
  });
  read(t, models.ReturnQuantityClaim, 'findOne', claim);
  read(t, models.ReturnQuantityClaim, 'find', [claim]);
  read(t, models.ReturnQuantityClaim, 'updateOne', { matchedCount: 1 });
  const receiptSaves = captureSaves(t, models.CustomerReturnReceipt);
  const writes = captureVersionWrites(t, models.CustomerReturn);
  const tasks = captureSaves(t, models.TransferOrder);
  captureSaves(t, models.InternalTransferRequirement);
  return {
    doc, stock, claim, writes, tasks, receiptSaves,
    input: { expectedVersion: 1, idempotencyKey: 'receive-cr', evidenceIds: [],
      lines: [{ lineId: String(item._id), qtyBase: '2', qualityCode: 'GOOD' }] },
  };
}

test('UTC-CR-011 nhập 2 viên vào tập kết, sinh một lệnh cất và còn 2 viên', async (t) => {
  const f = mockReceipt(t);
  const result = await receiveCustomerReturn(keeper, f.doc._id, f.input);
  const [receipt] = f.receiptSaves;
  assert.equal(result.workflowStatus, 'PARTIAL');
  assert.equal(receipt.workflowStatus, 'POSTED');
  assert.equal(result.resultRefs[0].documentId, receipt._id);
  assert.equal(f.stock.postings.length, 1);
  assert.equal(String(f.stock.postings[0].movements[0].quantityBase), '2');
  assert.equal(f.tasks.length, 1);
  assert.equal(String(receipt.items[0].destinationLocationId), String(staging._id));
  assert.equal(remainingClaim(f.claim).toFixed(), '2');
});

test('UTC-CR-012 gửi lại cùng khóa thao tác chỉ ghi tồn và cất hàng một lần', async (t) => {
  const f = mockReceipt(t);
  const operations = captureSaves(t, models.OperationRecord);
  t.mock.method(models.OperationRecord, 'findOne', () => query(operations[0] ?? null));
  const first = await receiveCustomerReturn(keeper, f.doc._id, f.input);
  const replay = await receiveCustomerReturn(keeper, f.doc._id, f.input);
  assert.deepEqual(replay, { ...first, replayed: true });
  assert.deepEqual([operations.length, f.stock.postings.length, f.tasks.length], [1, 1, 1]);
});

test('UTC-CR-013 nhập vượt lượng còn được chấp nhận giữ nguyên tồn và hạn mức', async (t) => {
  const f = mockReceipt(t, '2');
  f.input.lines[0].qtyBase = '3';
  await assert.rejects(receiveCustomerReturn(keeper, f.doc._id, f.input), {
    statusCode: 400, message: 'Vượt lượng được chấp nhận còn lại',
  });
  assert.equal(f.writes.mock.callCount(), 0);
  assert.deepEqual([f.stock.postings.length, f.stock.writes.mock.callCount(), f.tasks.length], [0, 0, 0]);
  assert.equal(f.claim.events.length, 0);
});

test('UTC-CR-014 mở lại đợt kiểm mới nhất và lưu số lượng sửa dưới dạng nháp', async (t) => {
  const doc = returnDocument({ status: 'INSPECTED' });
  const inspectionId = id();
  doc.inspections.push({
    _id: inspectionId, returnLineId: doc.items[0]._id, returnVersion: 1, inspectionNo: 1,
    warehouseId: warehouse._id, inspectedBy: keeper._id, inspectedAt: new Date(),
    portions: [{ quantityBase: '4', packagingCondition: 'LOOSE', eligibilityStatus: 'CASE_REVIEW', damageCause: 'NONE', reason: 'Lần đầu' }],
  });
  mockCommand(t, keeper);
  mockIntakeCatalogue(t);
  read(t, models.CustomerReturn, 'findById', doc);
  read(t, models.ReturnQuantityClaim, 'findOne', { claimedQtyBase: '4', events: [] });
  const stock = captureSaves(t, models.StockTransaction);
  const writes = captureVersionWrites(t, models.CustomerReturn);
  const state = correctionState(doc, [{ workflowStatus: 'REVERSED', items: [{ inspectionId }] }]);
  assert.deepEqual(state.blockers, []);
  await reopenArrival(doc, state, keeper, null, 'Sửa lượng thực đến');
  const result = await inspectCustomerReturn(keeper, doc._id, {
    idempotencyKey: 'edit-reopened-draft', expectedVersion: 1, saveDraft: true,
    lines: [{ returnLineId: String(doc.items[0]._id), qtyReceived: '3', packagingCondition: 'LOOSE', qualityCode: 'GOOD' }],
  });
  assert.equal(result.id, returnId);
  const saved = writes.mock.calls[0].arguments[1].$set;
  assert.equal(String(saved.inspections[0]._id), String(inspectionId));
  assert.equal(String(saved.inspections[0].portions[0].quantityBase), '4');
  assert.equal(saved.inspectionCorrections[0].reason, 'Sửa lượng thực đến');
  assert.equal(String(saved.pendingInspection.lines[0].qtyReceived), '3');
  assert.equal(stock.length, 0);
});

test('UTC-CR-016 phiếu xuất độc lập thiếu tên khách cần nhập tên trước khi giữ hạn mức', async (t) => {
  const f = issueFixture(t, { issued: '8', customerName: null });
  await assert.rejects(createCustomerReturn(sales, request(f.line, '4')), { statusCode: 400, message: /Nhập tên khách hàng/ });
  assert.deepEqual([f.requests.length, f.claims.length], [0, 0]);
  await createCustomerReturn(sales, request(f.line, '4', {}, { customerName: 'Khách mới' }));
  assert.equal(f.requests[0].header.customerName, 'Khách mới');
  assert.equal(String(f.claims[0].sourceLineId), String(f.line._id));
  assert.equal(String(f.claims[0].claimedQtyBase), '4');
  assert.equal(f.stock.length, 0);
});

test('UTC-CR-017 phải chọn đúng lô và không vượt số lượng đã xuất của lô đó', async (t) => {
  const f = issueFixture(t, { issued: '8', multiLot: true });
  await assert.rejects(createCustomerReturn(sales, request(f.line, '4')), { statusCode: 400, message: /Chọn đúng lô/ });
  const selectedLot = { lotId: String(lot._id) };
  await assert.rejects(createCustomerReturn(sales, request(f.line, '5', selectedLot)), { statusCode: 400, message: /Vượt lượng đã xuất còn lại của lô/ });
  assert.deepEqual([f.requests.length, f.claims.length], [0, 0]);
  await createCustomerReturn(sales, request(f.line, '4', selectedLot));
  assert.equal(String(f.requests[0].items[0].lotId), String(lot._id));
  assert.equal(String(f.claims[0].claimedQtyBase), '4');
});

test('UTC-CR-018 kiểm nháp nhận hàng tốt và chặn phần hàng hỏng', async (t) => {
  const doc = returnDocument();
  mockCommand(t, keeper);
  read(t, models.CustomerReturn, 'findById', doc);
  const writes = captureVersionWrites(t, models.CustomerReturn);
  mockIntakeCatalogue(t);
  const stock = captureSaves(t, models.StockTransaction);
  const line = { returnLineId: String(doc.items[0]._id), qtyReceived: '4', packagingCondition: 'LOOSE' };
  const base = { idempotencyKey: 'inspect-draft', expectedVersion: 1, saveDraft: true };
  await assert.rejects(inspectCustomerReturn(keeper, doc._id, { ...base, lines: [{ ...line, qualityCode: 'DAMAGED' }] }), {
    statusCode: 400, message: 'Chỉ nhập số lượng chấp nhận trong đợt này',
  });
  assert.equal(writes.mock.callCount(), 0);
  const result = await inspectCustomerReturn(keeper, doc._id, { ...base, lines: [{ ...line, qualityCode: 'GOOD' }] });
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(String(writes.mock.calls[0].arguments[1].$set.pendingInspection.lines[0].qtyReceived), '4');
  assert.equal(stock.length, 0);
});

test('UTC-CR-019 trừ lượng đã nhận và cam kết trả đúng một lần', async (t) => {
  mockTransaction(t);
  const lineId = id();
  read(t, models.ReturnQuantityClaim, 'find', [
    { claimedQtyBase: '2', events: [{ kind: 'RECEIVED', quantityBase: '2' }] },
    { claimedQtyBase: '2', events: [] },
  ]);
  const committed = await claimTotal(lineId, 'CR', null);
  assert.equal(committed.toFixed(), '4');
  assert.equal(standaloneSaleReturnAllowance('8', '0', committed).toFixed(), '4');
});

test('UTC-CR-020 số viên thuộc hộp phải chia hết quy cách đã lưu', () => {
  const size = Types.Decimal128.fromString('4');
  assert.doesNotThrow(() => validateCartonQuantity('4', '8', size));
  assert.throws(() => validateCartonQuantity('3', '8', size), { statusCode: 400 });
});

test('UTC-CR-021 gộp hộp và viên lẻ cùng dòng, cùng lý do', () => {
  const box = { returnLineId: String(id()), qualityCode: 'GOOD', qtyReceived: '4', packagingCondition: 'SEALED' };
  const loose = { ...box, packagingCondition: 'LOOSE', portions: [{ packagingState: 'LOOSE', quantityBase: '4' }] };
  const otherReason = { ...loose, assessmentReason: 'Lý do khác' };
  const otherLine = { ...loose, returnLineId: String(id()) };
  const merged = combineAcceptedCartonsAndPieces([box, loose, otherReason, otherLine]);
  assert.equal(merged[0].qtyReceived, '8');
  assert.deepEqual(merged[0].portions, [{ packagingState: 'SEALED', quantityBase: '4' }, ...loose.portions]);
  assert.deepEqual(merged.slice(1), [otherReason, otherLine]);
});

test('Customer lookup accepts names and combines location splits without mixing lots or prices', () => {
  assert.ok(lookupSchema.safeParse({ query: { kind: 'return-orders', customerName: 'Trung' } }).success);
  const source = (_id, qty, left, lotId = 'L1', price = '40000') => ({
    _id, documentKind: 'GI_SALE', documentId: 'PXB1', productId: 'P1', qtyBase: qty, availableQty: left,
    salePrice: { amount: price }, baseUnitsPerPackage: '4',
    sourceLots: [{ lotId, quantityBase: qty, availableQty: left, claimedQty: String(+qty - +left) }],
    returnAllowance: { basis: 'ISSUE', basisQty: qty, claimedQty: String(+qty - +left), receivedQty: '0' },
  });
  const rows = combineSaleSources([source('a', '64', '24'), source('b', '52', '52'), source('c', '4', '4', 'L2'),
    source('d', '4', '4', 'L1', '45000'), { ...source('e', '4', '4'), documentId: 'PXB2' }]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].qtyBase, '116');
  assert.equal(rows[0].availableQty, '76');
  assert.equal(rows[0].sourceLots[0].availableQty, '76');
  assert.equal(rows[0].returnAllowance.claimedQty, '40');
  assert.deepEqual(rows[0].allocations, [{ salesIssueLineId: 'a', availableQty: '24' }, { salesIssueLineId: 'b', availableQty: '52' }]);
});
