import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApprovalHistory, Attachment, InternalTransferRequirement, OtherGoodsReceipt, StockTransaction,
  TransferOrder, User, Warehouse, WarehouseLocation,
} from '../../../src/models/runtime.js';
import { ROLE_PERMISSIONS } from '../../../src/config/permissions.js';
import { createOtherReceiptSchema } from '../../../src/modules/goods-receipts/goods-receipt.validation.js';
import {
  approveOtherReceipt, cancelOtherReceipt, createOtherReceipt, postOtherReceipt, submitOtherReceipt, updateOtherReceipt,
} from '../../../src/modules/goods-receipts/other-receipt.service.js';
import { putawayRows } from '../../../src/modules/putaway/putaway-progress.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, query, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, mockIntakeCatalogue, mockStockBalance, packagingSnapshot, staging } from '../../helpers/unit-stock.js';

const quarantine = { _id: id(), warehouseId: warehouse._id, code: 'CACH-LY', locationType: 'QUARANTINE', isActive: true };

const line = (enteredQty = '6', overrides = {}) => ({
  productId: String(product._id), lotId: String(lot._id), enteredUnit: 'Viên', enteredQty,
  qualityCode: 'GOOD', ...overrides,
});

function otherReceipt(user, overrides = {}) {
  return new OtherGoodsReceipt({
    _id: 'PNK-KTEST-261211-000001', documentNo: 'PNK-KTEST-261211-000001', createdBy: user._id,
    workflowStatus: 'DRAFT', version: 2, evidenceIds: [id()],
    header: { warehouseId: warehouse._id, reason: 'Điều chỉnh nhập' },
    items: [baseLine('6', { lotId: lot._id, packagingSnapshot, destinationLocationId: staging._id, qualityCode: 'GOOD' })],
    ...overrides,
  });
}

function mockOther(t, user, receipt) {
  mockCommand(t, user);
  read(t, OtherGoodsReceipt, 'findById', receipt);
  return captureVersionWrites(t, OtherGoodsReceipt);
}

const command = (receipt, overrides = {}) => ({ expectedVersion: receipt.version, operationKey: 'other-test', ...overrides });

test('UT-MTD-OTHER-01 tạo nháp phiếu nhập khác tự chọn vị trí tập kết, chưa ghi tồn', async (t) => {
  const user = actor();
  mockCommand(t, user);
  mockIntakeCatalogue(t);
  mockDocumentNumbers(t, warehouse, [OtherGoodsReceipt]);
  read(t, WarehouseLocation, 'findOne', staging);
  const work = t.mock.method(User, 'updateMany', async () => ({ matchedCount: 1 }));
  const saved = captureSaves(t, OtherGoodsReceipt);
  const postings = captureSaves(t, StockTransaction);
  const result = await createOtherReceipt(user, { operationKey: 'other-create', warehouseId: String(warehouse._id), reason: 'Hàng mẫu', lines: [line()] });
  assert.deepEqual(work.mock.calls[0].arguments[0], { _id: { $in: [user._id] } });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 1);
  assert.equal(String(saved[0].items[0].qtyBase), '6');
  assert.equal(String(saved[0].items[0].destinationLocationId), String(staging._id));
  assert.equal(postings.length, 0);
});

test('UT-MTD-OTHER-01b tạo nháp dòng hư hỏng tự chọn vị trí cách ly khi không truyền vị trí nhận', async (t) => {
  const user = actor();
  mockCommand(t, user);
  mockIntakeCatalogue(t);
  mockDocumentNumbers(t, warehouse, [OtherGoodsReceipt]);
  t.mock.method(WarehouseLocation, 'findOne', (filter) => query(filter.locationType === 'QUARANTINE' ? quarantine : staging));
  t.mock.method(User, 'updateMany', async () => ({ matchedCount: 1 }));
  const saved = captureSaves(t, OtherGoodsReceipt);
  const result = await createOtherReceipt(user, {
    operationKey: 'other-create-damaged',
    warehouseId: String(warehouse._id),
    reason: 'Hàng mẫu lỗi',
    lines: [line('4', { qualityCode: 'DAMAGED' })],
  });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(String(saved[0].items[0].destinationLocationId), String(quarantine._id));
});

for (const [caseId, validCount, invalidCount] of [['02', 1, 0], ['03', 100, 101]]) {
  test(`UT-MTD-OTHER-${caseId} kiểm biên ${validCount} và ${invalidCount} dòng`, () => {
    const request = (count) => ({ params: {}, query: {}, body: {
      operationKey: 'other-schema', warehouseId: String(warehouse._id), reason: 'Hàng mẫu',
      lines: Array.from({ length: count }, () => line()),
    } });
    assert.equal(createOtherReceiptSchema.parse(request(validCount)).body.lines.length, validCount);
    const invalid = createOtherReceiptSchema.safeParse(request(invalidCount));
    assert.equal(invalid.success, false);
    assert.deepEqual(invalid.error.issues[0].path, ['body', 'lines']);
  });
}

test('UT-MTD-OTHER-04 sửa nháp từ 6 lên 8 viên và tăng phiên bản', async (t) => {
  const user = actor();
  const receipt = otherReceipt(user);
  const writes = mockOther(t, user, receipt);
  mockIntakeCatalogue(t);
  read(t, WarehouseLocation, 'findOne', staging);
  const result = await updateOtherReceipt(user, receipt._id, command(receipt, { reason: 'Đếm lại', lines: [line('8')] }));
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 3);
  const { $set } = writes.mock.calls[0].arguments[1];
  assert.equal(String($set.items[0].qtyBase), '8');
  assert.equal(String($set.items[0].destinationLocationId), String(staging._id));
  assert.equal($set.header.reason, 'Đếm lại');
});

test('UT-MTD-OTHER-05 chặn sửa phiếu đang chờ duyệt', async (t) => {
  const user = actor();
  const receipt = otherReceipt(user, { workflowStatus: 'PENDING_APPROVAL' });
  const writes = mockOther(t, user, receipt);
  await assert.rejects(updateOtherReceipt(user, receipt._id, command(receipt, { reason: 'Đếm lại', lines: [line('8')] })), { statusCode: 400, message: 'Phiếu không còn nháp' });
  assert.equal(writes.mock.callCount(), 0);
});

test('UT-MTD-OTHER-06 hủy nháp đúng phiên bản', async (t) => {
  const user = actor();
  const receipt = otherReceipt(user);
  const writes = mockOther(t, user, receipt);
  const postings = captureSaves(t, StockTransaction);
  const result = await cancelOtherReceipt(user, receipt._id, command(receipt, { reason: 'Không nhận hàng' }));
  assert.equal(result.workflowStatus, 'CANCELLED');
  assert.equal(writes.mock.calls[0].arguments[1].$set.cancelReason, 'Không nhận hàng');
  assert.equal(postings.length, 0);
});

for (const hasEvidence of [true, false]) {
  test(`UT-MTD-OTHER-${hasEvidence ? '07 gửi nháp có bằng chứng' : '08 gửi nháp không kèm bằng chứng (tùy chọn)'}`, async (t) => {
    const user = actor();
    const receipt = otherReceipt(user, hasEvidence ? {} : { evidenceIds: [] });
    const writes = mockOther(t, user, receipt);
    const evidence = read(t, Attachment, 'findOne', hasEvidence ? { _id: receipt.evidenceIds[0] } : null);
    const result = await submitOtherReceipt(user, receipt._id, command(receipt));
    assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
    if (hasEvidence) {
      assert.equal(evidence.mock.calls[0].arguments[0].ownerDocumentId, receipt._id);
      assert.equal(String(writes.mock.calls[0].arguments[1].$set.evidenceIds[0]), String(receipt.evidenceIds[0]));
    } else {
      assert.equal(evidence.mock.callCount(), 0);
      assert.deepEqual(writes.mock.calls[0].arguments[1].$set.evidenceIds, []);
    }
  });
}

test('UT-MTD-OTHER-08b chặn gửi nháp khi đính kèm bằng chứng không thuộc chứng từ', async (t) => {
  const user = actor();
  const receipt = otherReceipt(user, { evidenceIds: [id()] });
  const writes = mockOther(t, user, receipt);
  read(t, Attachment, 'findOne', null);
  await assert.rejects(submitOtherReceipt(user, receipt._id, command(receipt)), {
    statusCode: 400, message: /Bằng chứng không thuộc chứng từ/,
  });
  assert.equal(writes.mock.callCount(), 0);
});

for (const [caseId, decision, status] of [['09', 'APPROVE', 'APPROVED'], ['10', 'REJECT', 'DRAFT']]) {
  test(`UT-MTD-OTHER-${caseId} ${decision} chuyển phiếu sang ${status}`, async (t) => {
    const owner = actor('OWNER');
    const receipt = otherReceipt(actor(), { workflowStatus: 'PENDING_APPROVAL' });
    const writes = mockOther(t, owner, receipt);
    const decisions = captureSaves(t, ApprovalHistory);
    const result = await approveOtherReceipt(owner, receipt._id, command(receipt, { decision, reason: 'Kiểm tra căn cứ' }));
    assert.equal(result.workflowStatus, status);
    assert.equal(result.version, 3);
    assert.equal(decisions[0].decision, decision);
    assert.equal(decisions[0].reason, 'Kiểm tra căn cứ');
    assert.equal(writes.mock.calls[0].arguments[1].$set.approvedVersion, decision === 'APPROVE' ? 3 : undefined);
  });
}

test('UT-MTD-OTHER-11 chặn tự duyệt phiếu nhập khác', async (t) => {
  const owner = actor('OWNER');
  const receipt = otherReceipt(owner, { workflowStatus: 'PENDING_APPROVAL' });
  const writes = mockOther(t, owner, receipt);
  const decisions = captureSaves(t, ApprovalHistory);
  await assert.rejects(approveOtherReceipt(owner, receipt._id, command(receipt, { decision: 'APPROVE', reason: 'Duyệt' })), {
    statusCode: 400, message: /tự duyệt/,
  });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(decisions.length, 0);
});

for (const approvedVersion of [3, 2]) {
  test(`UT-MTD-OTHER-12 ghi sổ phiếu v3 khi approvedVersion=${approvedVersion} không cần bằng chứng và tự mở putaway`, async (t) => {
    const worker = actor();
    const receipt = otherReceipt(worker, { workflowStatus: 'APPROVED', version: 3, approvedVersion, evidenceIds: [] });
    const writes = mockOther(t, worker, receipt);
    mockIntakeCatalogue(t);
    const stock = mockStockBalance(t);
    mockDocumentNumbers(t, warehouse, [InternalTransferRequirement, TransferOrder]);
    read(t, InternalTransferRequirement, 'findOne', null);
    t.mock.method(User, 'updateMany', async () => ({ matchedCount: 1 }));
    const requirements = captureSaves(t, InternalTransferRequirement);
    const tasks = captureSaves(t, TransferOrder);
    const result = postOtherReceipt(worker, receipt._id, command(receipt, { packaging: [] }));
    if (approvedVersion === 2) {
      await assert.rejects(result, { statusCode: 400, message: /chưa được duyệt đúng phiên bản/ });
      assert.equal(writes.mock.callCount(), 0);
      assert.equal(stock.writes.mock.callCount(), 0);
      assert.equal(stock.postings.length, 0);
      assert.equal(requirements.length, 0);
      assert.equal(tasks.length, 0);
      return;
    }
    assert.equal((await result).workflowStatus, 'POSTED');
    assert.equal(writes.mock.calls[0].arguments[1].$set.version, 4);
    assert.equal(stock.postings.length, 1);
    assert.equal(String(stock.postings[0].movements[0].quantityBase), '6');
    assert.equal(requirements.length, 1);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].header.taskKind, 'PUTAWAY');
  });
}

test('ghi sổ phiếu nhập khác trả resultRefs chứa transfer_orders khi mở lệnh cất hàng', async (t) => {
  const worker = actor();
  const receipt = otherReceipt(worker, { workflowStatus: 'APPROVED', version: 3, approvedVersion: 3, evidenceIds: [] });
  mockOther(t, worker, receipt);
  mockIntakeCatalogue(t);
  mockStockBalance(t);
  mockDocumentNumbers(t, warehouse, [InternalTransferRequirement, TransferOrder]);
  read(t, InternalTransferRequirement, 'findOne', null);
  t.mock.method(User, 'updateMany', async () => ({ matchedCount: 1 }));
  captureSaves(t, InternalTransferRequirement);
  const tasks = captureSaves(t, TransferOrder);

  const receiptResult = await postOtherReceipt(worker, receipt._id, command(receipt, { packaging: [] }));
  assert.equal(tasks.length, 1);
  assert.ok(Array.isArray(receiptResult.resultRefs));
  assert.deepEqual(
    receiptResult.resultRefs.find((row) => row.documentType === 'transfer_orders'),
    { documentType: 'transfer_orders', documentId: String(tasks[0]._id), revision: tasks[0].version },
  );
});

test('UT-MTD-OTHER-13 putawayRows chỉ lấy các dòng hàng đạt (GOOD) từ phiếu nhập khác', () => {
  const user = actor();
  const receipt = otherReceipt(user, {
    items: [
      baseLine('6', { lotId: lot._id, packagingSnapshot, destinationLocationId: staging._id, qualityCode: 'GOOD' }),
      baseLine('2', { lotId: lot._id, packagingSnapshot, destinationLocationId: quarantine._id, qualityCode: 'DAMAGED' }),
    ],
  });
  const rows = putawayRows(receipt);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].qualityCode, 'GOOD');
});

test('UT-MTD-OTHER-14 OWNER chỉ có quyền đọc và duyệt phiếu nhập khác, không có quyền tạo/ghi sổ/đảo', () => {
  const ownerPerms = ROLE_PERMISSIONS.OWNER;
  assert.equal(ownerPerms.includes('goods_receipt_other:read'), true);
  assert.equal(ownerPerms.includes('goods_receipt_other:approve'), true);
  assert.equal(ownerPerms.includes('goods_receipt_other:create'), false);
  assert.equal(ownerPerms.includes('goods_receipt_other:post'), false);
  assert.equal(ownerPerms.includes('goods_receipt_other:reverse'), false);
});
