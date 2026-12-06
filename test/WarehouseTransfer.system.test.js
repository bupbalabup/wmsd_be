import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import * as m from '../src/models/runtime.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';
import { startSystemApi } from './helpers/system-api.js';

for (const oversized of [false, true]) {
test(oversized ? 'BF04 putaway with acknowledged clearance warning' : 'BF04 main workflow: request, approve, dispatch, pick, receive and put away one carton', { skip: process.env.RUN_WAREHOUSE_SYSTEM_TESTS !== '1' }, async t => {
  await openTestDatabase(t, 27326, 'wireframe');
  const password = randomUUID();
  const passwordHash = await bcrypt.hash(password, 4);
  const size = { lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' };
  const sourceWarehouse = await m.Warehouse.create({ code: 'A', name: 'Kho A', ...size });
  const targetWarehouse = await m.Warehouse.create({ code: 'B', name: 'Kho B', ...size });
  const [worker] = await createActors([
    { username: 'sender', role: 'WAREHOUSE', warehouse: sourceWarehouse, passwordHash },
    { username: 'owner', role: 'OWNER', warehouse: sourceWarehouse, passwordHash },
    { username: 'receiver', role: 'WAREHOUSE', warehouse: targetWarehouse, passwordHash },
  ]);
  const bin = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse.id, code, name: code, locationType, isPickable: locationType === 'STORAGE',
    usableLengthMm: '1400', usableWidthMm: '1400',
    ...(locationType === 'STORAGE' && { rack: { code, level: 1, bay: 1, heightMm: '350', liftMm: '100' } }),
  });
  const source = await bin(sourceWarehouse, 'SRC', 'STORAGE');
  const stage = await bin(sourceWarehouse, 'STAGE', 'STAGING');
  const inbound = await bin(targetWarehouse, 'IN', 'RECEIVING');
  const destination = await bin(targetWarehouse, 'DST', 'STORAGE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  const product = await m.Product.create({ sku: 'TILE', name: 'Tile', manufacturerCode: 'T1', categoryId: category.id,
    color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  const batch = await m.ProductBatch.create({ productId: product.id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED',
    stacking: { cartonsPerLayer: 2, maxLayers: 2, lengthMm: '1300', widthMm: '1300', baseHeightMm: '150', layerHeightMm: '50' },
    piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source.id });
  const balance = await m.InventoryBalance.create({ holdingPointId: point.id, batchId: batch.id, qualityStatus: 'GOOD',
    ownerType: 'STORE', quantityBase: '12', version: 0, packagingPortions: [{ packagingState: 'SEALED',
      sealedPackCount: 3, quantityBase: '12', createdBy: worker.id, packagingSnapshot: { packageUnit: 'BOX',
        baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }] });

  const login = await startSystemApi(t);
  const sender = await login('sender', password);
  const owner = await login('owner', password);
  const receiver = await login('receiver', password);
  const root = '/warehouse-transfers';
  const request = await sender.post(root, { sourceWarehouseId: sourceWarehouse.id, destinationWarehouseId: targetWarehouse.id,
    reason: 'Replenish destination', lines: [{ productId: product.id, enteredUnit: 'PIECE', enteredQty: '4' }] });
  const path = root + '/' + encodeURIComponent(request.id);
  const pending = await owner.get(path);
  await owner.post(path + '/review', { expectedVersion: pending.version, decision: 'APPROVE', reason: 'Stock available' });
  const approved = await sender.get(path);
  assert.equal(approved.workflowStatus, 'APPROVED');
  const dispatch = await sender.post(path + '/outbound-deliveries', { expectedVersion: approved.version,
    lines: [{ requestLineId: approved.items[0]._id, sourceBalanceId: balance.id, stagingLocationId: stage.id, qtyBase: '4' }] });
  const pick = await sender.post(root + '/documents/' + dispatch.id + '/internal-requirements', { expectedVersion: dispatch.version });
  await sender.post(root + '/tasks/' + pick.id + '/confirm', { expectedVersion: pick.version, recipientName: 'Driver' });
  const shipped = await receiver.get(root + '/dispatches/' + dispatch.id);
  const receipt = await receiver.post(root + '/dispatches/' + dispatch.id + '/receipts', { expectedVersion: shipped.version,
    lines: [{ dispatchLineId: shipped.items[0]._id, locationId: inbound.id, qtyBase: '4', qualityCode: 'GOOD' }] });
  const received = (await receiver.get(path)).receipts.find(item => item.id === receipt.id);
  const putaway = await receiver.post(root + '/documents/' + receipt.id + '/internal-requirements', { expectedVersion: received.version });
  const confirmPath = root + '/tasks/' + putaway.id + '/confirm';
  const placement = { expectedVersion: putaway.version, destinations: [{ receiptLineId: received.items[0]._id,
    locationId: destination.id, ...(oversized && {measuredLoad: {lengthMm:'1300',widthMm:'1300',heightMm:'251'}}) }] };
  if (oversized) {
    await assert.rejects(receiver.post(confirmPath, placement), error => {
      assert.equal(error.data.code, 'RACK_FIT_WARNING');
      placement.acceptedRackFit = error.data.details.token;
      return true;
    });
    assert.deepEqual((await receiver.get('/warehouse-locations/' + destination.id)).stock, []);
  }
  await receiver.post(confirmPath, placement);
  const completed = await receiver.get(path);
  assert.equal(completed.workflowStatus, 'COMPLETED');
  assert.equal(completed.lineProgress[0].receivedGoodQtyBase, '4');
  assert.equal((await sender.get('/warehouse-locations/' + source.id)).stock[0].quantityBase, '8');
  assert.equal((await receiver.get('/warehouse-locations/' + destination.id)).stock[0].quantityBase, '4');
});
}
