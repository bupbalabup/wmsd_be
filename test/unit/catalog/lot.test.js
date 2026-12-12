import assert from 'node:assert/strict';
import test from 'node:test';
import { Conversion, InventoryBalance, Product, ProductBatch, StockHoldingPoint, Uom, Warehouse, WarehouseLocation } from '../../../src/models/runtime.js';
import { createLot, getLot, listLots, updateLot } from '../../../src/modules/lots/lot.service.js';
import { createLotSchema } from '../../../src/modules/lots/lot.validation.js';
import { captureCatalogueWrites, captureSaves, mockCatalogueAudit, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, staging } from '../../helpers/unit-stock.js';

const pointId = id();
const box = { _id: id(), code: 'BOX', name: 'Hộp', isCarton: true, isActive: true };
const lotInput = {
  productId: String(product._id), manufacturerLot: lot.manufacturerLot, identificationStatus: 'VERIFIED',
  tone: 'A', piecesPerCarton: 6, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
};

test('UT-MTD-CAT-17 lọc danh sách lô theo sản phẩm, số lô và kho', async (t) => {
  const user = actor();
  mockTransaction(t);
  const batches = read(t, ProductBatch, 'find', [lot]);
  read(t, ProductBatch, 'countDocuments', 1);
  const locations = read(t, WarehouseLocation, 'find', [staging]);
  read(t, StockHoldingPoint, 'find', [pointId]);
  t.mock.method(InventoryBalance, 'find', (filter) => query(filter.batchId ? [{ batchId: lot._id, quantityBase: '6' }] : [lot._id]));
  read(t, Product, 'find', [product]);
  read(t, Uom, 'find', [{ code: 'PIECE', name: 'Viên' }]);
  const result = await listLots(user, { productId: String(product._id), manufacturerLot: 'L6', warehouseId: String(warehouse._id), page: 1, limit: 10 });
  const [filter] = batches.mock.calls[0].arguments;
  assert.equal(filter.productId, String(product._id));
  assert.ok(filter.manufacturerLot.test('L6'));
  assert.deepEqual(filter._id, { $in: [lot._id] });
  assert.equal(locations.mock.calls[0].arguments[0].warehouseId, String(warehouse._id));
  assert.equal(result.items[0].hasScopedStock, true);
});

test('UT-MTD-CAT-18 chi tiết lô trả quy cách và tồn trong kho được giao', async (t) => {
  mockTransaction(t);
  read(t, ProductBatch, 'findById', lot);
  read(t, WarehouseLocation, 'find', [staging]);
  t.mock.method(StockHoldingPoint, 'find', (filter) => query(filter._id ? [{ _id: pointId, locationId: staging._id }] : [pointId]));
  const quantities = read(t, InventoryBalance, 'find', [{
    _id: id(), batchId: lot._id, holdingPointId: pointId, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: '6',
  }]);
  read(t, InventoryBalance, 'exists', { _id: id() });
  read(t, Warehouse, 'find', [warehouse]);
  read(t, Product, 'findById', product);
  read(t, Uom, 'find', [{ code: 'PIECE', name: 'Viên' }]);
  const result = await getLot(actor(), lot._id);
  assert.equal(result.id, String(lot._id));
  assert.equal(result.product.id, String(product._id));
  assert.equal(result.piecesPerCarton, 6);
  assert.deepEqual(quantities.mock.calls[0].arguments[0].holdingPointId, { $in: [pointId] });
  assert.equal(result.stock[0].warehouse.id, String(warehouse._id));
  assert.equal(result.stock[0].quantityBase, '6');
});

test('UT-MTD-CAT-19 tạo lô VERIFIED và quy đổi hộp đúng 6 viên', async (t) => {
  const user = actor();
  mockCatalogueAudit(t, user);
  read(t, Product, 'findOne', product);
  read(t, ProductBatch, 'exists', null);
  read(t, Uom, 'find', [box]);
  read(t, Conversion, 'findOne', null);
  const batches = captureSaves(t, ProductBatch);
  const conversions = captureSaves(t, Conversion);
  const result = await createLot(user, lotInput);
  assert.equal(result.productId, String(product._id));
  assert.equal(result.tone, 'A');
  assert.equal(result.piecesPerCarton, 6);
  assert.equal(String(batches[0].verifiedBy), String(user._id));
  assert.equal(String(conversions[0].productBatchId), result.id);
  assert.equal(String(conversions[0].basePerUnit), '6');
});

test('UT-MTD-CAT-20 lô xác minh phải có tông', () => {
  const { tone, ...body } = lotInput;
  const result = createLotSchema.safeParse({ body, params: {}, query: {} });
  assert.equal(result.success, false);
  assert.deepEqual(result.error.issues[0].path, ['body', 'tone']);
});

test('UT-MTD-CAT-21 mỗi hộp phải có ít nhất một viên', () => {
  const form = (piecesPerCarton) => ({ body: { ...lotInput, piecesPerCarton }, params: {}, query: {} });
  assert.equal(createLotSchema.parse(form(1)).body.piecesPerCarton, 1);
  const result = createLotSchema.safeParse(form(0));
  assert.equal(result.success, false);
  assert.deepEqual(result.error.issues[0].path, ['body', 'piecesPerCarton']);
});

test('UT-MTD-CAT-22 cập nhật ghi chú lô và giữ quy cách', async (t) => {
  const user = actor();
  const updatedAt = new Date('2026-12-11T05:00:00.000Z');
  const doc = new ProductBatch({ ...lot, tone: 'A', updatedAt });
  mockCatalogueAudit(t, user);
  read(t, ProductBatch, 'findById', doc);
  read(t, Product, 'findById', product);
  read(t, Uom, 'find', [box]);
  read(t, Conversion, 'findOne', { basePerUnit: '6', version: 1 });
  const conversions = captureSaves(t, Conversion);
  captureCatalogueWrites(t, doc);
  const result = await updateLot(user, doc._id, { expectedUpdatedAt: updatedAt.toISOString(), notes: 'Ghi chú mới' });
  assert.equal(result.id, String(doc._id));
  assert.equal(result.notes, 'Ghi chú mới');
  assert.equal(result.piecesPerCarton, 6);
  assert.equal(conversions.length, 0);
});
