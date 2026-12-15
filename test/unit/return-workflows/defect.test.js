import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { createDefect, decideDefect, executeDefect, submitDefectProposal } from '../../../src/modules/return-workflows/native.service.js';
import { quantityProgress } from '../../../src/modules/return-workflows/quantity-progress.js';
import { freeQuantity } from '../../../src/shared/utils/stock.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, mockIntakeCatalogue, mockStockBalance, staging } from '../../helpers/unit-stock.js';

const keeper = actor('WAREHOUSE');
const evidenceId = id();
const attachment = { storageKey: 'fixture/defect', checksum: 'b'.repeat(64), mediaType: 'image/png', sizeBytes: 12, originalName: 'defect.png' };
const note = 'Kiểm hàng lỗi';

test('UTC-DF-001 chặn 4 viên làm giảm khả dụng mà không đổi tồn vật lý', async (t) => {
  mockCommand(t, keeper);
  mockIntakeCatalogue(t);
  const { balance, writes, postings } = mockStockBalance(t, '12');
  const shelf = { ...staging, locationType: 'STORAGE', isPickable: true };
  read(t, models.WarehouseLocation, 'findById', shelf);
  read(t, models.WarehouseLocation, 'find', [shelf]);
  read(t, models.WarehouseLocation, 'findOneAndUpdate', shelf);
  mockDocumentNumbers(t, warehouse, [models.DefectReport]);
  const defects = captureSaves(t, models.DefectReport);
  const evidence = captureSaves(t, models.Attachment);
  read(t, models.DefectReport, 'find', []);
  read(t, models.StockReservation, 'find', []);
  read(t, models.StockTransaction, 'find', []);
  await createDefect(keeper, {
    idempotencyKey: 'hold-four', warehouseId: String(warehouse._id), balanceId: String(balance._id),
    sourceKind: 'MANUAL', quantity: '4', reason: note,
  }, attachment);
  assert.equal(String(defects[0].holds[0].allocations[0].quantityBase), '4');
  assert.equal(String(defects[0].evidenceIds[0]), String(evidence[0]._id));
  read(t, models.DefectReport, 'find', defects);
  assert.equal((await freeQuantity(balance, null)).toFixed(), '8');
  assert.equal(String(balance.quantityBase), '12');
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(postings.length, 0);
});

function defectFixture(t, stocktakeId) {
  const balanceId = id();
  const item = baseLine('4', { lotId: lot._id, balanceId, ownerType: 'STORE' });
  const doc = new models.DefectReport({
    _id: 'HL-KTEST-261211-000001', documentNo: 'HL-KTEST-261211-000001',
    workflowStatus: 'OPEN', version: 1, createdBy: keeper._id,
    header: { warehouseId: warehouse._id, discoveredAt: new Date(), reason: note },
    items: [item], evidenceIds: [evidenceId],
    holds: [{ defectReportLineId: item._id, recordedBy: keeper._id, recordedAt: new Date(), reason: note, status: 'ACTIVE',
      version: 1, stocktakeId, allocations: [{ balanceId, quantityBase: '4' }], events: [] }],
    resolutionPlans: [{
      _id: 'PAXLHL-KTEST-261211-000001', documentNo: 'PAXLHL-KTEST-261211-000001', documentKind: 'DISPOSITION',
      workflowStatus: 'SUBMITTED', version: 1, createdBy: keeper._id, occurredAt: new Date(),
      header: { defectReportId: 'HL-KTEST-261211-000001', proposedBy: keeper._id, submittedAt: new Date() },
      sources: [{ subjectCollection: 'defect_reports', documentId: 'HL-KTEST-261211-000001', relationCode: 'DEFECT_PLAN' }],
      items: [baseLine('2', { lotId: lot._id, lineKind: 'DISPOSITION', details: { defectLineId: item._id, outcome: 'SCRAP' } })],
    }],
  });
  mockCommand(t, keeper);
  mockDocumentNumbers(t, warehouse, [models.DefectReport]);
  read(t, models.DefectReport, 'findById', doc);
  read(t, models.Attachment, 'find', [{ _id: evidenceId }]);
  return { doc, item, writes: captureVersionWrites(t, models.DefectReport), stock: captureSaves(t, models.StockTransaction) };
}

function proposal(item, quantities) {
  return { idempotencyKey: 'disposition', expectedVersion: 1, evidenceIds: [String(evidenceId)], note,
    lines: quantities.map(qtyBase => ({ lineId: String(item._id), qtyBase, outcome: 'SCRAP' })) };
}

test('UTC-DF-002 cộng lượng cam kết cũ và các dòng mới trong cùng đề xuất', async (t) => {
  const f = defectFixture(t);
  await assert.rejects(submitDefectProposal(keeper, f.doc._id, proposal(f.item, ['1', '2'])), {
    statusCode: 400, message: 'Quantity already committed to another plan',
  });
  assert.equal(f.writes.mock.callCount(), 0);
  await submitDefectProposal(keeper, f.doc._id, proposal(f.item, ['1', '1']));
  const saved = f.writes.mock.calls[0].arguments[1].$set;
  assert.deepEqual(saved.resolutionPlans.at(-1).items.map(item => String(item.qtyBase)), ['1', '1']);
  assert.equal(f.stock.length, 0);
});

test('UTC-DF-003 người đề xuất thiếu quyền duyệt và không thể thi hành khi chưa duyệt', async (t) => {
  const f = defectFixture(t);
  const input = { expectedVersion: 1, idempotencyKey: 'decide-defect', decision: 'APPROVE', reason: note };
  await assert.rejects(decideDefect(keeper, f.doc._id, input), { statusCode: 403 });
  await assert.rejects(executeDefect(keeper, f.doc._id, {
    expectedVersion: 1, idempotencyKey: 'execute-defect', evidenceIds: [String(evidenceId)], note,
  }), { statusCode: 400, message: 'Chưa có phương án duyệt' });
  assert.equal(f.writes.mock.callCount(), 0);
  assert.equal(f.stock.length, 0);
  assert.equal(f.doc.holds[0].status, 'ACTIVE');
});

test('UTC-DF-004 hàng lỗi chặn trong kiểm kê không tham gia đề xuất xử lý thường', async (t) => {
  const f = defectFixture(t, 'KK-KTEST-261211-000001');
  assert.equal(quantityProgress('defects', f.doc)[0].proposable, '0');
  await assert.rejects(submitDefectProposal(keeper, f.doc._id, proposal(f.item, ['1'])), {
    statusCode: 400, message: 'No ordinary unresolved hold',
  });
  assert.equal(f.writes.mock.callCount(), 0);
  assert.equal(f.doc.holds[0].status, 'ACTIVE');
});
