import test from 'node:test';
import assert from "node:assert/strict";
import * as m from "../src/models/runtime.js";
import * as moves from "../src/modules/location-movements/location-movement.service.js";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("LocationMovement integration", { skip: process.env.RUN_HIEUDT_ITER1 !== '1' }, async t => {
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

  const bin=()=>({idempotencyKey:key(),warehouseId:wa.id,code:'NEW',name:'New bin',areaCode:'A',locationType:'STORAGE',isActive:true,isPickable:true,usableLengthMm:'2000',usableWidthMm:'2000'});

  const denied = operation => assert.rejects(operation, { statusCode: 403 });

  const missing = operation => assert.rejects(operation, { statusCode: 404 });

  const invalid = operation => assert.rejects(operation, { statusCode: 400 });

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

  let moveId;
  let sourceVersion = balance.version;

  const relocation = enteredQty => ({
    idempotencyKey: key(), warehouseId: wa.id, reason: 'Round 1 relocation',
    lines: [{ sourceBalanceId: balance.id, sourceBalanceVersion: sourceVersion, toLocationId: stage.id, enteredUnit: 'PIECE', enteredQty }],
  });

  await t.test('BF03 main workflow: create, find, inspect and confirm a relocation', async () => {
    const result=await moves.createLocationMovement(a,{idempotencyKey:key(),warehouseId:wa.id,reason:'Round 1 relocation',lines:[{sourceBalanceId:balance.id,sourceBalanceVersion:0,toLocationId:stage.id,enteredUnit:'PIECE',enteredQty:'4'}]});
    moveId=result.id;
    const createdOrder=await m.TransferOrder.findById(moveId);
    assert.equal(createdOrder.workflowStatus,'OPEN');
    assert.equal(String(createdOrder.items[0].qtyBase),'4');
    assert.equal(await m.StockTransaction.countDocuments(),0);

    const q={...page,q:'LOT',status:'OPEN'};
    assert.equal((await moves.listLocationMovements(a,q)).items[0].id,moveId);
    assert.equal((await moves.listLocationMovements(b,q)).items.length,0);

    const row=await moves.getLocationMovement(a,moveId);
    assert.equal(String(row.items[0].details.fromLocationId),source.id);
    assert.equal(String(row.items[0].details.toLocationId),stage.id);
    assert.equal(row.transactions.length,0);

    const open = await moves.getLocationMovement(a, moveId);
    await moves.confirmLocationMovement(a, moveId, {
      idempotencyKey: key(), expectedVersion: open.version,
      lines: [{ lineId: open.items[0]._id, actualQtyBase: '4' }],
    });
    const confirmed = await moves.getLocationMovement(a, moveId);
    assert.equal(confirmed.workflowStatus, 'CONFIRMED');
    assert.equal(confirmed.transactions.length, 1);
    const remaining = await m.InventoryBalance.findById(balance.id);
    assert.equal(String(remaining.quantityBase), '36');
    const destinationPoint = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: stage.id }).orFail();
    const destination = await m.InventoryBalance.findOne({ holdingPointId: destinationPoint.id, batchId: batch.id }).orFail();
    assert.equal(String(destination.quantityBase), '4');
    const bins = await m.WarehouseLocation.distinct('_id', { warehouseId: wa.id });
    const points = await m.StockHoldingPoint.distinct('_id', { type: 'LOCATION', locationId: { $in: bins } });
    const [warehouseTotal] = await m.InventoryBalance.aggregate([
      { $match: { holdingPointId: { $in: points } } },
      { $group: { _id: null, quantity: { $sum: '$quantityBase' } } },
    ]);
    assert.equal(String(warehouseTotal.quantity), '40');
    sourceVersion = remaining.version;
  });

  await t.test('UC-68 ALT Search relocations for a nonexistent lot', async () => {
    const result = await moves.listLocationMovements(a, { ...page, q: 'ABSENT-LOT' });
    assert.equal(result.total, 0);
    assert.deepEqual(result.items, []);
  });

  await t.test('UC-68 AUTH Filter relocations explicitly for an unassigned warehouse', async () => {
    await denied(moves.listLocationMovements(b, { ...page, warehouseId: wa.id }));
  });

  await t.test('UC-69 ERR Open a nonexistent relocation', async () => {
    await missing(moves.getLocationMovement(a, key()));
  });

  await t.test('UC-69 AUTH Open an existing relocation from another warehouse', async () => {
    await denied(moves.getLocationMovement(b, moveId));
  });

  await t.test('UC-70 ERR Request a relocation larger than physical stock', async () => {
    const before = await m.TransferOrder.countDocuments();
    await invalid(moves.createLocationMovement(a, relocation('400')));
    assert.equal(await m.TransferOrder.countDocuments(), before);
  });

  await t.test('UC-70 AUTH Create a relocation in A as a worker assigned to B', async () => {
    const before = await m.TransferOrder.countDocuments();
    await denied(moves.createLocationMovement(b, relocation('4')));
    assert.equal(await m.TransferOrder.countDocuments(), before);
  });

  await t.test('UC-70 LOCK Create a relocation from a stocktake-locked bin', async () => {
    const before = await m.TransferOrder.countDocuments();
    const lock = await m.StocktakeLocationLock.create({ stocktakeId: key(), locationId: source.id, scopeVersion: 1, lockedAt: new Date(), lockedBy: a._id, status: 'LOCKED' });
    try {
      await invalid(moves.createLocationMovement(a, relocation('4')));
      assert.equal(await m.TransferOrder.countDocuments(), before);
    } finally {
      await lock.deleteOne();
    }
  });

  await t.test('UC-68 HTTP Reject invalid pagination on the relocation list', async () => {
    const response = await readApi('/location-movements?page=0');
    assert.equal(response.status, 400);
  });
});
