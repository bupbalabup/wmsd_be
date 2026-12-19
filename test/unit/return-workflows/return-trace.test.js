import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { createHistoricalSource, recordExternalReference, traceLot } from '../../../src/modules/return-workflows/native.read.js';
import { traceRecordsSchema } from '../../../src/modules/return-workflows/native.validation.js';
import { traceRecords } from '../../../src/modules/return-workflows/native.trace.js';
import { captureSaves, captureVersionWrites, mockCommand, mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot } from '../../helpers/unit-stock.js';

test('trace filters validate the date range and apply before pagination', async t => {
  const parse = query => traceRecordsSchema.parse({ params: { id: String(lot._id) }, query }).query;
  const query = parse({ section: 'documents', q: ' PX. ', kind: 'GI_SALE', status: 'POSTED', from: '2026-12-17', to: '2026-12-17', page: 2 });
  assert.equal(query.q, 'PX.');
  assert.throws(() => parse({ ...query, to: '2026-12-16' }));
  assert.throws(() => parse({ ...query, q: 'x'.repeat(121) }));
  read(t, models.ProductBatch, 'findById', lot);
  const scan = t.mock.method(models.PurchaseOrder, 'aggregate', async () => [{ modelIndex: 0, _id: 'PX.1', itemIds: [] }]);
  await traceRecords(actor('WAREHOUSE', [warehouse._id]), String(lot._id), query);
  const pipeline = scan.mock.calls.at(-1).arguments[0];
  const items = pipeline.at(-1).$facet.items;
  assert.equal(items[0].$match.documentNo.$regex, 'PX\\.');
  assert.equal(items[0].$match.traceDate.$gte.toISOString(), '2026-12-16T17:00:00.000Z');
  assert.equal(items[0].$match.traceDate.$lt.toISOString(), '2026-12-17T17:00:00.000Z');
  assert.deepEqual(items[0], pipeline.at(-1).$facet.count[0]);
  assert.equal(items.at(-2).$skip, 10);
});

const accountant = actor('ACCOUNTANT');
const evidenceId = id();
const attachment = { storageKey: 'fixture/evidence', checksum: 'a'.repeat(64), mediaType: 'image/png', sizeBytes: 12, originalName: 'fixture.png' };
const date = new Date('2026-11-27T03:00:00Z');
const historical = {
  idempotencyKey: 'verify-history', sourceSystem: 'LEGACY', referenceNo: 'SHIP-01', referenceDate: date,
  correlationId: 'legacy-shipment-01', customerName: 'Khách thử', warehouseId: String(warehouse._id),
  lines: [{ productId: String(product._id), lotId: String(lot._id), qtyBase: '5', baseUnitsPerUnit: '1', enteredUnit: 'Viên' }],
};
const traceModels = [
  models.PurchaseOrder, models.GoodsArrival, models.GoodsInspection, models.PurchaseReceipt,
  models.OtherGoodsReceipt, models.SupplierReturn, models.SupplierReturnIssue, models.CustodyReceipt,
  models.CustodyRelease, models.DefectReport, models.CustomerReturn, models.CustomerReturnReceipt,
  models.FailedDelivery, models.FailedDeliveryReceipt, models.SalesGoodsIssue, models.TransferOrder,
  models.StockQualityChange, models.StockScrapRecord,
];

test('UTC-RT-001 truy vết nối phiếu nhập, xuất, trả hàng, biến động và chứng cứ', async (t) => {
  mockTransaction(t);
  read(t, models.ProductBatch, 'findById', lot);
  for (const model of traceModels) read(t, model, 'find', []);
  const docs = [models.PurchaseReceipt, models.SalesGoodsIssue, models.CustomerReturnReceipt].map((model, i) => {
    const item = baseLine(String(i + 1), { lotId: lot._id });
    const doc = { _id: `DOC-${i}`, header: {}, items: [item] };
    read(t, model, 'find', [doc]);
    return doc;
  });
  const movement = { sourceLineId: docs[2].items[0]._id, quantityBase: '2' };
  read(t, models.StockTransaction, 'find', [{ movements: [movement, { sourceLineId: id(), quantityBase: '9' }] }]);
  read(t, models.Attachment, 'find', [{ _id: evidenceId, originalName: 'fixture.png', ownerDocumentId: docs[2]._id }]);
  read(t, models.AuditLog, 'find', [{ action: 'RECEIVE_CR', occurredAt: date, actorId: accountant._id }]);
  read(t, models.StockReservation, 'find', []);
  const result = await traceLot(actor('OWNER'), String(lot._id));
  assert.deepEqual(result.documents.map(doc => doc._id).sort(), docs.map(doc => doc._id));
  assert.deepEqual(result.movements.map(row => row.quantityBase), ['2']);
  assert.equal(result.evidence[0].ownerDocumentId, docs[2]._id);
  assert.equal(result.history[0].action, 'RECEIVE_CR');
  assert.equal(result.history[0].occurredAt, date.toISOString());
});

test('UTC-RT-002 giới hạn truy vết theo kho hiện hành và quyền đọc', async (t) => {
  mockTransaction(t);
  const batch = read(t, models.ProductBatch, 'findById', lot);
  const scan = t.mock.method(models.PurchaseOrder, 'aggregate', async () => []);
  const query = { section: 'documents', page: 1, limit: 10 };
  await assert.rejects(traceRecords(actor('SALES'), String(lot._id), query), { statusCode: 403 });
  assert.equal(batch.mock.callCount(), 0);
  for (const warehouseIds of [[warehouse._id], []]) {
    const result = await traceRecords(actor('WAREHOUSE', warehouseIds), String(lot._id), query);
    assert.deepEqual(result.items, []);
    const [pipeline] = scan.mock.calls.at(-1).arguments;
    assert.deepEqual(pipeline[0].$match['header.warehouseId'].$in, warehouseIds);
    for (const { $unionWith } of pipeline.filter(stage => stage.$unionWith)) {
      assert.deepEqual($unionWith.pipeline[0].$match['header.warehouseId'].$in, warehouseIds);
    }
  }
});

test('UTC-RT-003 xác minh nguồn lịch sử lưu liên kết lô và tệp chứng cứ', async (t) => {
  mockCommand(t, accountant);
  read(t, models.ExternalReference, 'find', []);
  read(t, models.CustomerRequest, 'exists', null);
  read(t, models.ProductBatch, 'findOne', lot);
  read(t, models.Product, 'findById', product);
  const references = captureSaves(t, models.ExternalReference);
  const evidence = captureSaves(t, models.Attachment);
  const issues = captureSaves(t, models.SalesGoodsIssue);
  const movements = captureSaves(t, models.StockTransaction);
  await createHistoricalSource(accountant, historical, attachment);
  assert.equal(references[0].status, 'VERIFIED');
  assert.equal(String(references[0].verifiedBy), String(accountant._id));
  assert.equal(String(references[0].items[0].lotId), String(lot._id));
  assert.equal(String(references[0].evidenceIds[0]), String(evidence[0]._id));
  assert.deepEqual([issues.length, movements.length], [0, 0]);
});

test('UTC-RT-004 thiếu tệp chứng cứ thì không xác minh nguồn lịch sử', async (t) => {
  mockTransaction(t);
  const references = captureSaves(t, models.ExternalReference);
  await assert.rejects(createHistoricalSource(accountant, historical), {
    statusCode: 400, message: 'Historical verification requires an uploaded file',
  });
  assert.equal(references.length, 0);
});

function mockReference(t, prior = [], duplicate = false) {
  mockCommand(t, accountant);
  const line = baseLine('5', { lotId: lot._id });
  const doc = new models.SalesGoodsIssue({
    _id: 'PXK-KTEST-261127-000001', documentNo: 'PXK-KTEST-261127-000001', workflowStatus: 'POSTED', version: 1,
    createdBy: id(), header: { warehouseId: warehouse._id, issueKind: 'SALE', referenceNo: 'SALE-01' }, items: [line],
  });
  read(t, models.SalesGoodsIssue, 'exists', { _id: doc._id });
  read(t, models.SalesGoodsIssue, 'findById', doc);
  read(t, models.Attachment, 'find', [{ _id: evidenceId }]);
  read(t, models.ExternalReference, 'find', prior.map(qty => ({ items: [{ lineKey: String(line._id), eligibleQty: qty }] })));
  read(t, models.ProductBatch, 'findById', lot);
  const writes = captureVersionWrites(t, models.SalesGoodsIssue);
  const movements = captureSaves(t, models.StockTransaction);
  const saves = duplicate ? null : captureSaves(t, models.ExternalReference);
  if (duplicate) t.mock.method(models.ExternalReference.prototype, 'save', async () => {
    throw Object.assign(new Error('Duplicate reference'), { code: 11000, keyPattern: { correlationId: 1 } });
  });
  const input = {
    idempotencyKey: 'record-reference', expectedVersion: 1, documentId: doc._id, evidenceId: String(evidenceId),
    sourceSystem: 'BILLING', referenceKind: 'CREDIT_NOTE', referenceNo: 'CN-01', referenceDate: date,
    correlationId: 'credit-note-01', status: 'RECORDED', lines: [{ lineId: String(line._id), qtyBase: '3' }],
  };
  return { doc, input, saves, writes, movements };
}

test('UTC-RT-005 ghi tham chiếu ngoài vào đúng lượng và chứng từ nguồn', async (t) => {
  const f = mockReference(t);
  const result = await recordExternalReference(accountant, f.input);
  const [record] = f.saves;
  assert.equal(record.referenceKind, 'CREDIT_NOTE');
  assert.equal(String(record.items[0].eligibleQty), '3');
  assert.equal(result.resultRefs[0].documentId, String(record._id));
  assert.equal(String(f.writes.mock.calls[0].arguments[1].$set.externalReferenceIds[0]), String(record._id));
  assert.equal(f.movements.length, 0);
});

test('UTC-RT-006 từ chối lượng tham chiếu vượt phần còn lại và chặn bản ghi trùng', async (t) => {
  const over = mockReference(t, ['4']);
  await assert.rejects(recordExternalReference(accountant, over.input), { statusCode: 400, message: 'Vượt lượng nguồn' });
  assert.equal(over.saves.length, 0);
  assert.equal(over.writes.mock.callCount(), 0);

  const duplicate = mockReference(t, [], true);
  await assert.rejects(recordExternalReference(accountant, duplicate.input), error => error.code === 11000 || error.statusCode === 409);
  assert.equal(duplicate.writes.mock.callCount(), 0);
});
