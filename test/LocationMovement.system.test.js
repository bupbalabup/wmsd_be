import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import * as m from '../src/models/runtime.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';
import { startSystemApi } from './helpers/system-api.js';

test('BF03 main workflow: relocate one carton and verify both bin balances', { skip: process.env.RUN_WAREHOUSE_SYSTEM_TESTS !== '1' }, async t => {
  await openTestDatabase(t, 27326, 'wireframe');
  const password = randomUUID();
  const passwordHash = await bcrypt.hash(password, 4);
  const size = { lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' };
  const sourceWarehouse = await m.Warehouse.create({ code: 'A', name: 'Kho A', ...size });
  const [worker] = await createActors([
    { username: 'sender', role: 'WAREHOUSE', warehouse: sourceWarehouse, passwordHash },
  ]);
  const bin = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse.id, code, name: code, locationType, isPickable: locationType === 'STORAGE',
    usableLengthMm: '5000', usableWidthMm: '5000',
  });
  const source = await bin(sourceWarehouse, 'SRC', 'STORAGE');
  const destination = await bin(sourceWarehouse, 'DST', 'STORAGE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  const product = await m.Product.create({ sku: 'TILE', name: 'Tile', manufacturerCode: 'T1', categoryId: category.id,
    color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  const batch = await m.ProductBatch.create({ productId: product.id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED',
    piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source.id });
  const balance = await m.InventoryBalance.create({ holdingPointId: point.id, batchId: batch.id, qualityStatus: 'GOOD',
    ownerType: 'STORE', quantityBase: '12', version: 0, packagingPortions: [{ packagingState: 'SEALED',
      sealedPackCount: 3, quantityBase: '12', createdBy: worker.id, packagingSnapshot: { packageUnit: 'BOX',
        baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }] });

  const login = await startSystemApi(t);
  const sender = await login('sender', password);
  const created = await sender.post('/location-movements', {
    warehouseId: sourceWarehouse.id, reason: 'Restock destination',
    lines: [{ sourceBalanceId: balance.id, sourceBalanceVersion: balance.version, toLocationId: destination.id, enteredUnit: 'PIECE', enteredQty: '4' }],
  });
  const path = '/location-movements/' + encodeURIComponent(created.id);
  const order = await sender.get(path);
  assert.equal(order.workflowStatus, 'OPEN');
  assert.equal((await sender.get('/warehouse-locations/' + source.id)).stock[0].quantityBase, '12');
  await sender.post(path + '/confirm', {
    expectedVersion: order.version, lines: [{ lineId: order.items[0]._id, actualQtyBase: '4' }],
  });
  const completed = await sender.get(path);
  assert.equal(completed.workflowStatus, 'CONFIRMED');
  assert.equal(completed.transactions.length, 1);
  assert.equal((await sender.get('/warehouse-locations/' + source.id)).stock[0].quantityBase, '8');
  assert.equal((await sender.get('/warehouse-locations/' + destination.id)).stock[0].quantityBase, '4');
});
