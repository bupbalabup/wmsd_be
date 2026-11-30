import test from 'node:test';
import assert from "node:assert/strict";
import * as stock from "../src/modules/warehouse-stock/service.js";
import mongoose from "mongoose";
import * as m from "../src/models/runtime.js";
import jwt from "jsonwebtoken";
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("InventoryMovement integration", { skip: process.env.RUN_HIEUDT_ITER1 !== '1' }, async t => {
  await openTestDatabase(t, 27326, 'wireframe');

  const size = { lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' };
  const [wa, wb] = await m.Warehouse.create([{ code: 'A', name: 'Kho A', ...size }, { code: 'B', name: 'Kho B', ...size }]);
  const [owner, a, b, sales] = await createActors([
    { username: 'owner', role: 'OWNER', warehouse: wa },
    { username: 'source', role: 'WAREHOUSE', warehouse: wa },
    { username: 'destination', role: 'WAREHOUSE', warehouse: wb },
    { username: 'sales', role: 'SALES', warehouse: wa },
  ]);
  const location = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse._id, code, name: code, locationType, isPickable: locationType === 'STORAGE',
    usableLengthMm: '5000', usableWidthMm: '5000',
  });
  const source = await location(wa, 'SRC', 'STORAGE');
  const stage = await location(wa, 'STAGE', 'STAGING');
  const receiving = await location(wb, 'IN', 'RECEIVING');
  const storage = await location(wb, 'STORE', 'STORAGE');
  const quarantine = await location(wb, 'Q', 'QUARANTINE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TEST', name: 'Test' });
  const product = await m.Product.create({
    sku: 'TILE', name: 'Gạch thử', manufacturerCode: 'TEST', categoryId: category._id, color: 'White',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
  });
  const batch = await m.ProductBatch.create({
    productId: product._id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED', piecesPerCarton: 4,
    cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
  });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source._id });
  const balance = await m.InventoryBalance.create({
    holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '40', version: 0,
    packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: 10, quantityBase: '40', createdBy: a._id,
      packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }],
  });

  const key=()=>new mongoose.Types.ObjectId().toString();

  const page={page:1,limit:20};

  const denied = operation => assert.rejects(operation, { statusCode: 403 });

  const missing = operation => assert.rejects(operation, { statusCode: 404 });

  const invalid = operation => assert.rejects(operation, { statusCode: 400 });

  const noRead = () => ({ ...a.toObject(), roleId: { code: 'CUSTOM', isActive: true, permissionIds: [] } });

  let server;

  async function readApi(path) {
    if (!server) {
      process.env.JWT_SECRET = 'isolated-round1-test-secret'; // gitleaks:allow (test fixture, not a real secret)
      const { default: app } = await import('../src/app.js');
      server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
    }
    const token = jwt.sign({ userId: a.id }, process.env.JWT_SECRET);
    return fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
      headers: { authorization: 'Bearer ' + token },
    });
  }
  t.after(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

  await t.test('UC-64 Filter inventory by lot, quality and owner within warehouse scope',async()=>{
    const q={...page,batchId:batch.id,quality:'GOOD',ownerType:'STORE'};
    assert.equal((await stock.inventory(a,q)).total,1);
    assert.equal((await stock.inventory(b,q)).total,0);
    assert.equal((await stock.inventory(a,{...q,quality:'DAMAGED'})).total,0);
  });

  await t.test('UC-65 Read physical, usable and available quantities and check access',async()=>{
    const row=await stock.inventoryDetail(a,balance.id);
    for(const k of ['physicalQtyBase','availableQtyBase','usableQtyBase'])assert.equal(row[k],'40');
    await assert.rejects(stock.inventoryDetail(b,balance.id));
  });

  await t.test('UC-64 ALT Filter inventory for an absent product', async () => {
    const result = await stock.inventory(a, { ...page, productId: key() });
    assert.equal(result.total, 0);
    assert.deepEqual(result.items, []);
  });

  await t.test('UC-64 AUTH Query inventory without inventory read permission', async () => {
    await denied(stock.inventory(noRead(), page));
  });

  await t.test('UC-65 ERR Open a nonexistent balance', async () => {
    await missing(stock.inventoryDetail(a, key()));
  });

  await t.test('UC-65 AUTH Read the same balance as Sales', async () => {
    const row = await stock.inventoryDetail(sales, balance.id);
    assert.equal(row.physicalQtyBase, undefined);
    assert.ok(row.availableQtyBase !== undefined);
  });

  await t.test('UC-64 HTTP Reject an invalid inventory lot identifier', async () => {
    const response = await readApi('/inventory?batchId=bad-id');
    assert.equal(response.status, 400);
  });
});
