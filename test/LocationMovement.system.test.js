import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import * as m from '../src/models/runtime.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';
import { startSystemApi } from './helpers/system-api.js';

for (const whole of [true, false]) {
test(whole ? 'BF03 main workflow: move eight cartons, release source and conserve lot stock'
  : 'BF03 alternate: relocate one carton and retain the source load', { skip: process.env.RUN_WAREHOUSE_SYSTEM_TESTS !== '1' }, async t => {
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
    usableLengthMm: '1400', usableWidthMm: '1400',
    ...(locationType === 'STORAGE' && { rack: { code:code.startsWith('K01')?'K01':'K02', level: 1, bay: code.startsWith('K01')?1:3, heightMm: '1200', liftMm: '100' } }),
  });
  const source = await bin(sourceWarehouse, 'K01-T01-O01', 'STORAGE');
  const destination = await bin(sourceWarehouse, 'K02-T01-O03', 'STORAGE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  const product = await m.Product.create({ sku: 'TILE', name: 'Tile', manufacturerCode: 'T1', categoryId: category.id,
    color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  const batch = await m.ProductBatch.create({ productId: product.id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED',
    stacking: { cartonsPerLayer: 4, maxLayers: 2, lengthMm: '1300', widthMm: '1300', baseHeightMm: '150', layerHeightMm: '50' },
    piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source.id });
  const balance = await m.InventoryBalance.create({ holdingPointId: point.id, batchId: batch.id, qualityStatus: 'GOOD',
    ownerType: 'STORE', quantityBase: '32', version: 0, packagingPortions: [{ packagingState: 'SEALED',
      sealedPackCount: 8, quantityBase: '32', createdBy: worker.id, packagingSnapshot: { packageUnit: 'BOX',
        baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }] });

  const login = await startSystemApi(t);
  const sender = await login('sender', password);
  const moveQty = whole ? '32' : '4';
  const created = await sender.post('/location-movements', {
    warehouseId: sourceWarehouse.id, reason: 'Restock destination',
    lines: [{ sourceBalanceId: balance.id, sourceBalanceVersion: balance.version, toLocationId: destination.id, enteredUnit: 'PIECE', enteredQty: moveQty }],
  });
  const path = '/location-movements/' + encodeURIComponent(created.id);
  const order = await sender.get(path);
  assert.equal(order.workflowStatus, 'OPEN');
  assert.equal((await sender.get('/warehouse-locations/' + source.id)).stock[0].quantityBase, '32');
  await sender.post(path + '/confirm', {
    expectedVersion: order.version, lines: [{ lineId: order.items[0]._id, actualQtyBase: moveQty }],
  });
  const completed = await sender.get(path);
  assert.equal(completed.workflowStatus, 'CONFIRMED');
  assert.equal(completed.transactions.length, 1);
  const remaining = (await sender.get('/warehouse-locations/' + source.id)).stock;
  if (whole) assert.deepEqual(remaining, []);
  else assert.equal(remaining[0].quantityBase, '28');
  const detail = await sender.get('/warehouse-locations/' + destination.id);
  const stored = detail.stock;
  assert.equal(stored[0].cartons,whole ? 8 : 1);
  assert.equal(detail.capacity.occupiedMm3,String(1300 * 1300 * (whole ? 250 : 200)));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].batch, 'LOT');
  assert.equal(stored[0].quantityBase, moveQty);
  if (whole && process.env.RACK_UI_EVIDENCE) {
    const { verifyRackScene } = await import('./helpers/rack-scene.js');
    await verifyRackScene({ warehouse: sourceWarehouse, source, destination, password, api: sender.baseUrl });
  }
});
}
