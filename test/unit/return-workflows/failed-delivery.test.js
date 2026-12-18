import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { createFailedDelivery, receiveFailedDelivery } from '../../../src/modules/return-workflows/native.service.js';
import { failedReceiptSchema } from '../../../src/modules/return-workflows/native.validation.js';
import { captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, mockIntakeCatalogue } from '../../helpers/unit-stock.js';

const keeper = actor('WAREHOUSE');
const note = 'Khách chưa nhận';
const attachment = { storageKey: 'fixture/failed', checksum: 'c'.repeat(64), mediaType: 'image/png', sizeBytes: 12, originalName: 'failure.png' };

test('UTC-FD-001 nguồn giao thất bại lịch sử chỉ nhận trong hạn mức còn lại', async (t) => {
  const salesItem = baseLine('5');
  const requestItem = baseLine('5', { details: { customerRequestLineId: salesItem._id } });
  const deliveryItem = baseLine('5', { details: { issueRequestLineId: requestItem._id } });
  const issueItem = baseLine('5', { lotId: lot._id, lineKind: 'SALES_GOODS_ISSUE', details: { outboundDeliveryLineId: deliveryItem._id } });
  const issue = new models.SalesGoodsIssue({
    _id: 'PXK-KTEST-261211-000001', workflowStatus: 'POSTED',
    header: { warehouseId: warehouse._id }, items: [issueItem],
  });
  const requestId = id();
  const itemList = item => ({ id: (key) => String(key) === String(item._id) ? item : null });
  mockCommand(t, keeper);
  mockIntakeCatalogue(t);
  mockDocumentNumbers(t, warehouse, [models.FailedDelivery]);
  read(t, models.SalesGoodsIssue, 'findOne', issue);
  read(t, models.DeliveryOrder, 'findOne', { header: { issueRequestId: requestId }, items: itemList(deliveryItem) });
  read(t, models.WarehouseIssueRequest, 'findOne', { _id: requestId, header: { customerRequestId: id() }, items: itemList(requestItem) });
  read(t, models.CustomerRequest, 'findById', { items: itemList(salesItem), deliveryConfirmations: [
    { workflowStatus: 'CONFIRMED', items: [{ qtyBase: '2', details: { salesIssueLineId: issueItem._id } }] },
  ] });
  read(t, models.ReturnSourceLock, 'updateOne', { matchedCount: 1 });
  read(t, models.StockTransaction, 'find', [{ _id: id(), movements: [{ sourceLineId: issueItem._id, fromBalanceId: id(), quantityBase: '5' }] }]);
  read(t, models.StockTransaction, 'findOne', null);
  read(t, models.ReturnQuantityClaim, 'find', [{ claimedQtyBase: '1', events: [] }]);
  const saves = captureSaves(t, models.FailedDelivery);
  const claims = captureSaves(t, models.ReturnQuantityClaim);
  captureSaves(t, models.Attachment);
  const input = { idempotencyKey: 'failed-delivery', warehouseId: String(warehouse._id), note };
  const line = { salesIssueLineId: String(issueItem._id) };
  await assert.rejects(createFailedDelivery(keeper, { ...input, lines: [{ ...line, qtyBase: '3' }] }, attachment), {
    statusCode: 400, message: 'Vượt lượng đã xuất chưa khách nhận',
  });
  assert.deepEqual([saves.length, claims.length], [0, 0]);
  const result = await createFailedDelivery(keeper, { ...input, lines: [{ ...line, qtyBase: '2' }] }, attachment);
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(String(claims[0].claimedQtyBase), '2');
});

test('UTC-FD-002 phiếu nhập hàng chưa giao thiếu bằng chứng bị từ chối', async (t) => {
  const doc = new models.FailedDelivery({
    _id: 'PGTB-KTEST-261211-000001', workflowStatus: 'INSPECTED', version: 1, header: { warehouseId: warehouse._id },
  });
  const input = { idempotencyKey: 'receive-no-evidence', expectedVersion: 1, note,
    lines: [{ lineId: String(id()), qtyBase: '1', qualityCode: 'GOOD' }] };
  assert.equal(failedReceiptSchema.safeParse({ params: { id: doc._id }, body: input }).success, false);
  mockCommand(t, keeper);
  read(t, models.FailedDelivery, 'findById', doc);
  const writes = captureVersionWrites(t, models.FailedDelivery);
  const receipts = captureSaves(t, models.FailedDeliveryReceipt);
  const movements = captureSaves(t, models.StockTransaction);
  const claims = t.mock.method(models.ReturnQuantityClaim, 'updateOne', async () => assert.fail('Không được sửa hạn mức'));
  await assert.rejects(receiveFailedDelivery(keeper, doc._id, input), {
    statusCode: 400, message: 'Cần chứng cứ đã tải lên',
  });
  assert.deepEqual([writes.mock.callCount(), receipts.length, movements.length, claims.mock.callCount()], [0, 0, 0, 0]);
});
