import test from 'node:test';
import assert from "node:assert/strict";
import * as m from "../src/models/runtime.js";
import * as stock from "../src/modules/warehouse-stock/service.js";
import { saveLayout } from "../src/modules/warehouse-stock/layout.js";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("WarehouseLocation integration", { skip: process.env.RUN_HIEUDT_ITER1 !== '1' }, async t => {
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

  let roundOneWarehouseId;

  const readWarehouse = () => m.Warehouse.findById(roundOneWarehouseId);

  const warehouseBody = () => ({
    code: 'R1NEW', name: 'Round 1 warehouse', lengthMm: '10000',
    widthMm: '10000', clearHeightMm: '3000', isActive: true, idempotencyKey: key(),
  });

  const edit = async name => ({...warehouseBody(),code:'R1NEW',name,expectedUpdatedAt:(await readWarehouse()).updatedAt.toISOString()});

  const layout = {points:[{x:0,y:0},{x:10,y:0},{x:10,y:10},{x:0,y:10}],height:3,doors:[],functions:[{id:'staging',name:'Staging'}]};

  const layoutBody = async () => ({layout,apply:true,expectedUpdatedAt:(await readWarehouse()).updatedAt.toISOString()});

  await t.test('UC-55 List assigned warehouses and compare with Owner scope',async()=>{
    const staff=await stock.warehouseList(a);
     assert.deepEqual(staff.items.map(r=>r.code),['A']);
     assert.equal(staff.items[0].locationCount,2);
     assert.equal((await stock.warehouseList(owner)).total,2);
  });

  await t.test('UC-57 Read capacity, active status and lot-level stock at SRC',async()=>{
    const row=await stock.locationDetail(a,source.id);
     assert.ok(row.capacity);
     assert.equal(row.isActive,true);
     assert.equal(row.stock[0].batch,'LOT');
     assert.equal(row.stock[0].quantityBase,'40');
  });

  await t.test('UC-61 Create an empty storage bin and replay the same request',async()=>{
    const body={...bin(),idempotencyKey:key()};
     const result=await stock.saveLocation(owner,null,body);
     const newBin=result.id;
     assert.equal((await stock.saveLocation(owner,null,body)).id,newBin);
     assert.equal(await m.WarehouseLocation.countDocuments({code:'NEW'}),1);
  });

  await t.test('UC-55 ALT List warehouses for staff with no assignments', async () => {
    const result = await stock.warehouseList({ ...a.toObject(), warehouseIds: [] });
    assert.deepEqual(result.items, []);
    assert.equal(result.total, 0);
  });

  await t.test('UC-55 AUTH Read catalogue without warehouse read permission', async () => {
    await denied(stock.warehouseList(noRead()));
  });

  await t.test('UC-57 ERR Read a nonexistent storage location', async () => {
    await missing(stock.locationDetail(a, key()));
  });

  await t.test('UC-57 AUTH Read SRC using a worker assigned only to B', async () => {
    await denied(stock.locationDetail(b, source.id));
  });

  await t.test('UC-61 ERR Create a location under a nonexistent warehouse', async () => {
    await invalid(stock.saveLocation(owner, null, { ...bin(), warehouseId: key(), code: 'NO-WH' }));
    assert.equal(await m.WarehouseLocation.countDocuments({ code: 'NO-WH' }), 0);
  });

  await t.test('UC-61 AUTH Create a bin as Warehouse Staff', async () => {
    await denied(stock.saveLocation(a, null, { ...bin(), code: 'NO-GRANT' }));
    assert.equal(await m.WarehouseLocation.countDocuments({ code: 'NO-GRANT' }), 0);
  });

  await t.test('UC-55 HTTP Reject page zero at the catalogue endpoint', async () => {
    const response = await readApi('/warehouse-catalogue?page=0');
    assert.equal(response.status, 400);
  });

  await t.test('UC-56 BASE Read warehouse A with its assigned storage locations', async () => {
    const row = await stock.warehouseDetail(a, wa.id);
    assert.equal(row.code, 'A');
    assert.deepEqual(row.locations.map(location => location.code), ['NEW', 'SRC', 'STAGE']);
  });

  await t.test('UC-56 ERR Read a nonexistent warehouse', async () => {
    await missing(stock.warehouseDetail(owner, key()));
  });

  await t.test('UC-56 AUTH Read warehouse A as a worker assigned to B', async () => {
    await denied(stock.warehouseDetail(b, wa.id));
  });

  await t.test('UC-58 BASE Owner creates a warehouse and replays the request', async () => {
    const body = warehouseBody();
    const result = await stock.saveWarehouse(owner, null, body);
    roundOneWarehouseId = result.id;
    assert.equal((await stock.saveWarehouse(owner, null, body)).id, result.id);
    assert.equal((await m.Warehouse.findById(result.id)).name, body.name);
    assert.equal(await m.Warehouse.countDocuments({code:body.code}), 1);
  });

  await t.test('UC-58 ERR Duplicate warehouse code is rejected', async () => {
    await assert.rejects(stock.saveWarehouse(owner, null, warehouseBody()), e => e.statusCode === 409 || e.code === 11000);
    assert.equal(await m.Warehouse.countDocuments({code:'R1NEW'}), 1);
  });

  await t.test('UC-58 AUTH Warehouse Staff cannot create a warehouse', async () => {
    await assert.rejects(stock.saveWarehouse(a, null, {...warehouseBody(),code:'DENIED'}), {statusCode:403});
    assert.equal(await m.Warehouse.countDocuments({code:'DENIED'}),0);
  });

  await t.test('UC-59 BASE Owner updates warehouse information', async () => {
    await stock.saveWarehouse(owner, roundOneWarehouseId, await edit('Updated warehouse'));
    assert.equal((await readWarehouse()).name,'Updated warehouse');
  });

  await t.test('UC-59 ERR Stale warehouse update is rejected', async () => {
    const body = {...await edit('Stale'),expectedUpdatedAt:'2000-01-01T00:00:00Z'};
    await assert.rejects(stock.saveWarehouse(owner, roundOneWarehouseId, body), {statusCode:400});
    assert.equal((await readWarehouse()).name,'Updated warehouse');
  });

  await t.test('UC-59 AUTH Warehouse Staff cannot update warehouse information', async () => {
    await assert.rejects(stock.saveWarehouse(a, roundOneWarehouseId, await edit('Denied')), {statusCode:403});
    assert.equal((await readWarehouse()).name,'Updated warehouse');
  });

  await t.test('UC-60 BASE Owner applies a layout and reads it back', async () => {
    await saveLayout(owner, roundOneWarehouseId, await layoutBody());
    assert.deepEqual((await stock.warehouseDetail(owner,roundOneWarehouseId)).layout3dApplied.functions,layout.functions);
  });

  await t.test('UC-60 ERR Stale layout cannot overwrite applied design', async () => {
    await assert.rejects(saveLayout(owner,roundOneWarehouseId,{...await layoutBody(),expectedUpdatedAt:'2000-01-01T00:00:00Z'}),{statusCode:400});
    assert.deepEqual((await stock.warehouseDetail(owner,roundOneWarehouseId)).layout3dApplied.functions,layout.functions);
  });

  await t.test('UC-60 AUTH Warehouse Staff cannot apply a layout', async () => {
    await assert.rejects(saveLayout(a,roundOneWarehouseId,await layoutBody()),{statusCode:403});
    assert.deepEqual((await stock.warehouseDetail(owner,roundOneWarehouseId)).layout3dApplied.functions,layout.functions);
  });
});
