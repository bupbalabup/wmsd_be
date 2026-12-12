import assert from 'node:assert/strict';
import test from 'node:test';
import { ApprovalHistory, Attachment, OtherGoodsReceipt, StockTransaction, Warehouse, WarehouseLocation } from '../../../src/models/runtime.js';
import { createOtherReceiptSchema } from '../../../src/modules/goods-receipts/goods-receipt.validation.js';
import {
  approveOtherReceipt, cancelOtherReceipt, createOtherReceipt, postOtherReceipt, submitOtherReceipt, updateOtherReceipt,
} from '../../../src/modules/goods-receipts/other-receipt.service.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, mockIntakeCatalogue, mockStockBalance, packagingSnapshot, staging } from '../../helpers/unit-stock.js';

const line = (enteredQty = '6') => ({
  productId: String(product._id), lotId: String(lot._id), enteredUnit: 'PIECE', enteredQty,
  destinationLocationId: String(staging._id), qualityCode: 'GOOD',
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

test('UT-MTD-OTHER-01 tạo nháp phiếu nhập khác, chưa ghi tồn', async (t) => {
  const user = actor();
  mockCommand(t, user);
  mockIntakeCatalogue(t);
  mockDocumentNumbers(t, warehouse, [OtherGoodsReceipt]);
  read(t, WarehouseLocation, 'findOne', staging);
  const saved = captureSaves(t, OtherGoodsReceipt);
  const postings = captureSaves(t, StockTransaction);
  const result = await createOtherReceipt(user, { operationKey: 'other-create', warehouseId: String(warehouse._id), reason: 'Hàng mẫu', lines: [line()] });
  assert.equal(result.workflowStatus, 'DRAFT');
  assert.equal(result.version, 1);
  assert.equal(String(saved[0].items[0].qtyBase), '6');
  assert.equal(String(saved[0].items[0].destinationLocationId), String(staging._id));
  assert.equal(postings.length, 0);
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
  test(`UT-MTD-OTHER-${hasEvidence ? '07 gửi nháp có bằng chứng' : '08 chặn gửi nháp thiếu bằng chứng'}`, async (t) => {
    const user = actor();
    const receipt = otherReceipt(user, hasEvidence ? {} : { evidenceIds: [] });
    const writes = mockOther(t, user, receipt);
    const evidence = read(t, Attachment, 'findOne', hasEvidence ? { _id: receipt.evidenceIds[0] } : null);
    const result = submitOtherReceipt(user, receipt._id, command(receipt));
    if (!hasEvidence) {
      await assert.rejects(result, { statusCode: 400, message: 'Thiếu bằng chứng' });
      assert.equal(writes.mock.callCount(), 0);
      assert.equal(receipt.workflowStatus, 'DRAFT');
      return;
    }
    assert.equal((await result).workflowStatus, 'PENDING_APPROVAL');
    assert.equal(evidence.mock.calls[0].arguments[0].ownerDocumentId, receipt._id);
    assert.equal(String(writes.mock.calls[0].arguments[1].$set.evidenceIds[0]), String(receipt.evidenceIds[0]));
  });
}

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
  test(`UT-MTD-OTHER-12 ghi sổ phiếu v3 khi approvedVersion=${approvedVersion}`, async (t) => {
    const worker = actor();
    const receipt = otherReceipt(worker, { workflowStatus: 'APPROVED', version: 3, approvedVersion });
    const writes = mockOther(t, worker, receipt);
    mockIntakeCatalogue(t);
    const stock = mockStockBalance(t);
    read(t, Warehouse, 'findById', warehouse);
    read(t, Attachment, 'findOne', { _id: receipt.evidenceIds[0] });
    const result = postOtherReceipt(worker, receipt._id, command(receipt, { packaging: [] }));
    if (approvedVersion === 2) {
      await assert.rejects(result, { statusCode: 400, message: /chưa được duyệt đúng phiên bản/ });
      assert.equal(writes.mock.callCount(), 0);
      assert.equal(stock.writes.mock.callCount(), 0);
      assert.equal(stock.postings.length, 0);
      return;
    }
    assert.equal((await result).workflowStatus, 'POSTED');
    assert.equal(writes.mock.calls[0].arguments[1].$set.version, 4);
    assert.equal(stock.postings.length, 1);
    assert.equal(String(stock.postings[0].movements[0].quantityBase), '6');
  });
}
