import test from 'node:test';
import assert from 'node:assert/strict';
import * as sales from '../src/modules/sales-orders/sales-execution.service.js';
import { operationalReport } from '../src/modules/operational-reports/operational-reports.service.js';
import { exact } from '../src/models/model-utils.js';
import jwt from 'jsonwebtoken';
import * as m from '../src/models/runtime.js';
import { createSalesOrder } from '../src/modules/sales-orders/sales-create.service.js';
import { newId } from '../src/shared/utils/document-command.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test('reports read real inventory with warehouse scope and never expose prices', { skip: process.env.RUN_HIEUDT_TESTS !== '1' }, async t => {
  await openTestDatabase(t, 27018, 'hieudt-test');

  process.env.JWT_SECRET = 'isolated-hieudt-test-secret';
  const warehouse = await m.Warehouse.create({ code: 'TEST', name: 'Test', lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' });
  const [owner, worker, seller] = await createActors(['OWNER', 'WAREHOUSE', 'SALES'].map(role => ({ username: role.toLowerCase(), role, warehouse })));
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  await m.Uom.create({ code: 'BOX', name: 'Thùng' });
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  const product = await m.Product.create({ sku: 'TEST', name: 'Tile', manufacturerCode: 'TEST', categoryId: category._id, color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  const batch = await m.ProductBatch.create({ productId: product._id, manufacturerLot: 'B1', identificationStatus: 'VERIFIED', piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  const storage = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'ST', locationType: 'STORAGE', isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000' });
  const staging = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'OUT', locationType: 'STAGING', usableLengthMm: '5000', usableWidthMm: '5000' });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: storage._id });

  const customer = await m.Customer.create({ code: 'CUS', name: 'Customer', phone: '0900000000' });

  const key = () => String(newId());

  async function extraSource(quantity) {
      const loc = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: key(), locationType: 'STORAGE', isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000' });
      const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: loc._id });
      const stock = await m.InventoryBalance.create({ holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: quantity, version: 1, packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: Number(quantity) / 4, quantityBase: quantity, packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' }, createdBy: worker._id }] });
      const evidenceReceipt = jwt.sign({ actorId: String(seller._id), storageKey: 'sep490/sales-source/test', checksum: 'a'.repeat(64), mediaType: 'image/png', sizeBytes: 12, originalName: 'source.png' }, process.env.JWT_SECRET, { audience: 'sales-source-evidence', expiresIn: '1h' });
      const created = await createSalesOrder(seller, { idempotencyKey: key(), customerId: String(customer._id), neededOn: '2026-12-01T00:00:00Z', deliveryAddress: 'Test', currencyCode: 'VND', evidenceReceipt, source: { sourceSystem: 'PAPER', referenceNo: key() }, lines: [{ sourceLineKey: '1', productId: String(product._id), lotId: String(batch._id), enteredUnit: 'PIECE', quantity, unitSellingPrice: '1000' }] });
      const order = await m.SalesOrder.findById(created.id);
      const requested = await sales.createIssueRequest(seller, order._id, { idempotencyKey: key(), expectedVersion: order.version, warehouseId: String(warehouse._id), neededOn: '2026-12-01T00:00:00Z', lines: [{ lineId: String(order.items[0]._id), qtyBase: quantity }] });
      const request = await m.WarehouseIssueRequest.findById(requested.id);
      const deliveryBody = { idempotencyKey: key(), expectedVersion: request.version, issueRequestId: String(request._id), warehouseId: String(warehouse._id), plannedOn: '2026-12-01T00:00:00Z', recipientName: 'Recipient', recipientPhone: '0900000000', deliveryAddress: 'Test', lines: [{ lineId: String(request.items[0]._id), sourceBalanceId: String(stock._id), sourceBalanceVersion: stock.version, qtyBase: quantity }] };
      return { loc, stock, order, request, deliveryBody };
  }

  const { deliveryBody } = await extraSource("8");
      await sales.createDelivery(seller, deliveryBody);
      const report = await operationalReport(owner, { group: 'inventory' });
      assert.equal(report.rows.reduce((n, r) => n.plus(r.physicalQtyBase), exact('0')).toFixed(), '8');
      assert.equal(report.rows.reduce((n, r) => n.plus(r.reservedQtyBase), exact('0')).toFixed(), '8');
      const orders = await operationalReport(owner, { group: 'sales' });
      assert.equal(orders.rows.length, 1);
      assert.ok(!JSON.stringify(orders).includes('unitSellingPrice'));
      await assert.rejects(operationalReport(worker, { group: 'inventory', warehouseId: key() }));
});
