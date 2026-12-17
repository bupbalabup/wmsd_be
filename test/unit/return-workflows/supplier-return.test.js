import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { issueQuantities } from '../../../src/modules/return-workflows/native.shared.js';
import { createSupplierReturn } from '../../../src/modules/return-workflows/native.service.js';
import { captureSaves, mockCommand, mockDocumentNumbers, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, supplier, warehouse } from '../../helpers/unit-purchasing.js';
import { lot } from '../../helpers/unit-stock.js';

const accountant = actor('ACCOUNTANT');
const input = {
  idempotencyKey: 'supplier-stock-order', stockOrder: true,
  warehouseId: String(warehouse._id), supplierId: String(supplier._id), note: 'Trả hàng tồn kho',
  lines: [{ productId: String(product._id), qtyBase: '3', unitReturnPrice: '1000' }],
};

function mockPurchaseHistory(t, receivedQty) {
  const receiptLine = id();
  const receipt = { _id: 'PNM-KTEST-261211-000001', workflowStatus: 'POSTED', items: [{ _id: receiptLine, productId: product._id }] };
  const balance = { _id: id(), batchId: lot._id, quantityBase: '3' };
  mockCommand(t, accountant);
  mockDocumentNumbers(t, warehouse, [models.SupplierReturn]);
  read(t, models.Supplier, 'exists', supplier);
  read(t, models.ReturnSourceLock, 'updateOne', { matchedCount: 1 });
  read(t, models.PurchaseReceipt, 'find', [receipt]);
  read(t, models.StockTransaction, 'find', [{ _id: id(), movements: [{ sourceLineId: receiptLine, toBalanceId: balance._id, quantityBase: receivedQty }] }]);
  read(t, models.StockTransaction, 'findOne', null);
  read(t, models.Product, 'find', [product]);
  read(t, models.Product, 'findById', product);
  read(t, models.SupplierReturn, 'find', []);
  read(t, models.SupplierReturnIssue, 'find', []);
  read(t, models.WarehouseLocation, 'find', [{ _id: id() }]);
  read(t, models.StocktakeLocationLock, 'find', []);
  read(t, models.StockHoldingPoint, 'find', [{ _id: id() }]);
  read(t, models.ProductBatch, 'find', [lot]);
  read(t, models.InventoryBalance, 'find', [balance]);
  read(t, models.StockReservation, 'find', []);
  read(t, models.TransferOrder, 'find', []);
  read(t, models.DefectReport, 'find', []);
  return {
    requests: captureSaves(t, models.SupplierReturn),
    issues: captureSaves(t, models.SupplierReturnIssue), movements: captureSaves(t, models.StockTransaction),
  };
}

test('UTC-SR-001 gửi yêu cầu trả NCC trong hạn mức và chờ duyệt', async (t) => {
  const { requests, issues, movements } = mockPurchaseHistory(t, '3');
  const result = await createSupplierReturn(accountant, input);
  assert.equal(result.workflowStatus, 'PENDING_APPROVAL');
  assert.equal(String(requests[0].items[0].qtyBase), '3');
  assert.deepEqual([issues.length, movements.length], [0, 0]);
});

test('UTC-SR-003 lượng trả vượt hạn mức mua dù tồn khả dụng đủ', async (t) => {
  const { requests, issues, movements } = mockPurchaseHistory(t, '2');
  await assert.rejects(createSupplierReturn(accountant, input), {
    statusCode: 400, message: /Số lượng trả vượt hạn mức mua hoặc tồn khả dụng/,
  });
  assert.deepEqual([requests.length, issues.length, movements.length], [0, 0, 0]);
});

test('Chỉ tính lượng thực xuất trả NCC, không cộng lần chuyển ra tập kết', async (t) => {
  const line = id(), storage = id(), staging = id();
  const issue = { _id: 'PXNCC-KTEST-261217-000001', documentKind: 'GI_SUPPLIER_RETURN',
    workflowStatus: 'POSTED', items: { id: () => ({ _id: line, lotId: lot._id }) } };
  const movement = { sourceLineId: line, quantityBase: '2' };
  read(t, models.StockTransaction, 'find', [
    { _id: id(), operation: 'PACK_SR', movements: [{ ...movement, fromBalanceId: storage, toBalanceId: staging }] },
    { _id: id(), operation: 'GI_SR', movements: [{ ...movement, fromBalanceId: staging }] },
  ]);
  read(t, models.StockTransaction, 'findOne', null);
  read(t, models.InventoryBalance, 'find', [storage, staging].map(_id => ({ _id, batchId: lot._id })));
  read(t, models.ProductBatch, 'find', [{ _id: lot._id, productId: product._id }]);
  const result = await issueQuantities(issue, line);
  assert.equal(result.posted.toFixed(), '2');
  assert.deepEqual(result.lots.map(row => row.quantityBase), ['2']);
});
