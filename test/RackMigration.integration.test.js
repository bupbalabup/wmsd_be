import mongoose from 'mongoose';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as m from '../src/models/runtime.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';
import { saveLocation, warehouseDetail } from '../src/modules/warehouse-stock/service.js';

test('Warehouse Location | owner maps a counted legacy load and configures the next bay', {skip:process.env.RUN_WAREHOUSE_SYSTEM_TESTS!=='1'},async t=>{
  await openTestDatabase(t,27326,'wireframe');
  const warehouse=await m.Warehouse.create({code:'A',name:'Kho',lengthMm:10000,widthMm:10000,clearHeightMm:3000});
  const [owner]=await createActors([{username:'owner',role:'OWNER',warehouse}]);
  const fields={warehouseId:warehouse.id,code:'OLD',name:'Ô cũ',locationType:'STORAGE',isPickable:true,isActive:true,usableLengthMm:1400,usableWidthMm:1400};
  const bin=await m.WarehouseLocation.create({...fields,version:1});
  const cat=await m.Category.create({code:'T',name:'Gạch'});
  const product=await m.Product.create({sku:'T1',name:'Gạch',manufacturerCode:'G',categoryId:cat.id,color:'Red',baseUnit:'PIECE',wholeBaseUnits:true,lengthMm:'600',widthMm:'600',heightMm:'10'});
  const batch=await m.ProductBatch.create({productId:product.id,manufacturerLot:'LOT',identificationStatus:'VERIFIED',piecesPerCarton:4,cartonLengthMm:'600',cartonWidthMm:'600',cartonHeightMm:'50'});
  const point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:bin.id});
  const balance=await m.InventoryBalance.create({holdingPointId:point.id,batchId:batch.id,qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'4',version:0,
    packagingPortions:[{packagingState:'SEALED',sealedPackCount:1,quantityBase:'4',createdBy:owner.id,packagingSnapshot:{packageUnit:'BOX',baseUnitsPerPackage:'4',outerLengthMm:'600',outerWidthMm:'600',outerHeightMm:'50'}}]});
  const audit=async()=>{
    const script=fileURLToPath(new URL('../scripts/audit-rack-locations.mjs',import.meta.url));
    const {stdout}=await promisify(execFile)(process.execPath,[script,'mongodb://127.0.0.1:27326/'+mongoose.connection.name+'?replicaSet=wireframe'],{windowsHide:true});
    return stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  };
  const original=await audit();
  assert.equal(original[0].status,'COUNT_PALLETS');
  const rack={code:'K01',level:1,bay:1,heightMm:1200,liftMm:150};
  await saveLocation(owner,bin.id,{...fields,rack,adoptLoad:{measuredLoad:{lengthMm:'1200',widthMm:'1200',heightMm:'1050'}},expectedVersion:1,idempotencyKey:randomUUID()});
  await saveLocation(owner,null,{...fields,code:'NEXT',rack:{...rack,bay:2},idempotencyKey:randomUUID()});
  const after=await m.InventoryBalance.findById(balance.id);
  assert.equal(String(after.holdingPointId),point.id);
  assert.equal(String(after.batchId),batch.id);
  assert.equal(String(after.quantityBase),'4');
  const view=await warehouseDetail(owner,warehouse.id);
  const mapped=view.locations.find(row=>row.id===bin.id);
  assert.equal(mapped.contents.lot,'LOT');
  assert.equal(mapped.contents.cartons,1);
  assert.equal(mapped.contents.heightMm,'1050');
  const updated=await audit();
  assert.equal(updated.find(row=>row.code==='OLD').status,'MAPPED');
  assert.deepEqual(updated.at(-1),original.at(-1));
  await assert.rejects(saveLocation(owner,null,{...fields,code:'BAD',rack:{...rack,bay:3,heightMm:1199},idempotencyKey:randomUUID()}),/cùng tầng/);
  assert.equal(await m.WarehouseLocation.countDocuments({warehouseId:warehouse.id}),2);
});
