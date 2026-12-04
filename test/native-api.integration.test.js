import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { PERMISSION_CATALOGUE, ROLE_PERMISSIONS } from '../src/seeds/data/permissions.data.js';
import * as rr from '../src/modules/replenishments/replenishment.commands.js';
import * as rrService from '../src/modules/replenishments/replenishment.service.js';
import * as po from '../src/modules/purchase-orders/purchase-order.commands.js';
import { purchaseOrderQuantities } from '../src/modules/purchase-orders/purchase-order.service.js';
import { cancelDraft } from '../src/shared/utils/purchase-core.js';
import * as receiving from '../src/modules/goods-inspections/goods-inspection.service.js';
import * as purchaseReceipt from '../src/modules/goods-receipts/purchase-receipt.service.js';
import * as custody from '../src/modules/custody/custody.service.js';
import { getDocument, listDocuments, receivingQueue, receivingSummary } from '../src/modules/po-receiving/purchase-read.service.js';
import { createLocationMovement, confirmLocationMovement } from '../src/modules/location-movements/location-movement.service.js';
import * as correction from '../src/modules/goods-inspections/goods-inspection.correction.js';
import * as reversals from '../src/modules/stock-reversals/stock-reversal.service.js';
import * as productService from '../src/modules/products/product.service.js';
import { createLot, getLot, getLotMovements, listLots, updateLot } from '../src/modules/lots/lot.service.js';
import { backfillConversions } from '../src/migrations/conversions.js';
import { makeItem } from '../src/shared/utils/document-items.js';
import { transaction } from '../src/shared/utils/persistence.js';
import { pendingTaskQuantity } from '../src/shared/utils/stock.js';
import { reconcilePurchasing } from '../src/modules/po-receiving/purchase-reconciliation.js';
import { operationalReport } from '../src/modules/operational-reports/operational-reports.service.js';
import { listInspectionsSchema } from '../src/modules/goods-inspections/goods-inspection.validation.js';
const enabled=process.env.RUN_NATIVE_API_TESTS==='1';
const run=(name,fn)=>test(name,{skip:!enabled},fn);
let owner,worker,accountant,warehouse,product,batch,supplier,receivingLocation,storageLocation;
const key=()=>new mongoose.Types.ObjectId().toString();
const input=()=>({operationKey:key()});
// Fixture need/delivery date: tomorrow, so date checks against today never expire the suite.
const fixtureDay=saigonDateOnly(new Date(Date.now()+86_400_000));
test.before(async()=>{
 if(!enabled)return;
 // A new isolated test database each run. Never use the application's URI.
 const isolated=process.env.RUN_HIEUDT_TESTS==='1';
 await mongoose.connect(`mongodb://127.0.0.1:${isolated?27018:27017}/wmsd_api_test_${key()}?replicaSet=${isolated?'hieudt-test':'rs0'}`,{serverSelectionTimeoutMS:5000});
 // Collection/index initialization is independent; keep all constraints while
 // batching each model's indexes into one server command.
 const allModels=[...m.models.values()];
 for(let start=0;start<allModels.length;start+=4)await Promise.all(allModels.slice(start,start+4).map(async Model=>{
  await Model.createCollection();
  const indexes=Model.schema.indexes().map(([key,options])=>({key,...options}));
  if(indexes.length)await Model.collection.createIndexes(indexes);
 }));
 await m.Uom.create([{code:'PIECE',name:'Viên'},{code:'BOX',name:'Thùng',isCarton:true},{code:'M2',name:'Mét vuông',areaMm2:'1000000'}]);
 const permissions=await m.Permission.insertMany(PERMISSION_CATALOGUE.map(p=>({code:p.code,description:p.description,name:p.code})));
 const roles=[];for(const code of ['OWNER','WAREHOUSE','ACCOUNTANT'])roles.push(await m.Role.create({code,name:code,permissionIds:permissions.filter(p=>ROLE_PERMISSIONS[code].includes(p.code)).map(p=>p._id)}));
 warehouse=await m.Warehouse.create({code:'TEST',name:'Test warehouse',lengthMm:'10000',widthMm:'10000',clearHeightMm:'3000'});
 const users=[];for(const role of roles){const u=await m.User.create({username:role.code.toLowerCase(),fullName:role.code,passwordHash:'test-only-unused',roleId:role._id,warehouseIds:[warehouse._id]});users.push(await m.User.findById(u._id).populate({path:'roleId',populate:{path:'permissionIds'}}));}[owner,worker,accountant]=users;
 const category=await m.Category.create({code:'TILE',name:'Tile'});
 product=await m.Product.create({sku:'TEST',name:'Test tile',manufacturerCode:'TEST',categoryId:category._id,color:'White',baseUnit:'PIECE',wholeBaseUnits:true,lengthMm:'600',widthMm:'600',heightMm:'10'});
 batch=await m.ProductBatch.create({productId:product._id,manufacturerLot:'B1',identificationStatus:'VERIFIED',piecesPerCarton:4,cartonLengthMm:'620',cartonWidthMm:'620',cartonHeightMm:'50'});
 const dryRun=await backfillConversions(m.models);
 assert.equal(dryRun.pending,2); // BOX lot conversion + M2 area conversion (600x600 is no longer skipped)
 assert.equal(await m.Conversion.countDocuments(),0);
 assert.equal((await backfillConversions(m.models,{apply:true})).inserted,2);
 await m.Uom.create({code:'ROLL',name:'Cuộn'});
 assert.equal((await backfillConversions(m.models,{apply:true})).inserted,0);
 supplier=await m.Supplier.create({code:'SUP',name:'Supplier',status:'ACTIVE'});
 receivingLocation=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'IN',locationType:'RECEIVING',usableLengthMm:'5000',usableWidthMm:'5000'});
 storageLocation=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'ST',locationType:'STORAGE',isPickable:true,usableLengthMm:'5000',usableWidthMm:'5000'});
});
test.after(async()=>{if(enabled){if(!mongoose.connection.name.startsWith('wmsd_api_test_'))throw Error('Unsafe test DB');await mongoose.connection.dropDatabase();await mongoose.disconnect();}});

async function acknowledgeIndependentNeed(body) {
 const assessments=await rr.evaluateReplenishment(worker,body);
 body.lines=body.lines.map((line,index)=>assessments[index].warningRequired?{...line,independentNeedConfirmed:true,independentNeedReason:'Separate independent fixture need'}:line);
}

run('inspection search filters the full scoped list before paging', async () => {
 const warehouseId = warehouse._id;
 const outsider = new mongoose.Types.ObjectId();
 const legacyArrival = new mongoose.Types.ObjectId();
 const poId = 'ĐMH-TEST-261130-000091';
 const arrived = (id, wh, purchaseOrderId, deliveryReference) => ({
  _id: id, documentNo: String(id), header: { warehouseId: wh, purchaseOrderId, deliveryReference, deliveredBy: 'Anh An - 0901112222' },
 });
 await m.GoodsArrival.collection.insertMany([
  arrived(legacyArrival, warehouseId, poId, 'SHIP.[42]'),
  arrived('PHĐ-TEST-261130-000092', warehouseId, 'ĐMH-TEST-261130-000092', 'SHIP.142'),
  arrived('PHĐ-TEST-261130-000093', outsider, poId, 'SHIP.[42]'),
 ]);
 const record = (id, wh, fields = {}) => ({
  _id: id, documentNo: id, documentKind: 'INSPECTION', workflowStatus: 'DRAFT', version: 1,
  createdAt: new Date('2026-11-30T00:00:00Z'), header: { warehouseId: wh }, ...fields,
 });
 const old = 'PKN-TEST-261130-000001';
 const oldSource = 'PKN-TEST-261130-000002';
 const otherPo = 'PKN-TEST-261130-000003';
 const closed = 'PKN-TEST-261130-000004';
 const foreign = 'PKN-TEST-261130-000005';
 await m.GoodsInspection.collection.insertMany([
  record(old, warehouseId, { header: { warehouseId, arrivalId: legacyArrival } }),
  record(oldSource, warehouseId, { sources: [{ subjectCollection: 'goods_arrivals', documentId: legacyArrival }] }),
  record(otherPo, warehouseId, { header: { warehouseId, arrivalId: 'PHĐ-TEST-261130-000092' } }),
  record(closed, warehouseId, { workflowStatus: 'CANCELLED', header: { warehouseId, deliveryReference: 'LEGACY-REF', delivererName: 'Chị Bình' } }),
  record(foreign, outsider, { header: { warehouseId: outsider, arrivalId: 'PHĐ-TEST-261130-000093' } }),
  record('PKN-TEST-261130-000006', warehouseId, { header: { warehouseId, arrivalId: 'PHĐ-TEST-261130-000093' } }),
 ]);
 const search = (q, options) => listDocuments(worker, 'INSPECTION', { q, page: 1, limit: 1, ...options }, { inspectionSearch: true });
 const ids = (result) => result.items.map((row) => row.documentNo);
 const first = await search('ship.[42]');
 assert.equal(first.total, 2);
 assert.deepEqual(ids(first), [oldSource]);
 assert.deepEqual(ids(await search('SHIP.[42]', { page: 2 })), [old]);
 assert.deepEqual(ids(await search(old)), [old]);
 assert.equal((await search('Anh An', { status: 'DRAFT', purchaseOrderId: poId, warehouseId: String(warehouseId) })).total, 2);
 assert.equal((await search('Anh An', { status: 'CANCELLED' })).total, 0);
 assert.equal((await search('0901112222')).total, 0);
 assert.deepEqual(ids(await search('Chị Bình')), [closed]);
 assert.deepEqual(ids(await search('legacy-ref')), [closed]);
 assert.equal((await search('PKN-TEST-261130-000006')).items[0].arrival, null);
 assert.equal((await receivingQueue(worker, { q: 'SHIP.[42]', stage: 'DRAFT_INSPECTION', page: 1, limit: 10 })).total, 0);
 assert.equal(listInspectionsSchema.parse({ body: {}, params: {}, query: { q: '  Anh An ' } }).query.q, 'Anh An');
 assert.equal(listInspectionsSchema.safeParse({ body: {}, params: {}, query: { q: 'a'.repeat(101) } }).success, false);
});

run('conversion versions use the right scope and preserve document snapshots', async () => {
 const box = await m.Uom.findOne({ code: 'BOX' });
 const custom = await m.Uom.create({ code: 'PACK', name: 'Pack' });
 const pid = String(product._id);
 const lotId = String(batch._id);
 const make = (enteredUnit, selectedLot, previous) => transaction(session =>
   makeItem({ productId: pid, lotId: selectedLot, enteredUnit, enteredQty: '2' }, 1, session, { previous }));
 // No product-level BOX yet: options and quantities fall back to lot B1's carton factor (4).
 const baseOnly = await rr.getReplenishmentOptions(worker, 'CREATE');
 assert.deepEqual(Object.fromEntries(baseOnly.products.find(row => row.id === pid).units.map(row => [row.code, row.basePerUnit])),
   { PIECE: '1', M2: '2.777777777778', BOX: '4' });
 assert.equal((await make('BOX')).qtyBase, '8');
 const payload = { uomId: String(box._id), basePerUnit: '6', validFrom: '2020-01-01', verificationReference: 'Supplier' };
 await productService.createConversion(owner, pid, payload);
 const withoutRef = await productService.createConversion(owner, pid, { uomId: String(box._id), basePerUnit: '9', validFrom: '2099-01-01' });
 assert.equal(withoutRef.verificationReference, 'Cập nhật quy cách thủ công');
 await productService.createConversion(owner, pid, {
   uomId: String(custom._id), basePerUnit: '3', validFrom: '2020-01-01', verificationReference: 'Supplier pack',
 });
 const batchEight = await m.ProductBatch.create({
   productId: product._id, manufacturerLot: 'DETAIL-8', identificationStatus: 'VERIFIED',
   piecesPerCarton: 8, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
 });
 await m.Conversion.create({
   productId: product._id, productBatchId: batchEight._id, uomId: box._id, basePerUnit: '8',
   version: 1, validFrom: new Date('2020-01-01T00:00:00Z'), verificationReference: 'Verified batch factor',
   createdBy: owner._id,
 });
 await m.ProductBatch.create({
   productId: product._id, manufacturerLot: 'DETAIL-UNKNOWN', identificationStatus: 'UNKNOWN',
   piecesPerCarton: 2, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
 });
 const batchDetail = await productService.getProduct(owner, pid);
 assert.equal(batchDetail.currentConversions.length, 1);
 assert.equal(batchDetail.currentConversions[0].basePerUnit, '8');
 assert.equal(batchDetail.currentConversions[0].productBatchId, String(batchEight._id));
 for (const mode of ['CREATE', 'FILTER']) {
   const options = await rr.getReplenishmentOptions(worker, mode);
   const option = options.products.find(row => row.id === pid);
   assert.deepEqual(Object.fromEntries(option.units.map(row => [row.code, row.basePerUnit])), {
     // Options follow the RR/PO rule: lot B1's conversion is the newest, so it wins over the product-level 6.
     PIECE: '1', M2: '2.777777777778', BOX: '4', PACK: '3',
   });
   assert.equal(option.units.find(row => row.code === 'BOX').name, 'Thùng');
   assert.equal(option.units.find(row => row.code === 'BOX').isCarton, true);
   assert.deepEqual(options.sources, []);
 }
 const records = await productService.listConversions(owner, pid, { uomId: String(box._id), productBatchId: 'null', limit: 1 });
 assert.equal(records.total, 2);
 assert.equal(records.items[0].isCurrent, false);
 assert.equal((await productService.listConversions(owner, pid, { uomId: String(box._id), productBatchId: 'null', page: 2, limit: 1 })).items[0].isCurrent, true);
 assert.equal((await make('BOX')).qtyBase, '12');
 assert.equal((await make('BOX', lotId)).qtyBase, '8');
 await assert.rejects(productService.createConversion(owner, pid, { ...payload, productBatchId: key() }), /không thuộc/);
 const noConversion = await m.ProductBatch.create({
   productId: product._id, manufacturerLot: 'DETAIL-NO-CONVERSION', identificationStatus: 'VERIFIED',
   piecesPerCarton: 8, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
 });
 // A lot without its own conversion falls back to the product level; a carton factor must still match the lot's spec.
 await assert.rejects(make('BOX', String(noConversion._id)), /khác quy cách lô DETAIL-NO-CONVERSION/);
 assert.equal((await make('PACK', String(noConversion._id))).qtyBase, '6');
 const sixPerCarton = await m.ProductBatch.create({
   productId: product._id, manufacturerLot: 'DETAIL-SIX', identificationStatus: 'VERIFIED',
   piecesPerCarton: 6, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
 });
 assert.equal((await make('BOX', String(sixPerCarton._id))).qtyBase, '12');
 assert.deepEqual((await productService.getProduct(owner, pid)).currentConversions.map(row => row.basePerUnit).sort(), ['2.777777777778', '3', '6']);
 const concurrent = { ...payload, uomId: String(custom._id), validFrom: '2025-01-01' };
 const writes = await Promise.allSettled([
   productService.createConversion(owner, pid, concurrent),
   productService.createConversion(owner, pid, concurrent),
 ]);
 assert.equal(writes.filter(row => row.status === 'fulfilled').length, 1);
 assert.equal(writes.find(row => row.status === 'rejected').reason.statusCode, 409);
 const original = await make('PACK');
 await m.Uom.updateOne({ _id: custom._id }, { $set: { isActive: false } });
 const activeOptions = await rr.getReplenishmentOptions(worker, 'CREATE');
 assert.deepEqual(activeOptions.products.find(row => row.id === pid).units.map(row => row.code).sort(), ['BOX', 'M2', 'PIECE']);
 assert.deepEqual((await productService.getProduct(owner, pid)).currentConversions.map(row => row.basePerUnit).sort(), ['2.777777777778', '6']);
 await assert.rejects(make('PACK'), /ngừng hoạt động/);
 assert.equal((await make('PACK', undefined, original)).qtyBase, original.qtyBase);
 assert.equal((await make('M2')).qtyBase, '6'); // 2 m2 of 600x600 = 5.56 pieces, rounded up
 await assert.rejects(make('ROLL'), /Thiếu quy đổi/);
});

run('area units auto-generate conversions and round up to whole pieces', async () => {
 const sqm = await m.Uom.create({ code: 'SQM', name: 'Mét vuông test', areaMm2: '1000000' });
 try {
  const base = { name: 'Area tile', manufacturerCode: 'TEST', categoryId: String(product.categoryId), baseUnit: 'PIECE',
    wholeBaseUnits: true, heightMm: '10', lengthMm: '600', widthMm: '600' };
  const created = await productService.createProduct(owner, { ...base, sku: `AREA-${key().slice(0, 8)}`, color: 'Area' });
  assert.equal(created.conversions.find(row => row.uom.code === 'SQM').basePerUnit, '2.777777777778');
  const make = (enteredQty, enteredUnit = 'SQM') => transaction(session =>
    makeItem({ productId: created.id, enteredUnit, enteredQty }, 1, session));
  const rounded = await make('20');
  assert.equal(rounded.enteredQty, '20.16');
  assert.equal(rounded.qtyBase, '56');
  assert.equal((await make(rounded.enteredQty)).qtyBase, rounded.qtyBase);
  assert.equal((await make('100')).qtyBase, '278');
  assert.equal((await make('0.36')).qtyBase, '1');
  await assert.rejects(make('1.5', 'BOX'), /Thiếu quy đổi/);
  const latest = await productService.getProduct(owner, created.id);
  await productService.updateProduct(owner, created.id, { ...base, categoryId: String(product.categoryId), expectedUpdatedAt: latest.updatedAt,
    lengthMm: '500', widthMm: '500', color: 'Area' });
  const rows = await productService.listConversions(owner, created.id, { uomId: String(sqm._id), productBatchId: 'null', limit: 10 });
  assert.deepEqual(rows.items.map(row => row.basePerUnit).sort(), ['2.777777777778', '4']);
  assert.equal((await make('10.1')).qtyBase, '41');
 } finally {
  await m.Uom.updateOne({ _id: sqm._id }, { $set: { isActive: false } }); // keep later tests' conversion lists unchanged
 }
});

run('lot list, detail and movement queries apply filters and expose stock history', async () => {
 const location=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:key(),locationType:'STORAGE',isPickable:true,usableLengthMm:'5000',usableWidthMm:'5000'});
 const point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:location._id});
 const balance=await m.InventoryBalance.create({holdingPointId:point._id,batchId:batch._id,qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'2',version:0,packagingPortions:[{packagingState:'LOOSE',quantityBase:'2',createdBy:owner._id}]});
 const listed=await listLots(owner,{productId:String(product._id),identificationStatus:'VERIFIED',manufacturerLot:'b1',warehouseId:String(warehouse._id),page:1,limit:10});
 assert.equal(listed.total,1);
 assert.equal(String(listed.items[0]._id),String(batch._id));
 const detail=await getLot(owner,String(batch._id));
 assert.equal(detail.balances.length,1);
 assert.equal(detail.balances[0].id,String(balance._id));

 const transactionId=new mongoose.Types.ObjectId();
 await m.StockTransaction.create({_id:transactionId,sourceType:'test',sourceId:new mongoose.Types.ObjectId(),operation:'TEST',eventKey:key(),requestKey:key(),requestHash:'a'.repeat(64),performedBy:owner._id,occurredAt:new Date(),recordedAt:new Date(),movements:[{_id:new mongoose.Types.ObjectId(),transactionId,lineNo:1,sourceLineId:new mongoose.Types.ObjectId(),toBalanceId:balance._id,quantityBase:'2',toBefore:'0',toAfter:'2'}]});
 const movements=await getLotMovements(owner,String(batch._id),{page:1,limit:10});
 assert.equal(movements.total,1);
 assert.equal(movements.items[0].toBalanceId,String(balance._id));
 assert.equal(movements.items[0].fromBalanceId,null);
});

run('planned PO conversion and actual lot conversion remain separate through receipt', async () => {
 const receivedLot = await createLot(owner, {
   productId: product._id, manufacturerLot: 'CONVERSION-TEST', identificationStatus: 'UNKNOWN',
   piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
 });
 const verified = await updateLot(owner, receivedLot.id, {
   expectedUpdatedAt: receivedLot.updatedAt, identificationStatus: 'VERIFIED', piecesPerCarton: 8,
 });
 const requestInput = {
   creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: fixtureDay,
   triggerReason: 'Conversion test', lines: [{
     productId: String(product._id), lotId: String(batch._id), enteredUnit: 'BOX', enteredQty: '15', reasonNote: 'Test',
   }],
 };
 await acknowledgeIndependentNeed(requestInput);
 const created = await rr.createReplenishment(worker, requestInput);
 let request = await m.ReplenishmentRequest.findById(created.id);
 assert.equal(String(request.items[0].qtyBase), '60');
 assert.equal(String(request.items[0].baseUnitsPerUnit), '4');
 await rr.reviewReplenishment(owner, created.id, {
   ...input(), expectedVersion: request.version, decision: 'APPROVE', reason: 'Test',
   lines: [{ lineId: String(request.items[0]._id), approvedQtyBase: '60' }],
 });
 request = await m.ReplenishmentRequest.findById(created.id);
 const order = await po.createPurchaseOrder(accountant, {
   creationKey: key(), warehouseId: String(warehouse._id), supplierId: String(supplier._id), expectedOn: fixtureDay,
   currency: 'VND', lines: [{ rrLineId: String(request.items[0]._id), approvalId: String(request.header.latestDecisionId), enteredQty: '10', priceUnit: 'M2', unitPurchasePrice: '100000' }],
 });
 await po.confirmPurchaseOrder(accountant, order.id, { ...input(), expectedVersion: 1 });
 let orderDoc = await m.PurchaseOrder.findById(order.id);
 assert.equal(String(orderDoc.items[0].baseUnitsPerUnit), '4');
 assert.equal(String(orderDoc.items[0].qtyBase), '40');
 const inspect = async enteredQty => {
   const createdInspection = await receiving.createInspection(worker, order.id, {
     creationKey: key(), expectedPoVersion: orderDoc.version, arrivedAt: new Date().toISOString(),
     lines: [{ poLineId: String(orderDoc.items[0]._id), lotId: verified.id, enteredQty, enteredUnit: 'BOX', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'SEALED' }],
   });
   return m.GoodsInspection.findById(createdInspection.id);
 };
 const confirm = inspection => receiving.confirmInspection(worker, inspection._id, {
   ...input(), expectedVersion: inspection.version, expectedPoVersion: orderDoc.version,
   destinations: [{ inspectionItemId: String(inspection.items[0]._id), locationId: String(receivingLocation._id) }],
 });
 const over = await inspect('6');
 await assert.rejects(confirm(over), /vượt/i);
 const inspection = await inspect('4');
 assert.equal(String(inspection.items[0].baseUnitsPerUnit), '8');
 assert.equal(String(inspection.items[0].qtyBase), '32');
 const confirmed = await confirm(inspection);
 const receiptId = confirmed.resultRefs.find(ref => ref.documentType === 'goods_receipts').documentId;
 orderDoc = await m.PurchaseOrder.findById(order.id);
 await purchaseReceipt.postReceipt(worker, receiptId, { ...input(), expectedVersion: 1, expectedPoVersion: orderDoc.version });
 const receipt = await m.PurchaseReceipt.findById(receiptId);
 assert.equal(String(receipt.items[0].baseUnitsPerUnit), '8');
 assert.equal(String(receipt.items[0].qtyBase), '32');
 const pricing = (await getDocument(accountant, receiptId, 'GR_PURCHASE')).items[0];
 assert.equal(pricing.poEnteredUnit, 'M2');
 assert.equal(pricing.receivedLineAmount, '1152000');
 assert.equal((await getDocument(worker, receiptId, 'GR_PURCHASE')).items[0].receivedLineAmount, undefined);
 const [balance] = await purchaseOrderQuantities(await m.PurchaseOrder.findById(order.id));
 assert.equal(balance.outstandingQtyBase, '8');
 assert.equal(String(orderDoc.items[0].baseUnitsPerUnit), '4');
 assert.equal(orderDoc.items[0].lotId, undefined);
 assert.equal(String(request.items[0].lotId), String(batch._id));
});
async function postedReceipt(packagingCondition='SEALED',custodyOnly=false,qualityCode='GOOD',{qtyBase,location=receivingLocation,portion,custodyLocation}={}){
 const requestInput={creationKey:key(),action:'SUBMIT',warehouseId:String(warehouse._id),neededOn:fixtureDay,triggerReason:'Test',lines:[{productId:String(product._id),lotId:String(batch._id),enteredUnit:'BOX',enteredQty:'2',reasonNote:'Test'}]};
 await acknowledgeIndependentNeed(requestInput);
 const created=await rr.createReplenishment(worker,requestInput);const replay=await rr.createReplenishment(worker,requestInput);assert.equal(replay.id,created.id);assert.equal(replay.replayed,true);
 let request=await m.ReplenishmentRequest.findById(created.id);
 await assert.rejects(rr.reviewReplenishment(worker,created.id,{...input(),expectedVersion:request.version,decision:'APPROVE',reason:'Test',lines:request.items.map(i=>({lineId:String(i._id),approvedQtyBase:'8'}))}));
 await rr.reviewReplenishment(owner,created.id,{...input(),expectedVersion:request.version,decision:'APPROVE',reason:'Test',lines:request.items.map(i=>({lineId:String(i._id),approvedQtyBase:'8'}))});request=await m.ReplenishmentRequest.findById(created.id);
 const order=await po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier._id),expectedOn:fixtureDay,currency:'VND',lines:[{rrLineId:String(request.items[0]._id),approvalId:String(request.header.latestDecisionId),uomCode:'PIECE',enteredQty:'8',priceUnit: 'PIECE', unitPurchasePrice:'100000'}]});
 await po.confirmPurchaseOrder(accountant,order.id,{...input(),expectedVersion:1});let orderDoc=await m.PurchaseOrder.findById(order.id);
 const inspection=await receiving.createInspection(worker,order.id,{creationKey:key(),expectedPoVersion:orderDoc.version,arrivedAt:new Date().toISOString(),deliveredBy:'Người giao A - 0901234567',deliveryReference:'PG-001',lines:[{poLineId:String(orderDoc.items[0]._id),lotId:String(batch._id),enteredQty:qtyBase??'2',enteredUnit:qtyBase?'PIECE':'BOX',qualityCode,ownershipDecision:custodyOnly?'CUSTODY':'ACCEPT',packagingCondition}]});
 let inspected=await m.GoodsInspection.findById(inspection.id);
 const confirmed=await receiving.confirmInspection(worker,inspection.id,{...input(),expectedVersion:inspected.version,expectedPoVersion:orderDoc.version,destinations:custodyOnly?[]:[{inspectionItemId:String(inspected.items[0]._id),locationId:String(location._id)}]});
 if(custodyOnly){const ref=confirmed.resultRefs.find(r=>r.documentType==='custody_receipts');const d=await m.CustodyReceipt.findById(ref.documentId);const loc=custodyLocation??await m.WarehouseLocation.create({warehouseId:warehouse._id,code:key(),locationType:'CUSTODY',usableLengthMm:'5000',usableWidthMm:'5000'});await custody.postCustodyReceipt(worker,d._id,{...input(),expectedVersion:d.version,handedOverBy:'Supplier',destinations:[{lineId:String(d.items[0]._id),locationId:String(loc._id)}]});return m.CustodyReceipt.findById(d._id);}
 const receiptId=confirmed.resultRefs.find(r=>r.documentType==='goods_receipts').documentId;orderDoc=await m.PurchaseOrder.findById(order.id);
 const post={...input(),expectedVersion:1,expectedPoVersion:orderDoc.version};
 if(portion){
   const draft=await m.PurchaseReceipt.findById(receiptId);
   post.packaging=[{lineId:String(draft.items[0]._id),portions:[{quantityBase:qtyBase??'8',...portion}]}];
 }
 await purchaseReceipt.postReceipt(worker,receiptId,post);await purchaseReceipt.postReceipt(worker,receiptId,post);
 const receipt=await m.PurchaseReceipt.findById(receiptId);assert.equal(await m.StockTransaction.countDocuments({sourceId:receipt._id}),1);return receipt;
}
run('product image URLs create, list, detail, update, audit and legacy defaults',async()=>{
 const suffix=key().slice(0,8);const imageUrls=[`https://images.example.com/${suffix}-front.webp`,`https://images.example.com/${suffix}-texture.webp`];
 const created=await productService.createProduct(owner,{sku:`IMG-${suffix}`,name:'Image URL test tile',manufacturerCode:'TEST',categoryId:String(product.categoryId),baseUnit:'PIECE',wholeBaseUnits:true,lengthMm:'600',widthMm:'600',heightMm:'10',color:`Image ${suffix}`,imageUrls});
 assert.deepEqual(created.imageUrls,imageUrls);
 assert.equal(created.category,'Tile');
 const legacyCreated=await productService.createProduct(owner,{sku:`IMG-OLD-${suffix}`,name:'Legacy image client tile',manufacturerCode:'TEST',categoryId:String(product.categoryId),baseUnit:'PIECE',wholeBaseUnits:true,lengthMm:'600',widthMm:'600',heightMm:'10',color:`Legacy ${suffix}`});
 assert.deepEqual(legacyCreated.imageUrls,[]);
 const fetchedCreated=await productService.getProduct(owner,created.id);
 assert.deepEqual(fetchedCreated.imageUrls,imageUrls);
 assert.equal(fetchedCreated.category,'Tile');
 const listed=await productService.listProducts(owner,{page:1,limit:100,sortBy:'createdAt',sortOrder:'desc'});
 const listedCreated=listed.items.find(item=>item.id===created.id);
 assert.deepEqual(listedCreated.imageUrls,imageUrls);
 assert.equal(listedCreated.category,'Tile');

 const id=new mongoose.Types.ObjectId(created.id);let current=await m.Product.findById(id).lean();
 const editable={name:current.name,manufacturerCode:current.manufacturerCode,categoryId:String(current.categoryId),material:current.material??null,surface:current.surface??null,origin:current.origin??null,description:current.description??null,baseUnit:current.baseUnit,wholeBaseUnits:current.wholeBaseUnits,lengthMm:String(current.lengthMm),widthMm:String(current.widthMm),heightMm:String(current.heightMm),color:current.color};
 const update=async(expectedUpdatedAt,extra={})=>productService.updateProduct(owner,String(id),{...editable,expectedUpdatedAt:expectedUpdatedAt.toISOString(),...extra});
 const reordered=[imageUrls[1],imageUrls[0]];
 let updated=await update(current.updatedAt,{imageUrls:reordered});
 assert.deepEqual(updated.imageUrls,reordered);
 const audit=await m.AuditLog.findOne({subjectType:'products',subjectId:id,action:'UPDATE_PRODUCT'}).sort({recordedAt:-1}).lean();
 const imageChange=audit.changes.find(change=>change.field==='imageUrls');
 assert.deepEqual(imageChange.before,imageUrls);
 assert.deepEqual(imageChange.after,reordered);

 current=await m.Product.findById(id).lean();
 updated=await update(current.updatedAt);
 assert.deepEqual(updated.imageUrls,reordered,'omitting imageUrls must preserve saved images');
 await assert.rejects(update(new Date(created.updatedAt),{imageUrls:[]}));
 current=await m.Product.findById(id).lean();
 updated=await update(current.updatedAt,{imageUrls:[]});
 assert.deepEqual(updated.imageUrls,[]);
 await assert.rejects(productService.updateProduct(worker,String(id),{...editable,expectedUpdatedAt:current.updatedAt.toISOString(),imageUrls}),/quyền/i);

 await m.Product.collection.updateOne({_id:product._id},{$unset:{imageUrls:''}});
 assert.deepEqual((await productService.getProduct(owner,String(product._id))).imageUrls,[]);
 const legacyList=await productService.listProducts(owner,{page:1,limit:100,sortBy:'createdAt',sortOrder:'desc'});
 assert.deepEqual(legacyList.items.find(item=>item.id===String(product._id)).imageUrls,[]);
});
run('posting a purchase receipt updates the PO and exposes its balance for relocation', async () => {
 const receipt = await postedReceipt();
 const detail = await getDocument(worker, receipt._id, 'GR_PURCHASE');
 assert.equal(detail.header.supplierName, supplier.name);
 assert.equal(detail.header.warehouseName, warehouse.name);
 assert.equal(detail.header.postedBy, String(worker._id));
 assert.equal(detail.header.postedByName, worker.fullName);
 assert.equal(detail.header.postedAt, receipt.postedAt.toISOString());
 const arrival = await m.GoodsArrival.findById(receipt.header.arrivalId);
 assert.deepEqual(detail.arrival.header, {
   arrivedAt: arrival.header.arrivedAt.toISOString(),
   deliveredBy: 'Người giao A - 0901234567',
   deliveryReference: 'PG-001',
 });
 assert.equal(detail.items[0].inspectionResult.qualityCode, 'GOOD');
 assert.equal(detail.items[0].lotLabelSnapshot, batch.manufacturerLot);
 const summary = await receivingSummary(worker, String(receipt.header.purchaseOrderId));
 assert.equal(summary.quantities[0].receivedQtyBase, '8');
 assert.equal(summary.purchaseOrder.workflowStatus, 'COMPLETED');
 assert.ok(summary.documents.some(row => row.kind === 'GR_PURCHASE' && row.id === String(receipt._id)));
 assert.deepEqual(summary.openWork, { draftInspections: 0, draftReceipts: 0 });
 const posting = await m.StockTransaction.findById(receipt.stockTransactionId);
 const sourceBalanceId = String(posting.movements[0].toBalanceId);
 assert.equal(detail.items[0].receivingBalanceId, sourceBalanceId);
 assert.equal(detail.capabilities.relocate, true);
 assert.equal((await getDocument(accountant, receipt._id, 'GR_PURCHASE')).capabilities.relocate, false);

 const balance = await m.InventoryBalance.findById(sourceBalanceId);
 const created = await createLocationMovement(worker, {
   idempotencyKey: key(), warehouseId: String(warehouse._id), reason: 'Put stock on the shelf',
   lines: [{ sourceBalanceId, sourceBalanceVersion: balance.version, enteredUnit: 'PIECE',
     enteredQty: '8', toLocationId: String(storageLocation._id) }],
 });
 assert.match((await reversals.reversalPreflight(worker, receipt._id)).reason, /Đã lập lệnh/);
 const task = await m.TransferOrder.findById(created.id);
 assert.equal(task.header.taskKind, 'RELOCATE');
 await confirmLocationMovement(worker, created.id, { idempotencyKey: key(), expectedVersion: task.version,
   lines: [{ lineId: String(task.items[0]._id), actualQtyBase: '8' }] });
 const relocation = await m.StockTransaction.findOne({ sourceId: created.id, operation: 'RELOCATE' });
 assert.equal(String(relocation.movements[0].fromBalanceId), sourceBalanceId);
 assert.equal(String(relocation.movements[0].quantityBase), '8');
 assert.equal(String((await m.InventoryBalance.findById(sourceBalanceId)).quantityBase), '0');
 assert.match((await reversals.reversalPreflight(worker, receipt._id)).reason, /đã bị chuyển, xuất hoặc mở thùng tại vị trí IN/);
 assert.deepEqual((await reconcilePurchasing()).issues, []);
});

run('receiving queue lists only draft receipts awaiting post, by PO and search text', async () => {
 const [draft, posted] = [await postedReceipt(), await postedReceipt()];
 // Only the queue filter is under test, so reuse a full fixture and mark it unposted.
 await m.PurchaseReceipt.updateOne({ _id: draft._id }, { $set: { workflowStatus: 'DRAFT' } });
 const query = { page: 1, limit: 1, stage: 'AWAITING_POST', warehouseId: String(warehouse._id) };
 const byPo = await receivingQueue(worker, { ...query, purchaseOrderId: String(draft.header.purchaseOrderId) });
 assert.equal(byPo.total, 1);
 assert.equal(byPo.stage, 'AWAITING_POST');
 assert.equal(byPo.items[0]._id, String(draft._id));
 assert.equal(byPo.items[0].capabilities.relocate, false);
 assert.equal((await receivingQueue(worker, { ...query, purchaseOrderId: String(posted.header.purchaseOrderId) })).total, 0);
 assert.equal((await receivingQueue(worker, { ...query, q: draft.documentNo })).items[0]._id, String(draft._id));
});

run('retiring purchase putaway previews changes and preserves partially moved stock', async () => {
 const location = await m.WarehouseLocation.create({
   warehouseId: warehouse._id, code: 'RETIRE-IN', locationType: 'RECEIVING',
   usableLengthMm: '5000', usableWidthMm: '5000',
 });
 const receipt = await postedReceipt('SEALED', false, 'GOOD', { location });
 const posting = await m.StockTransaction.findById(receipt.stockTransactionId);
 const sourceBalanceId = posting.movements[0].toBalanceId;
 const create = async () => {
   const balance = await m.InventoryBalance.findById(sourceBalanceId);
   const result = await createLocationMovement(worker, {
     idempotencyKey: key(), warehouseId: String(warehouse._id), reason: 'Legacy task fixture',
     lines: [{ sourceBalanceId: String(sourceBalanceId), sourceBalanceVersion: balance.version, enteredUnit: 'PIECE',
       enteredQty: '4', toLocationId: String(storageLocation._id) }],
   });
   return m.TransferOrder.findById(result.id);
 };
 const partial = await create();
 const open = await create();
 await confirmLocationMovement(worker, String(partial._id), { idempotencyKey: key(), expectedVersion: partial.version,
   lines: [{ lineId: String(partial.items[0]._id), actualQtyBase: '4' }] });
 await m.TransferOrder.updateMany({ _id: { $in: [partial._id, open._id] } }, {
   $set: { 'header.taskKind': 'PUTAWAY' },
   $push: { sources: { subjectCollection: 'goods_receipts', documentId: receipt._id, relationCode: 'PURCHASE_PUTAWAY' } },
 });
 await m.TransferOrder.updateOne({ _id: partial._id }, {
   $set: { workflowStatus: 'PARTIAL', 'items.0.qtyBase': '8', 'items.0.enteredQty': '8' },
 });
 const legacyPermission = await m.Permission.create({ code: 'putaway_task:create', name: 'Retired permission' });
 const runScript = async (...args) => {
   const script = fileURLToPath(new URL('../scripts/retire-purchase-putaway.mjs', import.meta.url));
   const port = process.env.RUN_HIEUDT_TESTS === '1' ? 27018 : 27017;
   const { stdout } = await promisify(execFile)(process.execPath, [script,
     `--uri=mongodb://127.0.0.1:${port}/${mongoose.connection.name}`, ...args]);
   return JSON.parse(stdout);
 };
 assert.equal((await pendingTaskQuantity(sourceBalanceId)).toFixed(), '8');
 const preview = await runScript();
 assert.equal(preview.applied, false);
 assert.deepEqual(preview.tasks.map(row => row.previousStatus).sort(), ['OPEN', 'PARTIAL']);
 assert.ok(preview.tasks.every(row => row.lines[0].releasedQtyBase === '4'));
 assert.equal((await m.TransferOrder.findById(open._id)).workflowStatus, 'OPEN');
 assert.equal((await m.Permission.findById(legacyPermission._id)).isActive, true);
 assert.equal(await m.AuditLog.countDocuments({ action: 'RETIRE_PURCHASE_PUTAWAY' }), 0);

 const applied = await runScript('--apply');
 assert.equal(applied.applied, true);
 assert.deepEqual(applied.tasks, preview.tasks);
 const cancelled = await m.TransferOrder.findById(open._id);
 assert.equal(cancelled.workflowStatus, 'CANCELLED');
 assert.equal(cancelled.version, open.version + 1);
 assert.ok(cancelled.cancelledAt && cancelled.cancelReason);
 assert.equal((await m.TransferOrder.findById(partial._id)).workflowStatus, 'CANCELLED');
 assert.equal(await m.StockTransaction.countDocuments({ sourceId: partial._id }), 1);
 assert.equal((await pendingTaskQuantity(sourceBalanceId)).toFixed(), '0');
 assert.equal(await m.AuditLog.countDocuments({ action: 'RETIRE_PURCHASE_PUTAWAY', actorType: 'SYSTEM' }), 2);
 assert.equal((await m.Permission.findById(legacyPermission._id)).isActive, false);
 assert.deepEqual((await runScript('--apply')).tasks, []);
});
run('BF03 whole-carton confirmation stays compatible and an idempotent retry posts once',async()=>{
 const relocations=await import('../src/modules/location-movements/location-movement.service.js');
 const overflow=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'BF03-ALT',locationType:'STORAGE',usableLengthMm:'5000',usableWidthMm:'5000'});
 const point=await m.StockHoldingPoint.findOne({locationId:storageLocation._id});
 const balance=await m.InventoryBalance.findOne({holdingPointId:point._id,batchId:batch._id});
 const options=await relocations.locationMovementOptions(worker,String(warehouse._id));
 assert.ok(options.balances.some(row=>String(row._id)===String(balance._id)));
 for(const enteredQty of ['0.5','1']) await assert.rejects(relocations.createLocationMovement(worker,{idempotencyKey:key(),warehouseId:String(warehouse._id),reason:'Reject fractional or broken carton',lines:[{sourceBalanceId:String(balance._id),sourceBalanceVersion:balance.version,toLocationId:String(overflow._id),enteredUnit:'PIECE',enteredQty}]}),/nguyên|Không tự/);
 const created=await relocations.createLocationMovement(worker,{idempotencyKey:key(),warehouseId:String(warehouse._id),reason:'BF03 full confirmation',lines:[{sourceBalanceId:String(balance._id),sourceBalanceVersion:balance.version,toLocationId:String(overflow._id),enteredUnit:'PIECE',enteredQty:'4'}]});
 const otherRaw=await m.User.create({username:'other-warehouse',fullName:'Other warehouse',passwordHash:'unused',roleId:worker.roleId._id,warehouseIds:[warehouse._id]});
 const other=await m.User.findById(otherRaw._id).populate({path:'roleId',populate:{path:'permissionIds'}});
 await assert.rejects(relocations.confirmLocationMovement(other,created.id,{idempotencyKey:key(),expectedVersion:1,lines:[{lineId:String((await m.TransferOrder.findById(created.id)).items[0]._id),actualQtyBase:'4'}]}),/người lập/);
 const open=await m.TransferOrder.findById(created.id);
 await assert.rejects(relocations.confirmLocationMovement(worker,created.id,{idempotencyKey:key(),expectedVersion:open.version,lines:[{lineId:String(open.items[0]._id),actualQtyBase:'1'}]}),/nguyên thùng/);
 const confirmInput={idempotencyKey:key(),expectedVersion:open.version,lines:[{lineId:String(open.items[0]._id),actualQtyBase:'4'}]};
 await relocations.confirmLocationMovement(worker,created.id,confirmInput);
 await relocations.confirmLocationMovement(worker,created.id,confirmInput);
 assert.equal((await m.TransferOrder.findById(created.id)).workflowStatus,'CONFIRMED');
 assert.equal(await m.StockTransaction.countDocuments({sourceId:created.id,operation:'RELOCATE'}),1);
 const destinationPoint=await m.StockHoldingPoint.findOne({locationId:overflow._id});
 const destinationBalance=await m.InventoryBalance.findOne({holdingPointId:destinationPoint._id,batchId:batch._id});
 const reverse=await relocations.createLocationMovement(worker,{idempotencyKey:key(),warehouseId:String(warehouse._id),reason:'Restore test stock',lines:[{sourceBalanceId:String(destinationBalance._id),sourceBalanceVersion:destinationBalance.version,toLocationId:String(storageLocation._id),enteredUnit:'PIECE',enteredQty:'4'}]});
 const reverseDoc=await m.TransferOrder.findById(reverse.id);
 await relocations.confirmLocationMovement(worker,reverse.id,{idempotencyKey:key(),expectedVersion:reverseDoc.version,lines:[{lineId:String(reverseDoc.items[0]._id),actualQtyBase:'4'}]});
});
run('Warehouse reversal restores PO headroom once without separate approval',async()=>{
 const receipt=await postedReceipt();const attachment=await m.Attachment.create({ownerDocumentType:'goods_receipts',ownerDocumentId:receipt._id,purpose:'TEST',originalName:'test.png',mediaType:'image/png',sizeBytes:10,storageKey:'local-test',checksum:'a'.repeat(64),uploadedBy:worker._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});
 const order=await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);const payload={...input(),expectedVersion:receipt.version,expectedPoVersion:order.version,reason:'Wrong entry',evidenceIds:[String(attachment._id)]};
 const reversal=await reversals.reverseReceipt(worker,receipt._id,payload);await reversals.reverseReceipt(worker,receipt._id,payload);
 assert.equal((await m.StockReversal.findById(reversal.id)).workflowStatus,'POSTED');assert.equal(await m.StockTransaction.countDocuments({reversedTransactionId:receipt.stockTransactionId}),1);assert.equal((await m.PurchaseReceipt.findById(receipt._id)).workflowStatus,'REVERSED');assert.deepEqual((await reconcilePurchasing()).issues,[]);
 const detail = await getDocument(worker, receipt._id, 'GR_PURCHASE');
 assert.equal(detail.capabilities.relocate, false);
 assert.equal(detail.items[0].receivingBalanceId, undefined);
});

run('purchase reversal deducts its own portions on a shared balance with reservations and confirmed relocations', async t => {
 const api = await receivingApi(t);
 const location = await m.WarehouseLocation.create({
  warehouseId: warehouse._id, code: 'IN-REVERSE', locationType: 'RECEIVING', usableLengthMm: '5000', usableWidthMm: '5000',
 });
 const { receipt, post } = await draftPurchaseReceipt('SEALED', { location, quantities: ['1', '1'] });
 await purchaseReceipt.postReceipt(worker, receipt._id, post);
 const source = await m.PurchaseReceipt.findById(receipt._id);
 const unrelated = await postedReceipt('LOOSE', false, 'GOOD', { qtyBase: '4', location });
 const backup = await postedReceipt('SEALED', false, 'GOOD', { location });
 const moves = async doc => (await m.StockTransaction.findById(doc.stockTransactionId)).movements;
 const sourceMoves = await moves(source);
 assert.equal(sourceMoves.length, 2);
 const balanceId = String(sourceMoves[0].toBalanceId);
 const shared = await m.InventoryBalance.findById(balanceId);
 assert.equal(String(shared.quantityBase), '20');
 assert.equal(String((await moves(unrelated))[0].toBalanceId), balanceId);
 assert.equal(String((await moves(backup))[0].toBalanceId), balanceId);
 const relocation = await createLocationMovement(worker, {
  idempotencyKey: key(), warehouseId: String(warehouse._id), reason: 'Move only the loose receipt',
  lines: [{ sourceBalanceId: balanceId, sourceBalanceVersion: shared.version, toLocationId: String(storageLocation._id),
   enteredUnit: 'PIECE', enteredQty: '4', packagingState: 'LOOSE' }],
 });
 assert.match((await reversals.reversalPreflight(worker, source._id)).reason, /Đã lập lệnh/);
 const task = await m.TransferOrder.findById(relocation.id);
 await confirmLocationMovement(worker, relocation.id, { idempotencyKey: key(), expectedVersion: task.version,
  lines: [{ lineId: String(task.items[0]._id), actualQtyBase: '4' }] });
 assert.match((await reversals.reversalPreflight(worker, unrelated._id)).reason, /đã bị chuyển, xuất hoặc mở thùng/);
 assert.equal((await reversals.reversalPreflight(worker, source._id)).eligible, true);
 const reservation = await m.StockReservation.create({
  demandRef: { documentType: 'sales_orders', documentId: key() },
  balanceId, reservedQty: '9', creationKey: key(), createdBy: worker._id,
 });
 assert.match((await reversals.reversalPreflight(worker, source._id)).reason, /chỉ còn khả dụng 7/);
 await m.StockReservation.updateOne({ _id: reservation._id }, { $set: { releasedQty: '5' } });
 assert.equal((await reversals.reversalPreflight(worker, source._id)).eligible, true);
 const order = await m.PurchaseOrder.findById(source.header.purchaseOrderId);
 const reversePath = '/goods-receipts/purchase/' + encodeURIComponent(source._id) + '/reverse';
 const payload = { ...input(), expectedVersion: source.version, expectedPoVersion: order.version, reason: 'Ghi nhầm phiếu' };
 assert.match((await api('POST', reversePath, { ...payload, evidenceIds: [key()] })).body.message, /Bằng chứng không thuộc chứng từ/);
 const reversal = await api('POST', reversePath, payload);
 assert.equal(reversal.status, 200, JSON.stringify(reversal.body));
 const after = await m.InventoryBalance.findById(balanceId);
 assert.equal(String(after.quantityBase), '8');
 assert.deepEqual(after.packagingPortions.map(row => String(row._id)), (await moves(backup))[0].packagingPortionIds.map(String));
 assert.equal(String((await m.StockReservation.findById(reservation._id)).releasedQty), '5');
});

run('reversal reopens a COMPLETED PO but keeps a CLOSED PO terminal',async()=>{
 const reverse=async(status)=>{
  const receipt=await postedReceipt();const attachment=await m.Attachment.create({ownerDocumentType:'goods_receipts',ownerDocumentId:receipt._id,purpose:'TEST',originalName:'test.png',mediaType:'image/png',sizeBytes:10,storageKey:'local-test',checksum:'a'.repeat(64),uploadedBy:worker._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});
  if(status)await m.PurchaseOrder.collection.updateOne({_id:receipt.header.purchaseOrderId},{$set:{workflowStatus:status}});
  const order=await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);
  await reversals.reverseReceipt(worker,receipt._id,{...input(),expectedVersion:receipt.version,expectedPoVersion:order.version,reason:'Wrong entry',evidenceIds:[String(attachment._id)]});
  return (await m.PurchaseOrder.findById(order._id)).workflowStatus;
 };
 assert.equal(await reverse(null),'OPEN');
 assert.equal(await reverse('COMPLETED'),'OPEN');
 assert.equal(await reverse('CLOSED'),'CLOSED');
});
run('PO exposes hasOpenReceivingWork for draft inspections without changing its status',async()=>{
 const receipt=await postedReceipt();const poId=receipt.header.purchaseOrderId;
 await m.PurchaseOrder.collection.updateOne({_id:poId},{$set:{workflowStatus:'PARTIAL'}});
 const flag=async()=>(await getPurchaseOrder(accountant,String(poId))).hasOpenReceivingWork;
 assert.equal(await flag(),false);
 const arrivalId=new mongoose.Types.ObjectId();
 await m.GoodsArrival.collection.insertOne({_id:arrivalId,header:{purchaseOrderId:poId}});
 const inspectionId=new mongoose.Types.ObjectId();
 await m.GoodsInspection.collection.insertOne({_id:inspectionId,workflowStatus:'DRAFT',header:{arrivalId}});
 assert.equal(await flag(),true);
 assert.equal((await getPurchaseOrder(accountant,String(poId))).workflowStatus,'PARTIAL');
 const listed=await listPurchaseOrders(accountant,{page:1,limit:100});
 assert.equal(listed.items.find(row=>row.id===String(poId)).hasOpenReceivingWork,true);
 await m.GoodsInspection.collection.updateOne({_id:inspectionId},{$set:{workflowStatus:'CONFIRMED'}});
 assert.equal(await flag(),false);
 await m.PurchaseOrder.collection.updateOne({_id:poId},{$set:{workflowStatus:'COMPLETED'}});
 await m.GoodsInspection.collection.updateOne({_id:inspectionId},{$set:{workflowStatus:'DRAFT'}});
 assert.equal(await flag(),false);
});
run('PO list batches receipt quantities and filters outstanding before pagination', async (t) => {
 const search = `PO-LIST-${key()}`;
 const lineId = new mongoose.Types.ObjectId();
 const decimal = mongoose.Types.Decimal128.fromString;
 const orders = Array.from({ length: 4 }, (_, index) => ({
  _id: new mongoose.Types.ObjectId(), documentNo: `${search}-${index}`,
  documentKind: 'PO', workflowStatus: 'OPEN', createdAt: new Date(2026, 0, 4 - index),
  header: { warehouseId: warehouse._id },
  items: [{ _id: lineId, qtyBase: decimal('10'), cancelledRemainderQtyBase: decimal('1') }],
 }));
 const orderIds = orders.map(order => order._id);
 t.after(async () => {
  await m.PurchaseReceipt.collection.deleteMany({ 'header.purchaseOrderId': { $in: orderIds } });
  await m.PurchaseOrder.collection.deleteMany({ _id: { $in: orderIds } });
 });
 await m.PurchaseOrder.collection.insertMany(orders);
 await m.PurchaseReceipt.collection.insertMany([
  [0, 'POSTED', '9'], [1, 'POSTED', '6'], [1, 'DRAFT', '3'],
  [1, 'REVERSED', '9'], [2, 'POSTED', '9'],
 ].map(([index, workflowStatus, qtyBase], i) => ({
  documentKind: 'PURCHASE', documentNo: `${search}-GR-${i}`, workflowStatus,
  header: { purchaseOrderId: orders[index]._id },
  items: [{ purchaseOrderItemId: lineId, qtyBase: decimal(qtyBase) }],
 })));

 const receiptFind = t.mock.method(m.PurchaseReceipt, 'find');
 const quantityQueries = () => receiptFind.mock.calls.map(({ arguments: [filter] }) => filter)
  .filter(filter => filter.workflowStatus?.$in)
  .map(filter => filter['header.purchaseOrderId'].$in.map(String));
 const ids = orderIds.map(String);
 const page = await listPurchaseOrders(accountant, { search, page: 2, limit: 1 });
 assert.equal(page.total, 4);
 assert.deepEqual(page.items.map(row => row.id), [ids[1]]);
 assert.deepEqual(quantityQueries(), [[ids[1]]]);
 assert.deepEqual(page.items[0].quantities[0], {
  lineId: String(lineId), orderedQtyBase: '10', receivedQtyBase: '6',
  cancelledQtyBase: '1', outstandingQtyBase: '3', openDraftCommitmentQtyBase: '3',
  acceptanceHeadroomQtyBase: '0', quantityState: 'KNOWN',
 });
 assert.equal(page.items[0].hasOpenReceivingWork, true);

 receiptFind.mock.resetCalls();
 const outstanding = await listPurchaseOrders(accountant, { search, outstanding: 'YES', page: 2, limit: 1 });
 assert.equal(outstanding.total, 2);
 assert.deepEqual(outstanding.items.map(row => row.id), [ids[3]]);
 assert.deepEqual(quantityQueries(), [ids]);

 const settled = await listPurchaseOrders(accountant, { search, outstanding: 'NO', page: 1, limit: 10 });
 assert.equal(settled.total, 2);
 assert.deepEqual(settled.items.map(row => row.id), [ids[0], ids[2]]);
 const unknown = await listPurchaseOrders(accountant, { search, outstanding: 'UNKNOWN', page: 1, limit: 10 });
 assert.deepEqual(unknown, { items: [], total: 0, page: 1, limit: 10 });
});
run('native transfer dispatch, independent receipt and putaway reconcile all movement legs',async()=>{
 const transfers=await import('../src/modules/transfers/transfer.service.js');
 const differences=await import('../src/modules/transfers/transfer-differences.js');
 const initialPoint=await m.StockHoldingPoint.findOne({locationId:storageLocation._id});
 const initialBalance=initialPoint&&await m.InventoryBalance.findOne({holdingPointId:initialPoint._id,batchId:batch._id,qualityStatus:'GOOD',ownerType:'STORE'});
 // Bootstrap stock only when running this scenario alone in the isolated test database.
 if(!initialBalance||Number(initialBalance.quantityBase)<8){
   const receipt=await postedReceipt();
   const posting=await m.StockTransaction.findById(receipt.stockTransactionId);
   const stock=await m.InventoryBalance.findById(posting.movements[0].toBalanceId);
   const move=await createLocationMovement(worker,{idempotencyKey:key(),warehouseId:String(warehouse._id),reason:'BF04 isolated fixture',lines:[{sourceBalanceId:String(stock._id),sourceBalanceVersion:stock.version,toLocationId:String(storageLocation._id),enteredUnit:'PIECE',enteredQty:'8'}]});
   const task=await m.TransferOrder.findById(move.id);
   await confirmLocationMovement(worker,move.id,{idempotencyKey:key(),expectedVersion:task.version,lines:[{lineId:String(task.items[0]._id),actualQtyBase:'8'}]});
 }
 const destination=await m.Warehouse.create({code:'DEST',name:'Destination',lengthMm:'10000',widthMm:'10000',clearHeightMm:'3000'});
 const staging=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'OUT',locationType:'STAGING',usableLengthMm:'5000',usableWidthMm:'5000'});
 const inbound=await m.WarehouseLocation.create({warehouseId:destination._id,code:'IN',locationType:'RECEIVING',usableLengthMm:'5000',usableWidthMm:'5000'});
 const target=await m.WarehouseLocation.create({warehouseId:destination._id,code:'ST',locationType:'STORAGE',usableLengthMm:'5000',usableWidthMm:'5000'});
 const customRole=await m.Role.create({code:'TRANSFER_OPERATOR',name:'Custom transfer operator',permissionIds:worker.roleId.permissionIds.map(p=>p._id),isSystemRole:false});
 const recipient=await m.User.create({username:'receiver',fullName:'Receiver',passwordHash:'unused',roleId:customRole._id,warehouseIds:[destination._id]});
 const actor=await m.User.findById(recipient._id).populate({path:'roleId',populate:{path:'permissionIds'}});
 const reads=await import('../src/modules/transfers/transfer.service.js');
 const selections=await reads.transferOptions(actor,String(destination._id));
 assert.ok(selections.warehouses.some(row=>String(row._id)===String(destination._id)));
 assert.ok(selections.warehouses.some(row=>String(row._id)===String(warehouse._id)));
 assert.deepEqual(selections.sourceWarehouseIds,[String(destination._id)]);
 // Request creators may browse another warehouse's stock to raise a destination request.
 assert.ok((await reads.transferOptions(actor,String(warehouse._id))).locations.length);
 const request=await transfers.createRequest(worker,{idempotencyKey:key(),sourceWarehouseId:String(warehouse._id),destinationWarehouseId:String(destination._id),reason:'Transfer test',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'8'}]});
 await transfers.reviewRequest(owner,request.id,{idempotencyKey:key(),expectedVersion:1,decision:'APPROVE',reason:'Approved test'});
 const req=await m.WarehouseTransferRequest.findById(request.id),point=await m.StockHoldingPoint.findOne({locationId:storageLocation._id}),balance=await m.InventoryBalance.findOne({holdingPointId:point._id,batchId:batch._id});
 const dispatch=await transfers.createDispatch(worker,request.id,{idempotencyKey:key(),expectedVersion:req.version,lines:[{requestLineId:String(req.items[0]._id),sourceBalanceId:String(balance._id),stagingLocationId:String(staging._id),qtyBase:'8'}]});
 const pick=await transfers.createRequirement(worker,dispatch.id,{idempotencyKey:key(),expectedVersion:1});
 await transfers.confirmTask(worker,pick.id,{idempotencyKey:key(),expectedVersion:1,recipientName:'Transporter'});
 let shipped=await m.TransferDispatch.findById(dispatch.id);assert.equal(shipped.handovers.length,1);
 await assert.rejects(differences.proposeDifference(worker,dispatch.id,{idempotencyKey:key(),expectedVersion:shipped.version,reason:'Source cannot report',lines:[{dispatchLineId:String(shipped.items[0]._id),qtyBase:'4'}]}),error=>error.statusCode===403);
 await assert.rejects(differences.proposeDifference(owner,dispatch.id,{idempotencyKey:key(),expectedVersion:shipped.version,reason:'Global view is not destination assignment',lines:[{dispatchLineId:String(shipped.items[0]._id),qtyBase:'4'}]}),error=>error.statusCode===403);
 const eligible = { receivable: 'true', page: 1, limit: 10, destinationWarehouseId: String(destination._id), status: ['POSTED', 'DRAFT'] };
 assert.deepEqual((await reads.listDispatches(actor, eligible)).items.map(row => row._id), [dispatch.id]);
 assert.equal((await reads.listDispatches(worker, eligible)).total, 0);
 assert.equal((await reads.getDispatch(actor, dispatch.id)).receivableLines[0].remainingQtyBase, '8');
 const { listQuery } = await import('../src/modules/transfers/transfer.validation.js');
 assert.ok((await reads.listTransfers(actor, listQuery.parse({ status: 'APPROVED,OPEN' }))).items.some(row => row._id === request.id));
 const received=await transfers.receiveTransfer(actor,dispatch.id,{idempotencyKey:key(),expectedVersion:shipped.version,lines:[{dispatchLineId:String(shipped.items[0]._id),locationId:String(inbound._id),qtyBase:'8',qualityCode:'GOOD'}]});
 assert.equal((await reads.listDispatches(actor, eligible)).total, 0);
 const receivingDoc=await m.TransferReceipt.findById(received.id);
 const autoRequirement=await m.InternalTransferRequirement.findOne({'header.sourceDocumentId':received.id});
 const putting=await m.TransferOrder.findOne({'header.requirementId':autoRequirement._id});
 assert.equal(putting.header.taskKind,'PUTAWAY');assert.equal(putting.items.length,0);
 assert.equal((await m.WarehouseTransferRequest.findById(request.id)).workflowStatus,'APPROVED');
 const sameTask=await transfers.createRequirement(actor,received.id,{idempotencyKey:key(),expectedVersion:1});
 assert.equal(sameTask.id,String(putting._id));assert.equal(await m.InternalTransferRequirement.countDocuments({'header.sourceDocumentId':received.id}),1);
 await assert.rejects(reads.getPutawayTask(worker,String(putting._id)));
 const taskView=await reads.getPutawayTask(actor,String(putting._id));assert.equal(taskView.lines[0].toLocationId,null);
 assert.equal(taskView.warehouseLabel,destination.name);assert.equal(taskView.lines[0].lotLabel,batch.manufacturerLot);assert.equal(taskView.lines[0].fromLocationLabel,inbound.code);
 await assert.rejects(transfers.confirmTask(actor,String(putting._id),{idempotencyKey:key(),expectedVersion:1}),/vị trí đích/);
 await assert.rejects(transfers.confirmTask(actor,String(putting._id),{idempotencyKey:key(),expectedVersion:1,destinations:[{receiptLineId:String(receivingDoc.items[0]._id),locationId:String(storageLocation._id)}]}));
 assert.equal((await m.TransferOrder.findById(putting._id)).items.length,0);
 const putInput={idempotencyKey:key(),expectedVersion:1,destinations:[{receiptLineId:String(receivingDoc.items[0]._id),locationId:String(target._id)}]};
 await transfers.confirmTask(actor,String(putting._id),putInput);await transfers.confirmTask(actor,String(putting._id),putInput);
 assert.equal(await m.StockTransaction.countDocuments({sourceId:putting._id}),1);
 assert.equal((await m.WarehouseTransferRequest.findById(request.id)).workflowStatus,'COMPLETED');assert.deepEqual((await reconcilePurchasing()).issues,[]);
 const reverseStaging=await m.WarehouseLocation.create({warehouseId:destination._id,code:'BACK-OUT',locationType:'STAGING',usableLengthMm:'5000',usableWidthMm:'5000'});
 const quarantine=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'BF04-Q',locationType:'QUARANTINE',usableLengthMm:'5000',usableWidthMm:'5000'});
 // Approve before the reverse leg consumes target stock: approval checks free stock but does not reserve it.
 const partial=await transfers.createRequest(actor,{idempotencyKey:key(),sourceWarehouseId:String(destination._id),destinationWarehouseId:String(warehouse._id),reason:'Partial completion remains explicit',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'8'}]});
 await transfers.reviewRequest(owner,partial.id,{idempotencyKey:key(),expectedVersion:1,decision:'APPROVE',reason:'Approved partial fixture'});
 const reverseRequest=await transfers.createRequest(actor,{idempotencyKey:key(),sourceWarehouseId:String(destination._id),destinationWarehouseId:String(warehouse._id),reason:'Damaged receipt completion',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'4'}]});
 await transfers.reviewRequest(owner,reverseRequest.id,{idempotencyKey:key(),expectedVersion:1,decision:'APPROVE',reason:'Approved damaged path'});
 const reverseDoc=await m.WarehouseTransferRequest.findById(reverseRequest.id),targetPoint=await m.StockHoldingPoint.findOne({locationId:target._id}),targetBalance=await m.InventoryBalance.findOne({holdingPointId:targetPoint._id,batchId:batch._id});
 const reverseDispatch=await transfers.createDispatch(actor,reverseRequest.id,{idempotencyKey:key(),expectedVersion:reverseDoc.version,lines:[{requestLineId:String(reverseDoc.items[0]._id),sourceBalanceId:String(targetBalance._id),stagingLocationId:String(reverseStaging._id),qtyBase:'4'}]});
 const reversePick=await transfers.createRequirement(actor,reverseDispatch.id,{idempotencyKey:key(),expectedVersion:1});
 await transfers.confirmTask(actor,reversePick.id,{idempotencyKey:key(),expectedVersion:1,recipientName:'Return carrier'});
 let reverseShipped=await m.TransferDispatch.findById(reverseDispatch.id);
 const discrepancy=await differences.proposeDifference(worker,reverseDispatch.id,{idempotencyKey:key(),expectedVersion:reverseShipped.version,reason:'Destination reported missing before final inspection',lines:[{dispatchLineId:String(reverseShipped.items[0]._id),qtyBase:'4'}]});
 reverseShipped=await m.TransferDispatch.findById(reverseDispatch.id);
 const damagedReceipt=await transfers.receiveTransfer(worker,reverseDispatch.id,{idempotencyKey:key(),expectedVersion:reverseShipped.version,lines:[{dispatchLineId:String(reverseShipped.items[0]._id),locationId:String(quarantine._id),qtyBase:'4',qualityCode:'DAMAGED',damageReason:'Damaged in test'}]});
 assert.equal(await m.InternalTransferRequirement.countDocuments({'header.sourceDocumentId':damagedReceipt.id}),0);
 assert.equal((await m.WarehouseTransferRequest.findById(reverseRequest.id)).workflowStatus,'APPROVED');
 await differences.reviewDifference(owner,discrepancy.id,{idempotencyKey:key(),expectedVersion:1,decision:'APPROVE',reason:'Receipt resolves the reported difference',receiptId:damagedReceipt.id});
 assert.equal((await m.WarehouseTransferRequest.findById(reverseRequest.id)).workflowStatus,'COMPLETED');
 const partialReq=await m.WarehouseTransferRequest.findById(partial.id),remaining=await m.InventoryBalance.findOne({holdingPointId:(await m.StockHoldingPoint.findOne({locationId:target._id}))._id,batchId:batch._id});
 const partDispatch=await transfers.createDispatch(actor,partial.id,{idempotencyKey:key(),expectedVersion:partialReq.version,lines:[{requestLineId:String(partialReq.items[0]._id),sourceBalanceId:String(remaining._id),stagingLocationId:String(reverseStaging._id),qtyBase:'4'}]});
 const partPick=await transfers.createRequirement(actor,partDispatch.id,{idempotencyKey:key(),expectedVersion:1});
 await transfers.confirmTask(actor,partPick.id,{idempotencyKey:key(),expectedVersion:1,recipientName:'Partial carrier'});
 const partShipped=await m.TransferDispatch.findById(partDispatch.id);
 const partReceipt=await transfers.receiveTransfer(worker,partDispatch.id,{idempotencyKey:key(),expectedVersion:partShipped.version,lines:[{dispatchLineId:String(partShipped.items[0]._id),locationId:String(receivingLocation._id),qtyBase:'4',qualityCode:'GOOD'}]});
 const partRequirement=await m.InternalTransferRequirement.findOne({'header.sourceDocumentId':partReceipt.id}),partTask=await m.TransferOrder.findOne({'header.requirementId':partRequirement._id}),partReceived=await m.TransferReceipt.findById(partReceipt.id);
 await transfers.confirmTask(worker,String(partTask._id),{idempotencyKey:key(),expectedVersion:1,destinations:[{receiptLineId:String(partReceived.items[0]._id),locationId:String(storageLocation._id)}]});
 const beforePartialClose=await m.WarehouseTransferRequest.findById(partial.id);assert.equal(beforePartialClose.workflowStatus,'APPROVED');
 const closed=await transfers.closePartialRequest(worker,partial.id,{idempotencyKey:key(),expectedVersion:beforePartialClose.version,reason:'Stop after one trip'});
 assert.equal(closed.workflowStatus,'COMPLETED');assert.equal((await reads.getTransfer(worker,partial.id)).lineProgress[0].dispatchedQtyBase,'4');assert.equal((await m.WarehouseTransferRequest.findById(partial.id)).header.closureMode,'PARTIAL');
});

run('purchase and custody intake estimate occupied volume and retain measured overrides', async () => {
 const assertPortion = async (receipt, state, volume) => {
  assert.equal(receipt.workflowStatus, 'POSTED');
  const posting = await m.StockTransaction.findById(receipt.stockTransactionId);
  const [movement] = posting.movements;
  assert.equal(movement.packagingPortionIds.length, 1);
  const balance = await m.InventoryBalance.findById(movement.toBalanceId);
  const portion = balance.packagingPortions.id(movement.packagingPortionIds[0]);
  assert.equal(portion.packagingState, state);
  assert.equal(String(portion.quantityBase), String(receipt.items[0].qtyBase));
  assert.equal(String(portion.measuredVolumeMm3), volume);
 };
 await assertPortion(await postedReceipt('OPENED', false, 'GOOD', { qtyBase: '5' }), 'OPEN', '38440000');
 await assertPortion(await postedReceipt('TORN', false, 'GOOD', { qtyBase: '3' }), 'OPEN', '19220000');
 await assertPortion(await postedReceipt('UNKNOWN', true, 'DAMAGED', { qtyBase: '3' }), 'OPEN', '19220000');
 await assertPortion(await postedReceipt('LOOSE', false, 'GOOD', { qtyBase: '3' }), 'LOOSE', '10800000');
 await assertPortion(await postedReceipt('OPENED', false, 'GOOD', {
  qtyBase: '3', portion: { packagingState: 'LOOSE', measuredVolumeMm3: '1234.567' },
 }), 'LOOSE', '1234.567');
 await assert.deepEqual((await reconcilePurchasing()).issues, []);
});
async function draftPurchaseReceipt(condition, { location = receivingLocation, quantities = ['2'], custodyQty, custodyQualityCode = 'GOOD' } = {}) {
  const requestInput={creationKey:key(),action:'SUBMIT',warehouseId:String(warehouse._id),neededOn:fixtureDay,triggerReason:'Test',lines:[{productId:String(product._id),lotId:String(batch._id),enteredUnit:'BOX',enteredQty:'2',reasonNote:'Test'}]};
  await acknowledgeIndependentNeed(requestInput);const created=await rr.createReplenishment(worker,requestInput);let request=await m.ReplenishmentRequest.findById(created.id);
  await rr.reviewReplenishment(owner,created.id,{...input(),expectedVersion:request.version,decision:'APPROVE',reason:'Test',lines:request.items.map(i=>({lineId:String(i._id),approvedQtyBase:'8'}))});request=await m.ReplenishmentRequest.findById(created.id);
  const order=await po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier._id),expectedOn:fixtureDay,currency:'VND',lines:[{rrLineId:String(request.items[0]._id),approvalId:String(request.header.latestDecisionId),uomCode:'PIECE',enteredQty:'8',priceUnit: 'PIECE', unitPurchasePrice:'1'}]});
  await po.confirmPurchaseOrder(accountant,order.id,{...input(),expectedVersion:1});let orderDoc=await m.PurchaseOrder.findById(order.id);
  const line = { poLineId: String(orderDoc.items[0]._id), lotId: String(batch._id), enteredUnit: 'BOX', qualityCode: 'GOOD', packagingCondition: condition };
  const lines = quantities.map(enteredQty => ({ ...line, enteredQty, ownershipDecision: 'ACCEPT' }));
  if (custodyQty) lines.push({ ...line, enteredQty: custodyQty, qualityCode: custodyQualityCode, ownershipDecision: 'CUSTODY' });
  const inspection=await receiving.createInspection(worker,order.id,{creationKey:key(),expectedPoVersion:orderDoc.version,arrivedAt:new Date().toISOString(),lines});
  const inspected=await m.GoodsInspection.findById(inspection.id);
  const destinations = inspected.items.filter(row => row.details.ownershipDecision === 'ACCEPT')
    .map(row => ({ inspectionItemId: String(row._id), locationId: String(location._id) }));
  const confirmed=await receiving.confirmInspection(worker,inspection.id,{...input(),expectedVersion:inspected.version,expectedPoVersion:orderDoc.version,destinations});
  const receipt=await m.PurchaseReceipt.findById(confirmed.resultRefs.find(r=>r.documentType==='goods_receipts').documentId);
  const custodyId = confirmed.resultRefs.find(ref => ref.documentType === 'custody_receipts')?.documentId;
  return {receipt,custodyId,post:{...input(),expectedVersion:1,expectedPoVersion:(await m.PurchaseOrder.findById(order.id)).version}};
}

run('confirming accepted and pending inspection lines creates separate purchase and custody drafts', async () => {
 const { receipt, custodyId } = await draftPurchaseReceipt('OPENED', {
  quantities: ['1'], custodyQty: '1', custodyQualityCode: 'PENDING',
 });
 const held = await m.CustodyReceipt.findById(custodyId);
 const inspection = await m.GoodsInspection.findById(receipt.items[0].inspectionId);
 assert.equal(inspection.workflowStatus, 'CONFIRMED');
 assert.deepEqual(inspection.items.map(item => item.details.qualityCode), ['GOOD', 'PENDING']);
 assert.deepEqual(inspection.items.map(item => item.details.ownershipDecision), ['ACCEPT', 'CUSTODY']);
 assert.equal(receipt.workflowStatus, 'DRAFT');
 assert.equal(held.workflowStatus, 'DRAFT');
 assert.deepEqual(receipt.items.map(item => String(item.qtyBase)), ['4']);
 assert.deepEqual(held.items.map(item => String(item.qtyBase)), ['4']);
});

run('purchase inspection requires the base unit for loose goods, including saved drafts', async t => {
 const { receipt } = await draftPurchaseReceipt('SEALED', { quantities: ['1'] });
 const order = await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);
 const api = await receivingApi(t);
 const createPath = '/purchase-orders/' + encodeURIComponent(order.id) + '/inspections';
 const form = { expectedPoVersion: order.version, arrivedAt: new Date().toISOString() };
 const carton = {
  poLineId: String(order.items[0]._id), lotId: String(batch._id), enteredUnit: 'BOX',
  enteredQty: '1', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'SEALED',
 };
 const looseCarton = { ...carton, packagingCondition: 'LOOSE' };
 const unitError = /Hàng lẻ phải nhập theo đơn vị gốc/;
 const rejected = await api('POST', createPath, { ...form, creationKey: key(), lines: [looseCarton] });
 assert.equal(rejected.status, 400);
 assert.match(rejected.body.message, unitError);
 const rejectedFractional = await api('POST', createPath, {
  ...form, creationKey: key(), lines: [{ ...looseCarton, enteredQty: '1.5' }],
 });
 assert.equal(rejectedFractional.status, 400);
 assert.match(rejectedFractional.body.message, unitError);

 const draft = await api('POST', createPath, { ...form, creationKey: key(), lines: [carton] });
 assert.equal(draft.status, 200, draft.body.message);
 const inspection = await m.GoodsInspection.findById(draft.body.data.id);
 const path = '/goods-inspections/' + encodeURIComponent(inspection.id);
 const itemId = String(inspection.items[0]._id);
 const update = line => api('PUT', path, {
  ...form, ...input(), expectedVersion: inspection.version, lines: [{ ...line, id: itemId }],
 });
 const invalidUpdate = await update(looseCarton);
 assert.equal(invalidUpdate.status, 400);
 assert.match(invalidUpdate.body.message, unitError);

 // Simulate a draft saved before the packaging and unit check was introduced.
 await m.GoodsInspection.collection.updateOne({ _id: inspection._id }, { $set: { 'items.0.details.packagingCondition': 'LOOSE' } });
 await m.GoodsArrival.collection.updateOne({ _id: inspection.header.arrivalId }, { $set: { 'items.0.packagingCondition': 'LOOSE' } });
 const confirm = expectedVersion => api('POST', path + '/confirm', {
  ...input(), expectedVersion, expectedPoVersion: order.version,
  destinations: [{ inspectionItemId: itemId, locationId: String(receivingLocation._id) }],
 });
 const blocked = await confirm(inspection.version);
 assert.equal(blocked.status, 400);
 assert.match(blocked.body.message, unitError);
 assert.equal((await m.GoodsInspection.findById(inspection._id)).workflowStatus, 'DRAFT');
 assert.equal(await m.PurchaseReceipt.countDocuments({ 'items.inspectionId': inspection._id }), 0);

 const updated = await update({ ...looseCarton, enteredUnit: 'PIECE', enteredQty: '4' });
 assert.equal(updated.status, 200, updated.body.message);
 await m.Uom.updateOne({ code: 'PIECE' }, { $set: { isCarton: true } });
 try {
  const cartonBaseUnit = await confirm(updated.body.data.version);
  assert.equal(cartonBaseUnit.status, 400);
  assert.match(cartonBaseUnit.body.message, unitError);
 } finally {
  await m.Uom.updateOne({ code: 'PIECE' }, { $set: { isCarton: false } });
 }
 const confirmed = await confirm(updated.body.data.version);
 assert.equal(confirmed.status, 200, confirmed.body.message);
 assert.equal(confirmed.body.data.workflowStatus, 'CONFIRMED');
 const saved = await m.GoodsInspection.findById(inspection._id);
 assert.equal(saved.items[0].enteredUnit, 'PIECE');
 assert.equal(saved.items[0].details.packagingCondition, 'LOOSE');
 assert.equal(String(saved.items[0].qtyBase), '4');

 const createdReceiptId = confirmed.body.data.resultRefs.find(ref => ref.documentType === 'goods_receipts')?.documentId;
 assert.ok(createdReceiptId);
 // BR-KH-17: correction is only open once the receipt was posted and reversed.
 const poAfterConfirm = await m.PurchaseOrder.findById(order._id);
 await purchaseReceipt.postReceipt(worker, createdReceiptId, { ...input(), expectedVersion: 1, expectedPoVersion: poAfterConfirm.version });
 const postedLoose = await m.PurchaseReceipt.findById(createdReceiptId);
 const poAfterPost = await m.PurchaseOrder.findById(order._id);
 await reversals.reverseReceipt(worker, createdReceiptId, {
  ...input(), expectedVersion: postedLoose.version, expectedPoVersion: poAfterPost.version, reason: 'Reverse before correction check',
 });
 const poAfterCancel = await m.PurchaseOrder.findById(order._id);
 const invalidCorrection = await api('POST', path + '/corrections', {
  ...form, ...input(), expectedVersion: confirmed.body.data.version, expectedPoVersion: poAfterCancel.version,
  reason: 'Verify correction rejects carton unit on loose goods', lines: [looseCarton],
 });
 assert.equal(invalidCorrection.status, 400);
 assert.match(invalidCorrection.body.message, unitError);
});

run('purchase intake rejects declared volume for SEALED and SEALED-only packaging for opened goods',async()=>{
 await assert.rejects(postedReceipt('SEALED', false, 'GOOD', { qtyBase: '3' }), /Dòng nguyên thùng phải đủ số viên/);
 const snapshot={packageUnit:'Thùng',baseUnitsPerPackage:'4',outerLengthMm:'620',outerWidthMm:'620',outerHeightMm:'50'};
 const sealed=await draftPurchaseReceipt('SEALED');
 await assert.rejects(purchaseReceipt.postReceipt(worker,sealed.receipt._id,{...sealed.post,packaging:[{lineId:String(sealed.receipt.items[0]._id),portions:[{packagingState:'SEALED',sealedPackCount:2,quantityBase:'8',measuredVolumeMm3:'1',packagingSnapshot:snapshot}]}]}),/không khai thể tích/);
 await assert.rejects(purchaseReceipt.postReceipt(worker,sealed.receipt._id,{...sealed.post,packaging:[{lineId:String(sealed.receipt.items[0]._id),portions:[{packagingState:'SEALED',sealedPackCount:2,quantityBase:'8',packagingSnapshot:snapshot}]},{lineId:String(sealed.receipt.items[0]._id),portions:[{packagingState:'OPEN',quantityBase:'8',measuredVolumeMm3:'1'}]}]}),/trùng/);
 const opened=await draftPurchaseReceipt('TORN');
 await assert.rejects(purchaseReceipt.postReceipt(worker,opened.receipt._id,{...opened.post,packaging:[{lineId:String(opened.receipt.items[0]._id),portions:[{packagingState:'SEALED',sealedPackCount:2,quantityBase:'8',packagingSnapshot:snapshot}]}]}),/phải có phần hàng mở\/lẻ/);
 assert.equal(await m.StockTransaction.countDocuments({sourceId:{$in:[sealed.receipt._id,opened.receipt._id]}}),0);
});

run('a draft purchase receipt rejects two destinations for the same line', async () => {
 const { receipt } = await draftPurchaseReceipt('SEALED');
 const destination = await m.WarehouseLocation.create({
  warehouseId: warehouse._id, code: 'DESTINATION-TEST', locationType: 'RECEIVING',
  usableLengthMm: '5000', usableWidthMm: '5000',
 });
 const lineId = String(receipt.items[0]._id);
 const change = { ...input(), expectedVersion: receipt.version, reason: 'Move to another receiving bay' };
 const original = { lineId, receivingLocationId: String(receivingLocation._id) };
 const replacement = { lineId, receivingLocationId: String(destination._id) };
 await assert.rejects(purchaseReceipt.changeDestinations(worker, receipt._id, {
  ...change, lines: [original, replacement],
 }), /Mỗi dòng chỉ chọn một vị trí/);

 const current = await m.PurchaseReceipt.findById(receipt._id);
 assert.equal(current.version, receipt.version);
 assert.equal(String(current.items.id(lineId).destinationLocationId), original.receivingLocationId);
 await purchaseReceipt.changeDestinations(worker, receipt._id, { ...change, lines: [replacement] });
 const updated = await m.PurchaseReceipt.findById(receipt._id);
 assert.equal(updated.version, receipt.version + 1);
 assert.equal(String(updated.items.id(lineId).destinationLocationId), replacement.receivingLocationId);
});

run('replacing a confirmed inspection records corrected delivery details on the new arrival', async () => {
 const { receipt, post } = await draftPurchaseReceipt('SEALED');
 const inspection = await m.GoodsInspection.findById(receipt.items[0].inspectionId);
 const arrival = await m.GoodsArrival.findById(inspection.header.arrivalId);
 const evidence = await m.Attachment.create({
  ownerDocumentType: 'goods_inspections', ownerDocumentId: inspection._id, purpose: 'TEST',
  originalName: 'correction.png', mediaType: 'image/png', sizeBytes: 10, storageKey: key(),
  checksum: 'a'.repeat(64), uploadedBy: worker._id, uploadedAt: new Date(),
  accessCategory: 'BUSINESS', status: 'ATTACHED',
 });
 const correctionInput = {
  ...input(), expectedVersion: inspection.version, expectedPoVersion: post.expectedPoVersion,
  arrivedAt: new Date(+arrival.header.arrivedAt - 60_000).toISOString(),
  deliveryReference: 'CORRECTED-DELIVERY', deliveredBy: 'Corrected driver',
  reason: 'Correct the delivery record', evidenceIds: [String(evidence._id)],
  lines: [{
   poLineId: String(receipt.items[0].purchaseOrderItemId), lotId: String(batch._id),
   enteredQty: '2', enteredUnit: 'BOX', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'SEALED',
  }],
 };
 await assert.rejects(correction.replaceInspection(worker, inspection._id, correctionInput), /Cần xử lý 1 chứng từ/);
 // BR-KH-17 (03/12/2026): correction follows a posted-then-reversed receipt; a draft receipt goes through reopen.
 await purchaseReceipt.postReceipt(worker, receipt._id, post);
 const posted = await m.PurchaseReceipt.findById(receipt._id);
 let order = await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);
 await reversals.reverseReceipt(worker, posted._id, {
  ...input(), expectedVersion: posted.version, expectedPoVersion: order.version, reason: correctionInput.reason,
 });
 order = await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);
 const result = await correction.replaceInspection(worker, inspection._id, {
  ...correctionInput, expectedPoVersion: order.version,
 });

 const replacement = await m.GoodsInspection.findById(result.id);
 assert.equal(replacement.workflowStatus, 'DRAFT');
 assert.equal(String(replacement.header.previousInspectionId), String(inspection._id));
 const correctedArrival = await m.GoodsArrival.findById(replacement.header.arrivalId);
 assert.notEqual(String(correctedArrival._id), String(arrival._id));
 assert.equal(correctedArrival.header.arrivedAt.toISOString(), correctionInput.arrivedAt);
 assert.equal(correctedArrival.header.deliveredBy, correctionInput.deliveredBy);
 assert.equal(correctedArrival.header.deliveryReference, correctionInput.deliveryReference);
 assert.equal(correctedArrival.header.recordedAt, undefined);
 const originalArrival = await m.GoodsArrival.findById(arrival._id);
 assert.equal(originalArrival.workflowStatus, 'RECORDED');
 assert.deepEqual(originalArrival.header.toObject(), arrival.header.toObject());
});

run('inspection correction returns all blockers and succeeds after reversing purchase and cancelling custody', async t => {
 const api = await receivingApi(t);
 const { receipt, custodyId, post } = await draftPurchaseReceipt('SEALED', { quantities: ['1'], custodyQty: '1' });
 await purchaseReceipt.postReceipt(worker, receipt._id, post);
 const posted = await m.PurchaseReceipt.findById(receipt._id);
 const inspection = await m.GoodsInspection.findById(receipt.items[0].inspectionId);
 const path = '/goods-inspections/' + encodeURIComponent(inspection._id);
 const heldPath = '/custody-receipts/' + encodeURIComponent(custodyId);
 const held = await m.CustodyReceipt.findById(custodyId);
 let order = await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);
 const preflight = await api('GET', path + '/correction-preflight');
 assert.equal(preflight.status, 200);
 const { eligible, blockers, inspectionVersion } = preflight.body.data;
 assert.equal(eligible, false);
 assert.equal(inspectionVersion, inspection.version);
 assert.deepEqual(blockers.map(row => [row.documentId, row.action, row.workflowStatus]), [
  [String(receipt._id), 'REVERSE_RECEIPT', 'POSTED'], [custodyId, 'CANCEL_CUSTODY', 'DRAFT'],
 ]);
 // 03/12/2026: a posted receipt blocks both ways until it is reversed.
 assert.deepEqual(pick((await api('GET', path)).body.data.capabilities, 'correct', 'reopen'), { correct: false, reopen: false });
 assert.equal((await api('GET', heldPath)).body.data.capabilities.cancel, true);
 assert.equal((await api('GET', path + '/correction-preflight', undefined, accountant)).status, 403);
 const payload = { ...input(), expectedVersion: inspectionVersion, expectedPoVersion: order.version,
  arrivedAt: new Date().toISOString(), reason: 'Sửa kết quả kiểm', lines: [{
   poLineId: String(receipt.items[0].purchaseOrderItemId), lotId: String(batch._id), enteredQty: '1',
   enteredUnit: 'BOX', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'SEALED',
  }] };
 const blocked = await api('POST', path + '/corrections', payload);
 assert.equal(blocked.status, 400);
 assert.match(blocked.body.message, /Cần xử lý 2 chứng từ/);
 assert.deepEqual(blocked.body.fieldErrors, blockers);
 const cancel = { ...input(), expectedVersion: held.version, reason: 'Hủy giữ hộ nháp' };
 const cancelled = await api('POST', heldPath + '/cancel', cancel);
 assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
 assert.equal(cancelled.body.data.workflowStatus, 'CANCELLED');
 assert.equal((await api('POST', heldPath + '/cancel', cancel)).body.data.replayed, true);
 const cancelledDoc = await m.CustodyReceipt.findById(custodyId);
 assert.equal(String(cancelledDoc.cancelledBy), String(worker._id));
 assert.ok(cancelledDoc.cancelledAt);
 assert.equal(cancelledDoc.cancelReason, cancel.reason);
 assert.equal(await m.StockTransaction.countDocuments({ sourceId: custodyId }), 0);
 assert.equal((await m.PurchaseOrder.findById(order._id)).version, order.version);
 assert.equal((await m.GoodsInspection.findById(inspection._id)).version, inspectionVersion);
 assert.equal((await api('GET', '/custody-receipts?status=CANCELLED')).body.data.items.some(row => row.id === custodyId), true);
 await reversals.reverseReceipt(worker, posted._id, {
  ...input(), expectedVersion: posted.version, expectedPoVersion: order.version, reason: payload.reason,
 });
 order = await m.PurchaseOrder.findById(order._id);
 assert.deepEqual((await api('GET', path + '/correction-preflight')).body.data, {
  eligible: true, blockers: [], inspectionVersion,
 });
 assert.deepEqual(pick((await api('GET', path)).body.data.capabilities, 'correct', 'reopen'), { correct: true, reopen: false });
 const reopenAfterReversal = await api('POST', path + '/reopen', {
  ...input(), expectedVersion: inspectionVersion, expectedPoVersion: order.version, reason: 'Mở lại',
 });
 assert.equal(reopenAfterReversal.status, 400, JSON.stringify(reopenAfterReversal.body));
 const corrected = { ...payload, expectedPoVersion: order.version };
 assert.match((await api('POST', path + '/corrections', { ...corrected, evidenceIds: [key()] })).body.message, /Bằng chứng không thuộc chứng từ/);
 const result = await api('POST', path + '/corrections', corrected);
 assert.equal(result.status, 200, JSON.stringify(result.body));
 assert.equal(result.body.data.workflowStatus, 'DRAFT');
 const replacement = '/goods-inspections/' + encodeURIComponent(result.body.data.id);
 assert.match((await api('GET', replacement + '/correction-preflight')).body.data.reason, /Chỉ thay kết quả đã xác nhận/);
 const replaced = (await api('GET', path + '/correction-preflight')).body.data;
 assert.deepEqual(replaced.blockers.map(row => [row.documentId, row.action]), [[result.body.data.id, 'USE_REPLACEMENT']]);
 const old = (await api('GET', path)).body.data;
 assert.deepEqual(old.replacedBy, { _id: result.body.data.id, documentNo: result.body.data.id, workflowStatus: 'DRAFT' });
 assert.equal(old.capabilities.correct, false);
 assert.equal(old.capabilities.reopen, false);
 assert.equal((await api('GET', replacement)).body.data.replacedBy, null);
});

// QĐ-08 (02/12/2026): a confirmed inspection whose receipts are still drafts is reopened, not corrected.
const pick = (object, ...keys) => Object.fromEntries(keys.map(name => [name, object?.[name]]));
const reopenBody = async (inspectionId, fields = {}) => {
 const inspection = await m.GoodsInspection.findById(inspectionId);
 const arrival = await m.GoodsArrival.findById(inspection.header.arrivalId);
 const order = await m.PurchaseOrder.findById(arrival.header.purchaseOrderId);
 return { ...input(), expectedVersion: inspection.version, expectedPoVersion: order.version, reason: 'Đếm sai, kiểm lại', ...fields };
};

run('reopening a confirmed inspection cancels its draft receipts and the next confirmation issues new ones', async t => {
 const api = await receivingApi(t);
 const { receipt, custodyId } = await draftPurchaseReceipt('SEALED', { quantities: ['1'], custodyQty: '1' });
 const inspection = await m.GoodsInspection.findById(receipt.items[0].inspectionId);
 const path = '/goods-inspections/' + encodeURIComponent(inspection._id);
 assert.deepEqual(pick((await api('GET', path)).body.data.capabilities, 'correct', 'reopen'), { correct: false, reopen: true });
 assert.equal((await api('POST', path + '/reopen', await reopenBody(inspection._id), accountant)).status, 403);
 assert.equal((await api('POST', path + '/reopen', await reopenBody(inspection._id, { reason: '   ' }))).status, 400);

 const body = await reopenBody(inspection._id);
 const reopened = await api('POST', path + '/reopen', body);
 assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
 assert.equal(reopened.body.data.workflowStatus, 'DRAFT');
 assert.equal((await api('POST', path + '/reopen', body)).body.data.replayed, true);
 assert.equal((await api('POST', path + '/reopen', await reopenBody(inspection._id))).status, 400);

 const draft = await m.GoodsInspection.findById(inspection._id);
 assert.equal(draft.documentNo, inspection.documentNo);
 assert.equal(draft.workflowStatus, 'DRAFT');
 assert.equal(draft.header.confirmedBy, undefined);
 assert.equal(draft.header.confirmedAt, undefined);
 const arrival = await m.GoodsArrival.findById(draft.header.arrivalId);
 assert.equal(arrival.workflowStatus, 'DRAFT');
 assert.equal(arrival.header.recordedAt, undefined);
 for (const document of [await m.PurchaseReceipt.findById(receipt._id), await m.CustodyReceipt.findById(custodyId)]) {
  assert.equal(document.workflowStatus, 'CANCELLED');
  assert.equal(String(document.cancelledBy), String(worker._id));
  assert.ok(document.cancelledAt);
  assert.equal(document.cancelReason, body.reason);
 }
 assert.equal(await m.StockTransaction.countDocuments({ sourceId: { $in: [receipt._id, custodyId] } }), 0);
 const detail = (await api('GET', path)).body.data;
 assert.equal(detail.capabilities.edit, true);
 assert.equal(detail.capabilities.reopen, false);

 const order = await m.PurchaseOrder.findById(receipt.header.purchaseOrderId);
 const destinations = draft.items.filter(row => row.details.ownershipDecision === 'ACCEPT')
  .map(row => ({ inspectionItemId: String(row._id), locationId: String(receivingLocation._id) }));
 const confirmed = await receiving.confirmInspection(worker, inspection._id, {
  ...input(), expectedVersion: draft.version, expectedPoVersion: order.version, destinations,
 });
 const refOf = type => confirmed.resultRefs.find(ref => ref.documentType === type)?.documentId;
 assert.ok(refOf('goods_receipts'));
 assert.notEqual(String(refOf('goods_receipts')), String(receipt._id));
 assert.notEqual(String(refOf('custody_receipts')), String(custodyId));
 assert.equal((await m.GoodsInspection.findById(inspection._id)).workflowStatus, 'CONFIRMED');
});

run('reopening is refused while a receipt is posted and correction is refused while receipts are only cancelled drafts', async t => {
 const api = await receivingApi(t);
 const first = await draftPurchaseReceipt('SEALED');
 await purchaseReceipt.postReceipt(worker, first.receipt._id, first.post);
 const postedPath = '/goods-inspections/' + encodeURIComponent(first.receipt.items[0].inspectionId);
 const refused = await api('POST', postedPath + '/reopen', await reopenBody(first.receipt.items[0].inspectionId));
 assert.equal(refused.status, 400, JSON.stringify(refused.body));
 assert.match(refused.body.message, /đảo phiếu/);
 assert.ok(JSON.stringify(refused.body).includes(first.receipt.documentNo));
 assert.equal((await m.GoodsInspection.findById(first.receipt.items[0].inspectionId)).workflowStatus, 'CONFIRMED');

 // A posted custody receipt (CRCV) also blocks reopening until it is reversed.
 const heldPosted = await postedReceipt('SEALED', true);
 const heldInspectionId = heldPosted.items[0].sources[0].documentId;
 const heldInspPath = '/goods-inspections/' + encodeURIComponent(heldInspectionId);
 assert.deepEqual(pick((await api('GET', heldInspPath)).body.data.capabilities, 'correct', 'reopen'), { correct: false, reopen: false });
 const refusedCustody = await api('POST', heldInspPath + '/reopen', await reopenBody(heldInspectionId));
 assert.equal(refusedCustody.status, 400, JSON.stringify(refusedCustody.body));
 assert.match(refusedCustody.body.message, /đảo phiếu/);
 assert.ok(JSON.stringify(refusedCustody.body).includes(heldPosted.documentNo));

 // A receipt cancelled as a draft never touched stock, so the inspection must be reopened instead of corrected.
 const second = await draftPurchaseReceipt('SEALED');
 await cancelDraft(worker, second.receipt._id, 'GR_PURCHASE', { ...second.post, reason: 'Recount' });
 const inspectionId = second.receipt.items[0].inspectionId;
 const path = '/goods-inspections/' + encodeURIComponent(inspectionId);
 const preflight = (await api('GET', path + '/correction-preflight')).body.data;
 assert.equal(preflight.eligible, false);
 assert.match(preflight.reason, /Mở lại phiếu kiểm/);
 assert.deepEqual(pick((await api('GET', path)).body.data.capabilities, 'correct', 'reopen'), { correct: false, reopen: true });
 const current = await m.GoodsInspection.findById(inspectionId);
 const order = await m.PurchaseOrder.findById(second.receipt.header.purchaseOrderId);
 await assert.rejects(correction.replaceInspection(worker, inspectionId, {
  ...input(), expectedVersion: current.version, expectedPoVersion: order.version, arrivedAt: new Date().toISOString(),
  reason: 'Recount', lines: [{
   poLineId: String(second.receipt.items[0].purchaseOrderItemId), lotId: String(batch._id), enteredQty: '2',
   enteredUnit: 'BOX', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'SEALED',
  }],
 }), /Mở lại phiếu kiểm/);
 const reopened = await api('POST', path + '/reopen', await reopenBody(inspectionId));
 assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
});

run('an inspection that only rejected goods can be reopened but not corrected, and reopening needs a live PO', async t => {
 const api = await receivingApi(t);
 const requestInput={creationKey:key(),action:'SUBMIT',warehouseId:String(warehouse._id),neededOn:fixtureDay,triggerReason:'Reject only',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'8',reasonNote:'Test'}]};
 await acknowledgeIndependentNeed(requestInput);
 const created=await rr.createReplenishment(worker,requestInput);let request=await m.ReplenishmentRequest.findById(created.id);
 await rr.reviewReplenishment(owner,created.id,{...input(),expectedVersion:request.version,decision:'APPROVE',reason:'Test',lines:request.items.map(i=>({lineId:String(i._id),approvedQtyBase:'8'}))});request=await m.ReplenishmentRequest.findById(created.id);
 const order=await po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier._id),expectedOn:fixtureDay,currency:'VND',lines:[{rrLineId:String(request.items[0]._id),approvalId:String(request.header.latestDecisionId),uomCode:'PIECE',enteredQty:'8',priceUnit:'PIECE',unitPurchasePrice:'1'}]});
 await po.confirmPurchaseOrder(accountant,order.id,{...input(),expectedVersion:1});
 let orderDoc=await m.PurchaseOrder.findById(order.id);
 const checked=await receiving.createInspection(worker,order.id,{creationKey:key(),expectedPoVersion:orderDoc.version,arrivedAt:new Date().toISOString(),lines:[{
  poLineId:String(orderDoc.items[0]._id),lotId:String(batch._id),enteredUnit:'PIECE',enteredQty:'4',qualityCode:'GOOD',ownershipDecision:'REJECT',packagingCondition:'OPENED',
 }]});
 const inspected=await m.GoodsInspection.findById(checked.id);
 const confirmed=await receiving.confirmInspection(worker,checked.id,{...input(),expectedVersion:inspected.version,expectedPoVersion:orderDoc.version,destinations:[]});
 assert.equal(confirmed.resultRefs.some(ref=>['goods_receipts','custody_receipts'].includes(ref.documentType)),false);
 const path='/goods-inspections/'+encodeURIComponent(checked.id);
 assert.deepEqual(pick((await api('GET', path)).body.data.capabilities, 'correct', 'reopen'), { correct: false, reopen: true });

 // The PO must still be receiving: a cancelled or closed PO cannot take the inspection back.
 const body = await reopenBody(checked.id);
 orderDoc = await m.PurchaseOrder.findById(order.id);
 await m.PurchaseOrder.updateOne({ _id: orderDoc._id }, { workflowStatus: 'CLOSED' });
 assert.equal((await api('POST', path + '/reopen', body)).status, 400);
 await m.PurchaseOrder.updateOne({ _id: orderDoc._id }, { workflowStatus: orderDoc.workflowStatus });
 const stale = await api('POST', path + '/reopen', { ...body, operationKey: key(), expectedVersion: body.expectedVersion - 1 });
 assert.equal(stale.status, 409, JSON.stringify(stale.body));
 const stalePo = await api('POST', path + '/reopen', { ...body, operationKey: key(), expectedPoVersion: body.expectedPoVersion - 1 });
 assert.equal(stalePo.status, 409, JSON.stringify(stalePo.body));
 const reopened = await api('POST', path + '/reopen', { ...body, operationKey: key() });
 assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
 assert.equal((await m.GoodsInspection.findById(checked.id)).workflowStatus, 'DRAFT');
});

run('HTTP return-to-draft needs PO update permission, a reason and the current version', async t => {
 const api = await receivingApi(t);
 const requestInput={creationKey:key(),action:'SUBMIT',warehouseId:String(warehouse._id),neededOn:fixtureDay,triggerReason:'Return to draft',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'8',reasonNote:'Test'}]};
 await acknowledgeIndependentNeed(requestInput);
 const created=await rr.createReplenishment(worker,requestInput);let request=await m.ReplenishmentRequest.findById(created.id);
 await rr.reviewReplenishment(owner,created.id,{...input(),expectedVersion:request.version,decision:'APPROVE',reason:'Test',lines:request.items.map(i=>({lineId:String(i._id),approvedQtyBase:'8'}))});request=await m.ReplenishmentRequest.findById(created.id);
 const order=await po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier._id),expectedOn:fixtureDay,currency:'VND',lines:[{rrLineId:String(request.items[0]._id),approvalId:String(request.header.latestDecisionId),uomCode:'PIECE',enteredQty:'8',priceUnit:'PIECE',unitPurchasePrice:'1'}]});
 await po.confirmPurchaseOrder(accountant,order.id,{...input(),expectedVersion:1});
 const path='/purchase-orders/'+encodeURIComponent(order.id);
 assert.equal((await api('GET', path, undefined, accountant)).body.data.returnableToDraft, true);
 const body={...input(),expectedVersion:2,reason:'Supplier changed the price'};
 assert.equal((await api('POST', path+'/return-to-draft', body, worker)).status, 403);
 assert.equal((await api('POST', path+'/return-to-draft', { ...body, reason: '' }, accountant)).status, 400);
 const returned=await api('POST', path+'/return-to-draft', body, accountant);
 assert.equal(returned.status, 200, JSON.stringify(returned.body));
 assert.equal(returned.body.data.workflowStatus, 'DRAFT');
 assert.equal((await api('POST', path+'/return-to-draft', { ...body, operationKey: key() }, accountant)).status, 409);
});

run('damaged purchase intake starts supplier return from posted custody without a defect report',async()=>{
 const service = await import('../src/modules/return-workflows/native.service.js');
 const held = await postedReceipt('SEALED', true, 'DAMAGED');
 const context = await getDocument(worker, held._id, 'CUSTODY_RECEIPT');
 const line = context.items[0], quantity = String(line.qtyBase);
 assert.equal(context.header.supplierId, String(supplier._id));
 assert.equal(context.capabilities.createSupplierReturn, true);
 assert.equal((await getDocument(accountant, held._id, 'CUSTODY_RECEIPT')).capabilities.createSupplierReturn, false);
 assert.equal(line.returnAvailableQty, quantity);
 const defectCount = await m.DefectReport.countDocuments();
 const operation = () => ({ idempotencyKey: key() });
 const created = await service.createSupplierReturn(worker, { ...operation(), warehouseId: String(warehouse._id), supplierId: String(supplier._id), note: 'Damaged on arrival', lines: [{ originLineId: String(line._id), balanceId: line.custodyBalanceId, qtyBase: quantity }] });
 let request = await m.SupplierReturn.findById(created.id);
 const blocked = await reversals.reversalPreflight(worker, held._id, 'CUSTODY_RECEIPT');
 assert.equal(blocked.eligible, false);
 assert.equal(blocked.reason, `Có chứng từ phụ thuộc trong supplier_returns: ${request.documentNo} (${request.workflowStatus})`);
 assert.equal(request.items[0].details.ownerType, 'SUPPLIER');
 assert.equal((await getDocument(worker, held._id, 'CUSTODY_RECEIPT')).items[0].returnAvailableQty, '0');
 const ev = await m.Attachment.create({ ownerDocumentType: 'supplier_returns', ownerDocumentId: request._id, purpose: 'TEST', originalName: 'test.png', mediaType: 'image/png', sizeBytes: 10, storageKey: 'local-test', checksum: 'a'.repeat(64), uploadedBy: accountant._id, uploadedAt: new Date(), accessCategory: 'BUSINESS', status: 'ATTACHED' });
 await service.supplierAgreement(accountant, request.id, { ...operation(), expectedVersion: request.version, evidenceIds: [String(ev._id)], reference: 'Supplier agrees to receive damaged intake', lines: [{ lineId: String(request.items[0]._id), qtyBase: quantity }] });
 request = await m.SupplierReturn.findById(request.id);
 await service.dispatchSupplierReturn(worker, request.id, { ...operation(), expectedVersion: request.version, evidenceIds: [String(ev._id)], recipientName: 'Supplier representative', lines: [{ lineId: String(request.items[0]._id), qtyBase: quantity }] });
 const release = await m.CustodyRelease.findOne({ 'sources.documentId': request._id });
 assert.ok(release);
 assert.equal(await m.SupplierReturnIssue.countDocuments({ 'header.supplierReturnId': request._id }), 0);
 assert.equal(String((await m.InventoryBalance.findById(line.custodyBalanceId)).quantityBase), '0');
 assert.equal(await m.DefectReport.countDocuments(), defectCount);
 request = await m.SupplierReturn.findById(request.id);
 await service.acknowledgeSupplierReturn(accountant, request.id, { ...operation(), expectedVersion: request.version, evidenceIds: [String(ev._id)], lines: [{ lineId: String(release.items[0]._id), qtyBase: quantity, outcome: 'ACCEPTED' }] });
 request = await m.SupplierReturn.findById(request.id);
 await service.closeSupplierReturn(accountant, request.id, { ...operation(), expectedVersion: request.version, note: 'Supplier accepted all held intake goods' });
 assert.equal((await m.SupplierReturn.findById(request.id)).workflowStatus, 'COMPLETED');
});

run('custody acceptance, ownership reversal and return preserve physical stock and sources',async()=>{
 let held=await postedReceipt('SEALED',true);const item=held.items[0];
 const heldInspection = await m.GoodsInspection.findById(held.sources[0].documentId);
 const heldArrival = await m.GoodsArrival.findById(heldInspection.header.arrivalId);
 const custodyList = await listDocuments(worker, 'CUSTODY_RECEIPT', { page: 1, limit: 10, status: 'POSTED',
   purchaseOrderId: String(heldArrival.header.purchaseOrderId) });
 assert.equal(custodyList.total, 1);
 assert.equal(custodyList.items[0].sourceInspection.id, String(heldInspection._id));
 assert.equal(custodyList.items[0].header.warehouseName, warehouse.name);
 assert.ok(custodyList.items[0].items[0].holdingLocationId);
 assert.ok((await receivingSummary(worker, String(heldArrival.header.purchaseOrderId))).documents.some(row =>
   row.kind === 'CUSTODY_RECEIPT' && row.id === String(held._id)));
 const evidence=await m.Attachment.create({ownerDocumentType:'custody_receipts',ownerDocumentId:held._id,purpose:'TEST',originalName:'test.png',mediaType:'image/png',sizeBytes:10,storageKey:'local-test',checksum:'a'.repeat(64),uploadedBy:worker._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});
 const decision=await custody.decideCustody(accountant,held._id,{...input(),expectedVersion:held.version,decision:'ACCEPT',reason:'Agreed',evidenceIds:[String(evidence._id)],lines:[{custodyItemId:String(item._id),qtyBase:'4'}]});held=await m.CustodyReceipt.findById(held._id);
 const inspection=await m.GoodsInspection.findById(held.items[0].sources[0].documentId);const arrival=await m.GoodsArrival.findById(inspection.header.arrivalId);let order=await m.PurchaseOrder.findById(arrival.header.purchaseOrderId);
 const created=await custody.createCustodyResolution(worker,held._id,{...input(),expectedVersion:held.version,expectedPoVersion:order.version,decisionId:decision.decisionId,lines:[{custodyItemId:String(item._id),qtyBase:'4',destinationLocationId:String(receivingLocation._id)}]},'ACCEPT');
 order=await m.PurchaseOrder.findById(order._id);const gr=await m.PurchaseReceipt.findById(created.id);const post={...input(),expectedVersion:gr.version,expectedPoVersion:order.version};await purchaseReceipt.postReceipt(worker,gr._id,post);await purchaseReceipt.postReceipt(worker,gr._id,post);
 const txn=await m.StockTransaction.findOne({sourceId:gr._id});assert.ok(txn.movements[0].fromBalanceId);const balance=await m.InventoryBalance.findById(txn.movements[0].fromBalanceId);assert.equal(String(balance.quantityBase),'4');
 const ev=await m.Attachment.create({ownerDocumentType:'goods_receipts',ownerDocumentId:gr._id,purpose:'TEST',originalName:'test.png',mediaType:'image/png',sizeBytes:10,storageKey:'local-test',checksum:'a'.repeat(64),uploadedBy:worker._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});order=await m.PurchaseOrder.findById(order._id);
 await reversals.reverseReceipt(worker,gr._id,{...input(),expectedVersion:2,expectedPoVersion:order.version,reason:'Correction',evidenceIds:[String(ev._id)]});assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase),'8');
 held=await m.CustodyReceipt.findById(held._id);const ret=await custody.decideCustody(accountant,held._id,{...input(),expectedVersion:held.version,decision:'RETURN',reason:'Return agreed',evidenceIds:[String(evidence._id)],lines:[{custodyItemId:String(item._id),qtyBase:'8'}]});held=await m.CustodyReceipt.findById(held._id);
 const release=await custody.createCustodyResolution(worker,held._id,{...input(),expectedVersion:held.version,decisionId:ret.decisionId,lines:[{custodyItemId:String(item._id),qtyBase:'8'}]},'RETURN');await custody.postCustodyRelease(worker,release.id,{...input(),expectedVersion:1,recipientName:'Supplier'});assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase),'0');
});

run('custody reversal follows reinspection and partial ownership reversal without changing the PO', async t => {
 const api = await receivingApi(t);
 const custodyLocation = await m.WarehouseLocation.create({
  warehouseId: warehouse._id, code: 'CUSTODY-REVERSE', locationType: 'CUSTODY', usableLengthMm: '5000', usableWidthMm: '5000',
 });
 const unrelated = await postedReceipt('SEALED', true, 'GOOD', { custodyLocation });
 const unrelatedPosting = await m.StockTransaction.findById(unrelated.stockTransactionId);
 let held = await postedReceipt('SEALED', true, 'GOOD', { custodyLocation });
 const custodyItemId = String(held.items[0]._id);
 const originalInspectionId = held.items[0].sources[0].documentId;
 const inspectionPath = '/goods-inspections/' + encodeURIComponent(originalInspectionId);
 const heldPath = '/custody-receipts/' + encodeURIComponent(held._id);
 const reversePath = heldPath + '/reverse';
 const preflightPath = heldPath + '/reversal-preflight';
 const original = await m.StockTransaction.findById(held.stockTransactionId);
 const balanceId = original.movements[0].toBalanceId;
 assert.equal(String(balanceId), String(unrelatedPosting.movements[0].toBalanceId));
 const evidence = await m.Attachment.create({
  ownerDocumentType: 'custody_receipts', ownerDocumentId: held._id, purpose: 'TEST', originalName: 'test.png',
  mediaType: 'image/png', sizeBytes: 10, storageKey: key(), checksum: 'a'.repeat(64),
  uploadedBy: worker._id, uploadedAt: new Date(), accessCategory: 'BUSINESS', status: 'ATTACHED',
 });
 assert.equal((await api('GET', heldPath)).body.data.capabilities.reversePreflight, true);
 assert.equal((await api('GET', preflightPath, undefined, accountant)).status, 403);
 const review = { ...input(), expectedVersion: held.version, reason: 'Kiểm lại',
  lines: [{ custodyItemId, qtyBase: '4', qualityCode: 'GOOD' }] };
 assert.equal((await api('POST', heldPath + '/reinspections', review)).status, 400);
 const reinspection = await api('POST', heldPath + '/reinspections', { ...review, evidenceIds: [String(evidence._id)] });
 assert.equal(reinspection.status, 200, JSON.stringify(reinspection.body));
 held = await m.CustodyReceipt.findById(held._id);
 assert.equal((await api('GET', preflightPath)).body.data.eligible, true);
 const decisionBody = { ...input(), expectedVersion: held.version, decision: 'ACCEPT', reason: 'Nhận một phần',
  lines: [{ custodyItemId, qtyBase: '4', reinspectionId: reinspection.body.data.id }] };
 assert.equal((await api('POST', heldPath + '/resolution-decisions', decisionBody, accountant)).status, 400);
 const decision = await custody.decideCustody(accountant, held._id, { ...decisionBody, evidenceIds: [String(evidence._id)] });
 held = await m.CustodyReceipt.findById(held._id);
 const inspection = await m.GoodsInspection.findById(originalInspectionId);
 const arrival = await m.GoodsArrival.findById(inspection.header.arrivalId);
 let order = await m.PurchaseOrder.findById(arrival.header.purchaseOrderId);
 const lines = [{ custodyItemId, qtyBase: '4', destinationLocationId: String(receivingLocation._id) }];
 const child = await custody.createCustodyResolution(worker, held._id, {
  ...input(), expectedVersion: held.version, expectedPoVersion: order.version, decisionId: decision.decisionId, lines,
 }, 'ACCEPT');
 const receipt = await m.PurchaseReceipt.findById(child.id);
 assert.equal(receipt.items[0].inspectionId, reinspection.body.data.id);
 assert.notEqual(receipt.items[0].inspectionId, originalInspectionId);
 assert.match((await api('GET', preflightPath)).body.data.reason, /Hủy phiếu nhập/);
 order = await m.PurchaseOrder.findById(order._id);
 const posted = await purchaseReceipt.postReceipt(worker, receipt._id, { ...input(), expectedVersion: receipt.version, expectedPoVersion: order.version });
 const unrelatedPortion = unrelatedPosting.movements[0].packagingPortionIds[0];
 assert.equal(String((await m.InventoryBalance.findById(balanceId)).packagingPortions.id(unrelatedPortion).quantityBase), '8');
 held = await m.CustodyReceipt.findById(held._id);
 assert.match((await api('GET', preflightPath)).body.data.reason, new RegExp(`Đảo phiếu nhập ${receipt.documentNo} trước`));
 const premature = await api('POST', reversePath, { ...input(), expectedVersion: held.version, reason: 'Đảo giữ hộ' });
 assert.equal(premature.status, 400);
 assert.match(premature.body.message, /Đảo phiếu nhập/);
 const blockers = (await api('GET', inspectionPath + '/correction-preflight')).body.data.blockers;
 assert.deepEqual(blockers.map(row => [row.documentId, row.action]), [
  [receipt._id, 'REVERSE_RECEIPT'], [held._id, 'REVERSE_CUSTODY'],
 ]);
 order = await m.PurchaseOrder.findById(order._id);
 await reversals.reverseReceipt(worker, receipt._id, { ...input(), expectedVersion: posted.version, expectedPoVersion: order.version, reason: 'Trả về giữ hộ' });
 const restored = await m.InventoryBalance.findById(balanceId);
 assert.equal(String(restored.quantityBase), '16');
 assert.equal(restored.packagingPortions.length, 3);
 assert.equal((await api('GET', preflightPath)).body.data.eligible, true);
 const oldDecision = await custody.decideCustody(accountant, held._id, {
  ...decisionBody, ...input(), expectedVersion: held.version, evidenceIds: [String(evidence._id)],
 });
 held = await m.CustodyReceipt.findById(held._id);
 order = await m.PurchaseOrder.findById(order._id);
 const reverse = { ...input(), expectedVersion: held.version, reason: 'Đảo giữ hộ' };
 assert.equal((await api('POST', reversePath, { ...reverse, expectedPoVersion: order.version })).status, 400);
 assert.match((await api('POST', reversePath, { ...reverse, evidenceIds: [key()] })).body.message, /Bằng chứng không thuộc chứng từ/);
 const result = await api('POST', reversePath, reverse);
 assert.equal(result.status, 200, JSON.stringify(result.body));
 const replay = await api('POST', reversePath, reverse);
 assert.equal(replay.body.data.replayed, true);
 assert.equal(replay.body.data.id, result.body.data.id);
 const reversal = await m.StockReversal.findById(result.body.data.id);
 assert.equal(reversal.workflowStatus, 'POSTED');
 assert.equal(reversal.header.sourceDocument.documentType, 'custody_receipts');
 assert.equal(reversal.header.sourceDocument.documentId, held._id);
 assert.equal(await m.StockTransaction.countDocuments({ reversedTransactionId: original._id }), 1);
 const remaining = await m.InventoryBalance.findById(balanceId);
 assert.equal(String(remaining.quantityBase), '8');
 assert.deepEqual(remaining.packagingPortions.map(row => String(row._id)), [String(unrelatedPortion)]);
 assert.equal((await m.PurchaseOrder.findById(order._id)).version, order.version);
 const finalHeld = await m.CustodyReceipt.findById(held._id);
 assert.equal(finalHeld.workflowStatus, 'REVERSED');
 const detail = (await api('GET', heldPath)).body.data;
 assert.equal(detail.capabilities.reversePreflight, false);
 assert.equal(detail.items[0].returnAvailableQty, '0');
 assert.equal((await api('GET', '/custody-receipts?status=REVERSED')).body.data.items.some(row => row.id === held._id), true);
 const postReversalPreflight = (await api('GET', inspectionPath + '/correction-preflight')).body.data;
 assert.equal(postReversalPreflight.eligible, true);
 assert.deepEqual(postReversalPreflight.blockers, []);
 assert.deepEqual(pick((await api('GET', inspectionPath)).body.data.capabilities, 'correct', 'reopen'), { correct: true, reopen: false });
 await assert.rejects(custody.createCustodyResolution(worker, held._id, {
  ...input(), expectedVersion: finalHeld.version, expectedPoVersion: order.version, decisionId: oldDecision.decisionId, lines,
 }, 'ACCEPT'), /Cần phiếu giữ hộ NCC đã post/);
});

run('custody reversal blocks when a relocation used its original portions', async () => {
 const held = await postedReceipt('SEALED', true);
 const posting = await m.StockTransaction.findById(held.stockTransactionId);
 const source = await m.InventoryBalance.findById(posting.movements[0].toBalanceId);
 const task = await createLocationMovement(worker, {
  idempotencyKey: key(), warehouseId: String(warehouse._id), reason: 'Move held cartons',
  lines: [{ sourceBalanceId: String(source._id), sourceBalanceVersion: source.version,
   enteredUnit: 'PIECE', enteredQty: '4', toLocationId: String(storageLocation._id) }],
 });
 const doc = await m.TransferOrder.findById(task.id);
 await confirmLocationMovement(worker, doc._id, { idempotencyKey: key(), expectedVersion: doc.version,
  lines: [{ lineId: String(doc.items[0]._id), actualQtyBase: '4' }] });
 const preflight = await reversals.reversalPreflight(worker, held._id, 'CUSTODY_RECEIPT');
 assert.equal(preflight.eligible, false);
 assert.match(preflight.reason, /đã bị chuyển, xuất hoặc mở thùng/);
});

run('RR replay enforces current warehouse scope and payload hash',async()=>{
 const body={creationKey:key(),action:'SAVE_DRAFT',warehouseId:String(warehouse._id),neededOn:fixtureDay,triggerReason:'Scope',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'2',reasonNote:'scope'}]};await acknowledgeIndependentNeed(body);const created=await rr.createReplenishment(worker,body);
 await m.User.updateOne({_id:worker._id},{$set:{warehouseIds:[]}});try{await assert.rejects(rr.createReplenishment(worker,body));}finally{await m.User.updateOne({_id:worker._id},{$set:{warehouseIds:worker.warehouseIds}});}assert.equal((await rr.createReplenishment(worker,body)).id,created.id);await assert.rejects(rr.createReplenishment(worker,{...body,triggerReason:'changed'}));
});

import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { getPurchaseOrder, listPurchaseOrders } from '../src/modules/purchase-orders/purchase-order.service.js';

async function receivingApi(t) {
 const server = app.listen(0, '127.0.0.1');
 await new Promise(resolve => server.once('listening', resolve));
 t.after(() => new Promise(resolve => server.close(resolve)));
 const base = `http://127.0.0.1:${server.address().port}/api`;
 return async (method, path, body, user = worker) => {
  const token = jwt.sign({ userId: String(user._id) }, process.env.JWT_SECRET || 'wmsd_default_super_secret_jwt_key_2026');
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
   ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
 };
}

run('PO keeps one line per RR line; area-unit lines round up to whole pieces', async () => {
 const requestBody = {
   creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: fixtureDay,
   triggerReason: 'Area purchase order',
   lines: [{ productId: String(product._id), enteredUnit: 'M2', enteredQty: '100', reasonNote: 'Fixture' }],
 };
 await acknowledgeIndependentNeed(requestBody);
 const createdRequest = await rr.createReplenishment(worker, requestBody);
 const request = await m.ReplenishmentRequest.findById(createdRequest.id);
 assert.equal(request.items[0].qtyBase.toString(), '278');
 assert.equal(request.items[0].enteredQty.toString(), '100.08');
 const rrLineId = String(request.items[0]._id);
 const approval = await rr.reviewReplenishment(owner, createdRequest.id, {
   ...input(), expectedVersion: request.version, decision: 'APPROVE', reason: 'Approved',
   lines: [{ lineId: rrLineId, approvedQtyBase: '278' }],
 });
 const form = { warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND' };
 const source = { rrLineId, approvalId: approval.decisionId, priceUnit: 'M2', unitPurchasePrice: '1000' };
 // Lots are split at inspection and receipt, not on the PO.
 await assert.rejects(po.createPurchaseOrder(accountant, { ...form, creationKey: key(),
   lines: [{ ...source, enteredQty: '50' }, { ...source, enteredQty: '50' }] }), /Gộp lượng của cùng dòng RR/);
 // 100.09 m2 rounds up to 279 pieces > 278 approved.
 await assert.rejects(po.createPurchaseOrder(accountant, { ...form, creationKey: key(),
   lines: [{ ...source, enteredQty: '100.09' }] }), /vượt nguồn được duyệt/);
 await assert.rejects(po.createPurchaseOrder(accountant, { ...form, creationKey: key(),
   lines: [{ ...source, enteredQty: '101' }] }), /vượt nguồn được duyệt/);
 const created = await po.createPurchaseOrder(accountant, { ...form, creationKey: key(),
   lines: [{ ...source, enteredQty: '100', note: 'Lô NCC báo giao' }] });
 const detail = await getPurchaseOrder(accountant, created.id);
 assert.deepEqual(detail.items.map(item => [item.enteredQty, item.qtyBase, item.lineAmount, item.note]),
   [['100.08', '278', '100080', 'Lô NCC báo giao']]);
 assert.equal(detail.totalAmount, '100080');
 const confirmed = await po.confirmPurchaseOrder(accountant, created.id, { ...input(), expectedVersion: created.version });
 assert.equal(confirmed.workflowStatus, 'OPEN');
});


run('PO rounds up in the chosen unit and preserves it through edit, confirmation and reconciliation', async () => {
 const box = await m.Uom.create({ code: 'PO_BOX', name: 'Hộp', isCarton: true });
 const pack = await m.Uom.create({ code: 'PO_PACK', name: 'Gói', isCarton: false });
 await productService.createConversion(owner, String(product._id), {
   uomId: String(box._id), basePerUnit: '3', verificationReference: 'Supplier box fixture',
 });
 await productService.createConversion(owner, String(product._id), {
   uomId: String(pack._id), basePerUnit: '3', verificationReference: 'Supplier pack fixture',
 });
 const requestBody = {
   creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: fixtureDay,
   triggerReason: 'Supplier box ordering',
   lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '10', reasonNote: 'Fixture' }],
 };
 await acknowledgeIndependentNeed(requestBody);
 const createdRequest = await rr.createReplenishment(worker, requestBody);
 const request = await m.ReplenishmentRequest.findById(createdRequest.id);
 const rrLineId = String(request.items[0]._id);
 const approval = await rr.reviewReplenishment(owner, createdRequest.id, {
   ...input(), expectedVersion: request.version, decision: 'APPROVE', reason: 'Approved',
   lines: [{ lineId: rrLineId, approvedQtyBase: '10' }],
 });
 const form = { warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND' };
 const line = { rrLineId, approvalId: approval.decisionId, uomCode: box.code, priceUnit: 'PIECE', unitPurchasePrice: '1000' };
 const create = (enteredQty, uomCode = box.code) => po.createPurchaseOrder(accountant, {
   ...form, creationKey: key(), lines: [{ ...line, enteredQty, uomCode }],
 });
 await assert.rejects(create('5'), /vượt nguồn được duyệt/);
 await assert.rejects(create('3.666667'), /Số thùng phải là số nguyên/);
 await assert.rejects(create('1.5', 'PIECE'), /Số lượng theo đơn vị gốc phải là số nguyên/);
 await assert.rejects(create('2.5'), /Số thùng phải là số nguyên/);
 await assert.rejects(create('4', pack.code), /vượt nguồn được duyệt/);
 await assert.rejects(create('4', 'UNAVAILABLE'), /không tồn tại/);
 await assert.rejects(create('4', 'ROLL'), /Thiếu quy đổi/);
 const created = await create('4');
 const draft = await getPurchaseOrder(accountant, created.id);
 assert.equal(draft.draftEdit.lines[0].enteredUomCode, box.code);
 assert.deepEqual(draft.items.map(item => [item.enteredQty, item.baseUnitsPerUnit, item.qtyBase, item.lineAmount]),
   [['4', '3', '12', '12000']]);
 await assert.rejects(po.updatePurchaseOrder(accountant, created.id, {
   ...form, ...input(), expectedVersion: created.version,
   lines: [{ ...line, id: draft.items[0]._id, enteredQty: '1.5' }],
 }), /Số thùng phải là số nguyên/);
 const updated = await po.updatePurchaseOrder(accountant, created.id, {
   ...form, ...input(), expectedVersion: created.version,
   // Omitting uomCode on edit must keep the saved box unit, not reread 4 as 4 pieces.
   lines: [{ ...line, uomCode: undefined, id: draft.items[0]._id, enteredQty: '4', unitPurchasePrice: '1200' }],
 });
 const saved = await getPurchaseOrder(accountant, created.id);
 assert.equal(saved.draftEdit.lines[0].enteredUomCode, box.code);
 assert.equal(saved.items[0].qtyBase, '12');
 assert.equal(saved.items[0].lineAmount, '14400');
 const opened = await po.confirmPurchaseOrder(accountant, created.id, { ...input(), expectedVersion: updated.version });
 assert.equal(opened.workflowStatus, 'OPEN');
 assert.equal((await reconcilePurchasing()).issues.some(issue => issue.poId === created.id), false);
});

run('HTTP PO lifecycle supports draft edits, expected-date changes, receiving history and closure', async () => {
 const requestBody = {
   creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: fixtureDay,
   triggerReason: 'PO draft lifecycle test',
   lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '8', reasonNote: 'Fixture' }],
 };
 await acknowledgeIndependentNeed(requestBody);
 const createdRequest = await rr.createReplenishment(worker, requestBody);
 const request = await m.ReplenishmentRequest.findById(createdRequest.id);
 const rrLineId = String(request.items[0]._id);
 const approval = await rr.reviewReplenishment(owner, createdRequest.id, {
   ...input(), expectedVersion: request.version, decision: 'APPROVE', reason: 'Approved',
   lines: [{ lineId: rrLineId, approvedQtyBase: '8' }],
 });
 const server = app.listen(0, '127.0.0.1');
 try {
   await new Promise(resolve => server.once('listening', resolve));
   const base = 'http://127.0.0.1:' + server.address().port + '/api/purchase-orders';
   const api = async (method, path = '', body, user = accountant) => {
     const token = jwt.sign({ userId: String(user._id) }, process.env.JWT_SECRET || 'wmsd_default_super_secret_jwt_key_2026');
     const response = await fetch(base + path, {
       method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
       body: JSON.stringify(body),
     });
     return { status: response.status, body: await response.json() };
   };
   const line = { rrLineId, approvalId: approval.decisionId, enteredQty: '8', priceUnit: 'PIECE', unitPurchasePrice: '1000', note: '  Lô NCC  ' };
   const expectedOn = fixtureDay + 'T00:00:00.000Z';
   const rescheduledDay = saigonDateOnly(new Date(Date.now() + 2 * 86_400_000));
   const partialDay = saigonDateOnly(new Date(Date.now() + 3 * 86_400_000));
   const form = { warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND', expectedOn };
   assert.equal((await api('POST', '', { ...form, creationKey: key(), lines: [{ ...line, note: '' }] })).status, 400);
   const created = await api('POST', '', { ...form, creationKey: key(), lines: [line] });
   assert.equal(created.status, 200, created.body.message);
   assert.equal(created.body.data.workflowStatus, 'DRAFT');
   const { id, version } = created.body.data;
   const path = '/' + id;
   const expectedOnPath = path + '/expected-on';
   const reschedule = expectedVersion => ({
     ...input(), expectedVersion, expectedOn: rescheduledDay + 'T09:00:00+07:00', reason: 'Supplier changed the delivery date',
   });
   assert.equal((await api('POST', expectedOnPath, reschedule(version))).status, 400);
   const detail = await api('GET', path);
   assert.equal(detail.body.data.items[0].note, 'Lô NCC');
   const poLineId = detail.body.data.items[0]._id;
   const edit = expectedVersion => ({
     ...form, ...input(), expectedVersion, lines: [{ ...line, id: poLineId, enteredQty: '4' }],
   });
   const updated = await api('PUT', path, edit(version));
   assert.equal(updated.status, 200, updated.body.message);
   assert.equal(updated.body.data.workflowStatus, 'DRAFT');
   const issued = await api('POST', path + '/confirm', { ...input(), expectedVersion: updated.body.data.version });
   assert.equal(issued.status, 200, issued.body.message);
   assert.equal(issued.body.data.workflowStatus, 'OPEN');
   const issuedVersion = issued.body.data.version;
   const rejected = await api('PUT', path, edit(issuedVersion));
   assert.equal(rejected.status, 400);
   assert.equal(rejected.body.message, 'Chỉ sửa trực tiếp PO nháp');
   for (const route of ['/supplier-confirmations', '/amendments']) {
     assert.equal((await api('POST', path + route, { ...input(), expectedVersion: issuedVersion })).status, 404);
   }

   // Simulate an older stored PO without backfilling or rewriting MongoDB records.
   const expectedAt = new Date(expectedOn);
   const quantityBase = mongoose.Types.Decimal128.fromString('4');
   await m.PurchaseOrder.collection.updateOne({ _id: id }, { $set: {
     'header.supplierConfirmation': 'Legacy confirmation',
     'items.0.supplierConfirmedQtyBase': quantityBase,
     'items.0.supplierConfirmedBy': accountant._id,
     'items.0.supplierConfirmedAt': expectedAt,
     'items.0.deliverySchedule': [{ quantityBase, expectedAt, supplierReference: 'LEGACY-SCHEDULE' }],
   } });
   const summary = await api('GET', path + '/receiving-summary');
   assert.equal(summary.status, 200);
   assert.deepEqual(summary.body.data.documents, []);
   assert.ok(!Object.hasOwn(summary.body.data, 'schedules'));
   assert.equal(summary.body.data.quantities[0].orderedQtyBase, '4');
   assert.ok(!Object.hasOwn(summary.body.data.quantities[0].snapshot, 'deliverySchedule'));
   const legacyDetail = (await api('GET', path)).body.data;
   assert.ok(legacyDetail.header.issuedAt);
   assert.equal(legacyDetail.cancellable, true);
   assert.equal(legacyDetail.version, issuedVersion);
   assert.ok(!Object.hasOwn(legacyDetail.header, 'supplierConfirmation'));
   const retiredFields = ['supplierConfirmedQtyBase', 'supplierConfirmedBy', 'supplierConfirmedAt', 'deliverySchedule'];
   for (const field of retiredFields) {
     assert.ok(!Object.hasOwn(legacyDetail.items[0], field));
   }

   const change = reschedule(issuedVersion);
   assert.equal((await api('POST', expectedOnPath, change, worker)).status, 403);
   assert.equal((await api('POST', expectedOnPath, { ...change, expectedOn: rescheduledDay })).status, 400);
   const rescheduled = await api('POST', expectedOnPath, change);
   assert.equal(rescheduled.status, 200, rescheduled.body.message);
   assert.equal(rescheduled.body.data.workflowStatus, 'OPEN');
   assert.equal(rescheduled.body.data.version, issuedVersion + 1);
   const newExpectedOn = rescheduledDay + 'T02:00:00.000Z';
   assert.equal((await api('GET', path)).body.data.header.expectedOn, newExpectedOn);
   const replayed = await api('POST', expectedOnPath, change);
   assert.equal(replayed.body.data.replayed, true);
   assert.equal(replayed.body.data.version, rescheduled.body.data.version);
   assert.equal((await api('POST', expectedOnPath, reschedule(issuedVersion))).status, 409);
   const audits = await m.AuditLog.find({ subjectId: id, action: 'RESCHEDULE_PO_EXPECTED_ON' }).lean();
   assert.equal(audits.length, 1);
   assert.equal(audits[0].reason, change.reason);
   assert.equal(audits[0].versionBefore, issuedVersion);
   assert.equal(audits[0].versionAfter, issuedVersion + 1);
   assert.deepEqual(audits[0].changes.map(({ field, before, after }) => ({ field, before, after })), [
     { field: 'header.expectedOn', before: expectedOn, after: newExpectedOn },
   ]);

   const inspection = await receiving.createInspection(worker, id, {
     creationKey: key(), expectedPoVersion: rescheduled.body.data.version, arrivedAt: new Date().toISOString(),
     lines: [{ poLineId, lotId: String(batch._id), enteredQty: '2', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'OPENED' }],
   });
   const inspectionDoc = await m.GoodsInspection.findById(inspection.id);
   const confirmed = await receiving.confirmInspection(worker, inspection.id, {
     ...input(), expectedVersion: inspection.version, expectedPoVersion: rescheduled.body.data.version,
     destinations: [{ inspectionItemId: String(inspectionDoc.items[0]._id), locationId: String(receivingLocation._id) }],
   });
   const receiptId = confirmed.resultRefs.find(ref => ref.documentType === 'goods_receipts').documentId;
   // A PO with any receiving document can no longer be cancelled.
   const linkedPo = (await api('GET', path)).body.data;
   assert.equal(linkedPo.cancellable, false);
   const blocked = await api('POST', path + '/cancel', { ...input(), expectedVersion: linkedPo.version, reason: 'Too late' });
   assert.equal(blocked.status, 400);
   assert.equal(blocked.body.message, 'PO đã có chứng từ nhận hàng liên kết');
   const beforePosting = await m.PurchaseOrder.findById(id);
   const draftReceipt = await m.PurchaseReceipt.findById(receiptId);
   await purchaseReceipt.postReceipt(worker, receiptId, {
     ...input(), expectedVersion: draftReceipt.version, expectedPoVersion: beforePosting.version,
     packaging: [{ lineId: String(draftReceipt.items[0]._id), portions: [{ packagingState: 'OPEN', quantityBase: '2', measuredVolumeMm3: '7688000' }] }],
   });
   const partial = await m.PurchaseOrder.findById(id);
   const rescheduledPartial = await api('POST', expectedOnPath, {
     ...reschedule(partial.version), expectedOn: partialDay + 'T02:00:00.000Z',
   });
   assert.equal(rescheduledPartial.status, 200, rescheduledPartial.body.message);
   assert.equal(rescheduledPartial.body.data.workflowStatus, 'PARTIAL');

   const receivedSummary = await api('GET', path + '/receiving-summary', undefined, worker);
   assert.equal(receivedSummary.status, 200);
   const { documents, quantities } = receivedSummary.body.data;
   assert.equal(quantities[0].receivedQtyBase, '2');
   assert.equal(quantities[0].outstandingQtyBase, '2');
   assert.ok(!Object.hasOwn(quantities[0].snapshot, 'unitPurchasePrice'));
   assert.deepEqual(documents.map(({ kind, id, workflowStatus, lines }) => ({ kind, id, workflowStatus, lines })), [
     { kind: 'GR_PURCHASE', id: receiptId, workflowStatus: 'POSTED', lines: [{ poLineId, qtyBase: '2' }] },
     { kind: 'INSPECTION', id: inspection.id, workflowStatus: 'CONFIRMED', lines: [{ poLineId, qtyBase: '2' }] },
   ]);
   assert.ok(documents.every(row => row.documentNo && row.createdAt));

   const evidence = await m.Attachment.create({
     ownerDocumentType: 'purchase_orders', ownerDocumentId: id, purpose: 'TEST', originalName: 'test.png',
     mediaType: 'image/png', sizeBytes: 10, storageKey: 'local-test', checksum: 'a'.repeat(64),
     uploadedBy: accountant._id, uploadedAt: new Date(), accessCategory: 'BUSINESS', status: 'ATTACHED',
   });
   // One step by the Accountant; the retired request/approval/execution routes are gone.
   for (const route of ['/close-requests', '/close-approvals', '/close-executions'])
     assert.equal((await api('POST', path + route, { ...input(), expectedVersion: rescheduledPartial.body.data.version })).status, 404);
   const closeBody = { reason: 'Stop receiving remaining items', ...input(), expectedVersion: rescheduledPartial.body.data.version };
   assert.equal((await api('POST', path + '/close-remainder', { ...closeBody, lines: [{ poLineId, qtyBase: '3' }] })).status, 400);
   assert.equal((await api('POST', path + '/close-remainder', { ...closeBody, lines: [{ poLineId, qtyBase: '1' }] }, owner)).status, 403);
   // Evidence is optional: close one unit without it, the rest with it.
   const partlyClosed = await api('POST', path + '/close-remainder', { ...closeBody, lines: [{ poLineId, qtyBase: '1' }] });
   assert.equal(partlyClosed.status, 200, partlyClosed.body.message);
   assert.equal(partlyClosed.body.data.workflowStatus, 'PARTIAL');
   const closed = await api('POST', path + '/close-remainder', {
     reason: closeBody.reason, ...input(), expectedVersion: partlyClosed.body.data.version,
     evidenceIds: [String(evidence._id)], lines: [{ poLineId, qtyBase: '1' }],
   });
   assert.equal(closed.status, 200, closed.body.message);
   const closeAudit = await m.AuditLog.findOne({ subjectId: id, action: 'CLOSE_PO_REMAINDER', versionAfter: closed.body.data.version }).lean();
   assert.deepEqual(closeAudit.changes[0].after, { lines: [{ poLineId, qtyBase: '1' }], evidenceIds: [String(evidence._id)] });
   assert.equal((await m.PurchaseOrder.findById(id)).items[0].cancelledRemainderQtyBase.toString(), '2');
   assert.equal(closed.body.data.workflowStatus, 'CLOSED');
   assert.equal((await api('POST', expectedOnPath, reschedule(closed.body.data.version))).status, 400);
   assert.deepEqual((await api('GET', path + '/receiving-summary')).body.data.documents, documents);

   // Versioned writes replace the items array without retired fields.
   const stored = await m.PurchaseOrder.collection.findOne({ _id: id });
   assert.ok(!Object.hasOwn(stored.header, 'supplierConfirmation'));
   for (const field of retiredFields) {
     assert.ok(!Object.hasOwn(stored.items[0], field), field + ' should be removed after a versioned write');
   }
 } finally {
   await new Promise(resolve => server.close(resolve));
 }
});

async function postAdditionalPurchaseReceipt(poId, enteredQty) {
 const order = await m.PurchaseOrder.findById(poId);
 const inspection = await receiving.createInspection(worker, poId, {
  creationKey: key(), expectedPoVersion: order.version, arrivedAt: new Date().toISOString(),
  lines: [{ poLineId: String(order.items[0]._id), lotId: String(batch._id), enteredUnit: 'PIECE', enteredQty,
   qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'LOOSE' }],
 });
 const inspected = await m.GoodsInspection.findById(inspection.id);
 const confirmed = await receiving.confirmInspection(worker, inspection.id, {
  ...input(), expectedVersion: inspected.version, expectedPoVersion: order.version,
  destinations: [{ inspectionItemId: String(inspected.items[0]._id), locationId: String(receivingLocation._id) }],
 });
 const receiptId = confirmed.resultRefs.find(ref => ref.documentType === 'goods_receipts').documentId;
 const draft = await m.PurchaseReceipt.findById(receiptId);
 await purchaseReceipt.postReceipt(worker, receiptId, {
  ...input(), expectedVersion: draft.version, expectedPoVersion: (await m.PurchaseOrder.findById(poId)).version,
 });
 return m.PurchaseReceipt.findById(receiptId);
}

async function reversePurchaseReceipt(api, receipt, expectedPoVersion) {
 const reversed = await api('POST', '/goods-receipts/purchase/' + encodeURIComponent(receipt._id) + '/reverse', {
  ...input(), expectedVersion: receipt.version, expectedPoVersion, reason: 'Ghi nhầm phiếu',
 });
 assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
}

run('PO reopen to OPEN preserves the short closure and recloses after re-receiving', async t => {
 const api = await receivingApi(t);
 const receipt = await postedReceipt('LOOSE', false, 'GOOD', { qtyBase: '4' });
 const id = String(receipt.header.purchaseOrderId);
 const path = '/purchase-orders/' + encodeURIComponent(id);
 const detail = async () => {
  const response = await api('GET', path, undefined, accountant);
  assert.equal(response.status, 200, response.body.message);
  return response.body.data;
 };
 const reopen = (expectedVersion, user = accountant) => api('POST', path + '/reopen', {
  ...input(), expectedVersion, reason: 'Receive the corrected delivery',
 }, user);
 const partial = await detail();
 assert.equal(partial.workflowStatus, 'PARTIAL');
 assert.equal(partial.reopenable, false);
 const wrongStatus = await reopen(partial.version);
 assert.equal(wrongStatus.status, 400);
 assert.equal(wrongStatus.body.message, 'PO không ở trạng thái đã đóng');

 const closureReason = 'Supplier will not deliver the other four pieces';
 const closed = await api('POST', path + '/close-remainder', {
  ...input(), expectedVersion: partial.version, reason: closureReason,
  lines: [{ poLineId: partial.items[0]._id, qtyBase: '4' }],
 }, accountant);
 assert.equal(closed.status, 200, closed.body.message);
 assert.equal(closed.body.data.workflowStatus, 'CLOSED');
 const settled = await detail();
 assert.ok(settled.header.closedAt);
 assert.equal(settled.reopenable, false);
 const noOutstanding = await reopen(settled.version);
 assert.equal(noOutstanding.status, 400);
 assert.equal(noOutstanding.body.message, 'PO không có lượng chưa nhận để mở lại');

 await reversePurchaseReceipt(api, receipt, settled.version);
 const reversed = await detail();
 assert.equal(reversed.workflowStatus, 'CLOSED');
 assert.equal(reversed.reopenable, true);
 assert.equal(reversed.quantities[0].outstandingQtyBase, '4');
 assert.equal((await reopen(reversed.version, owner)).status, 403);
 assert.equal((await reopen(settled.version)).status, 409);

 const payload = { ...input(), expectedVersion: reversed.version, reason: 'Receive the corrected delivery' };
 assert.equal((await api('POST', path + '/reopen', { ...payload, unexpected: true }, accountant)).status, 400);
 const opened = await api('POST', path + '/reopen', payload, accountant);
 assert.equal(opened.status, 200, opened.body.message);
 assert.equal(opened.body.data.workflowStatus, 'OPEN');
 assert.equal(opened.body.data.version, reversed.version + 1);
 assert.equal(opened.body.data.replayed, false);
 const reopened = await detail();
 assert.equal(reopened.workflowStatus, 'OPEN');
 assert.equal(reopened.reopenable, false);
 assert.equal(reopened.items[0].cancelledRemainderQtyBase, '4');
 assert.equal(reopened.header.closureReason, closureReason);
 assert.ok(!Object.hasOwn(reopened.header, 'closedAt'));

 const replay = await api('POST', path + '/reopen', payload, accountant);
 assert.equal(replay.status, 200, replay.body.message);
 assert.deepEqual(replay.body.data, { ...opened.body.data, replayed: true });
 const audits = await m.AuditLog.find({ subjectId: id, action: 'REOPEN_PURCHASE_ORDER' }).lean();
 assert.equal(audits.length, 1);
 assert.equal(audits[0].reason, payload.reason);
 const { field, before, after } = audits[0].changes[0];
 assert.deepEqual({ field, before, after }, { field: 'workflowStatus', before: 'CLOSED', after: 'OPEN' });
 const cancel = await api('POST', path + '/cancel', {
  ...input(), expectedVersion: reopened.version, reason: 'Cancel after reopen',
 }, accountant);
 assert.equal(cancel.status, 400);
 assert.equal(cancel.body.message, 'PO đã chốt thiếu một phần');

 const replacement = await postAdditionalPurchaseReceipt(id, '4');
 const reclosed = await detail();
 assert.equal(reclosed.workflowStatus, 'CLOSED');
 assert.ok(reclosed.header.closedAt);
 assert.equal(reclosed.quantities[0].outstandingQtyBase, '0');
 assert.equal(reclosed.reopenable, false);
 await reversePurchaseReceipt(api, replacement, reclosed.version);
 const reversedAgain = await detail();
 assert.equal(reversedAgain.workflowStatus, 'CLOSED');
 assert.equal(reversedAgain.reopenable, true);
});

run('concurrent PO reopen to PARTIAL commits once and preserves purchasing quantities', async t => {
 const api = await receivingApi(t);
 const first = await postedReceipt('LOOSE', false, 'GOOD', { qtyBase: '2' });
 const id = String(first.header.purchaseOrderId);
 const path = '/purchase-orders/' + encodeURIComponent(id);
 const lineId = String(first.items[0].purchaseOrderItemId);
 const second = await postAdditionalPurchaseReceipt(id, '3');
 const close = (expectedVersion, qtyBase) => api('POST', path + '/close-remainder', {
  ...input(), expectedVersion, reason: 'Close outstanding pieces', lines: [{ poLineId: lineId, qtyBase }],
 }, accountant);
 const partial = await m.PurchaseOrder.findById(id);
 const closed = await close(partial.version, '3');
 assert.equal(closed.status, 200, closed.body.message);
 assert.equal(closed.body.data.workflowStatus, 'CLOSED');
 await reversePurchaseReceipt(api, second, closed.body.data.version);

 const assertPurchasesReport = async status => {
  const report = await operationalReport(accountant, { group: 'purchases', warehouseId: String(warehouse._id) });
  const row = report.rows.find(row => row.id === id);
  assert.equal(row?.status, status);
  const { qtyBase, receivedQtyBase, outstandingQtyBase } = row.items[0];
  assert.deepEqual({ qtyBase, receivedQtyBase, outstandingQtyBase }, { qtyBase: '8', receivedQtyBase: '2', outstandingQtyBase: '3' });
 };
 const reversed = await m.PurchaseOrder.findById(id);
 assert.equal(reversed.workflowStatus, 'CLOSED');
 await assertPurchasesReport('CLOSED');
 const reopen = () => api('POST', path + '/reopen', {
  ...input(), expectedVersion: reversed.version, reason: 'Receive three replacement pieces',
 }, accountant);
 const results = await Promise.all([reopen(), reopen()]);
 const successes = results.filter(result => result.status === 200);
 assert.equal(successes.length, 1, JSON.stringify(results));
 assert.ok([400, 409].includes(results.find(result => result.status !== 200).status), JSON.stringify(results));
 assert.equal(successes[0].body.data.workflowStatus, 'PARTIAL');
 assert.equal(await m.AuditLog.countDocuments({ subjectId: id, action: 'REOPEN_PURCHASE_ORDER' }), 1);
 const reopened = await m.PurchaseOrder.findById(id);
 assert.equal(reopened.workflowStatus, 'PARTIAL');
 assert.equal(String(reopened.items[0].cancelledRemainderQtyBase), '3');
 await assertPurchasesReport('PARTIAL');
 assert.deepEqual((await reconcilePurchasing()).issues, []);

 const reclosed = await close(reopened.version, '3');
 assert.equal(reclosed.status, 200, reclosed.body.message);
 assert.equal(reclosed.body.data.workflowStatus, 'CLOSED');
 const order = await m.PurchaseOrder.findById(id);
 assert.equal(String(order.items[0].cancelledRemainderQtyBase), '6');
 assert.ok(order.header.closedAt);
});

run('posting the balance after a partial short closure closes the PO', async () => {
 const first = await postedReceipt('LOOSE', false, 'GOOD', { qtyBase: '4' });
 const id = String(first.header.purchaseOrderId);
 const partial = await m.PurchaseOrder.findById(id);
 assert.equal(partial.workflowStatus, 'PARTIAL');
 const shortened = await po.closeRemainder(accountant, id, {
  ...input(), expectedVersion: partial.version, reason: 'Supplier reduced the final delivery',
  lines: [{ poLineId: String(partial.items[0]._id), qtyBase: '1' }],
 });
 assert.equal(shortened.workflowStatus, 'PARTIAL');
 await postAdditionalPurchaseReceipt(id, '3');
 const closed = await getPurchaseOrder(accountant, id);
 assert.equal(closed.workflowStatus, 'CLOSED');
 assert.ok(closed.header.closedAt);
 assert.equal(closed.quantities[0].receivedQtyBase, '7');
 assert.equal(closed.quantities[0].cancelledQtyBase, '1');
 assert.equal(closed.quantities[0].outstandingQtyBase, '0');
});

run('RR list and detail identify the Owner who cancelled a request created by Warehouse Staff', async () => {
 const { listReplenishments, getReplenishment } = await import('../src/modules/replenishments/replenishment.service.js');
 const body = { creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: fixtureDay, triggerReason: 'Test RR cancellation',
  lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '8', reasonNote: 'Test' }] };
 await acknowledgeIndependentNeed(body);
 const created = await rr.createReplenishment(worker, body);
 const submitted = await m.ReplenishmentRequest.findById(created.id);
 const approved = await rr.reviewReplenishment(owner, created.id, { ...input(), expectedVersion: submitted.version, decision: 'APPROVE', reason: 'Confirmed need',
  lines: [{ lineId: String(submitted.items[0]._id), approvedQtyBase: '8' }] });
 const cancellerAccount = await m.User.create({ username: 'rr-canceller', fullName: 'Cancelling Owner', passwordHash: 'test-only-unused', roleId: owner.roleId._id });
 const canceller = await m.User.findById(cancellerAccount._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } });

 const readBoth = async () => {
  const list = await listReplenishments(owner, { page: 1, limit: 10, search: created.id });
  const summary = list.items.find(row => row.id === created.id);
  assert.ok(summary, 'Expected the request in the list');
  return [summary, await getReplenishment(owner, created.id)];
 };
 for (const result of await readBoth()) {
  assert.equal(result.workflowStatus, 'APPROVED');
  assert.equal(Object.hasOwn(result, 'cancelledByUser'), false);
 }

 await rr.cancelReplenishment(canceller, created.id, { ...input(), expectedVersion: approved.version, reason: 'Stock no longer needed' });
 for (const result of await readBoth()) {
  assert.equal(result.workflowStatus, 'CANCELLED');
  assert.deepEqual(result.createdByUser, { id: String(worker._id), fullName: worker.fullName });
  assert.deepEqual(result.cancelledByUser, { id: String(canceller._id), fullName: canceller.fullName });
 }
});

run('cancelling a PO frees its RR for a new PO and the RR list joins only live POs', async () => {
 const { listReplenishments, getReplenishment } = await import('../src/modules/replenishments/replenishment.service.js');
 const body = { creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: fixtureDay, triggerReason: 'Cancel PO',
   lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '8', reasonNote: 'Test' }] };
 await acknowledgeIndependentNeed(body);
 const created = await rr.createReplenishment(worker, body);
 let req = await m.ReplenishmentRequest.findById(created.id);
 await rr.reviewReplenishment(owner, created.id, { ...input(), expectedVersion: req.version, decision: 'APPROVE', reason: 'OK',
   lines: [{ lineId: String(req.items[0]._id), approvedQtyBase: '8' }] });
 req = await m.ReplenishmentRequest.findById(created.id);
 const orderBody = () => ({ creationKey: key(), warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND',
   lines: [{ rrLineId: String(req.items[0]._id), approvalId: String(req.header.latestDecisionId), enteredQty: '8', priceUnit: 'PIECE', unitPurchasePrice: '1000' }] });
 const listed = async hasPurchaseOrder => (await listReplenishments(owner, { page: 1, limit: 100, hasPurchaseOrder })).items.find(row => row.id === created.id);

 const first = await po.createPurchaseOrder(accountant, orderBody());
 const withPo = await listed(true);
 assert.deepEqual(withPo.purchaseOrders.map(row => String(row._id)), [first.id]);
 assert.ok(!('submissions' in withPo));
 assert.equal(await listed(false), undefined);
 assert.deepEqual((await listed(undefined)).purchaseOrders.map(row => String(row._id)), [first.id]);

 // Draft: cancelled by the Accountant only; the RR link moves to history.
 await assert.rejects(po.cancelPurchaseOrder(worker, first.id, { ...input(), expectedVersion: 1, reason: 'Wrong role' }), e => e.statusCode === 403);
 await po.cancelPurchaseOrder(accountant, first.id, { ...input(), expectedVersion: 1, reason: 'Wrong supplier' });
 const cancelled = await m.PurchaseOrder.collection.findOne({ _id: first.id });
 assert.equal(cancelled.workflowStatus, 'CANCELLED');
 assert.ok(!('replenishmentRequestId' in cancelled));
 assert.ok(cancelled.sources.some(row => String(row.documentId) === created.id));
 assert.equal(await listed(true), undefined);
 assert.deepEqual((await listed(false)).purchaseOrders, []);
 assert.deepEqual((await getReplenishment(owner, created.id)).purchaseOrders.map(row => row.workflowStatus), ['CANCELLED']);
 const report = await operationalReport(accountant, { group: 'purchases', warehouseId: String(warehouse._id) });
 const cancelledRow = report.rows.find(row => row.id === first.id);
 assert.equal(cancelledRow?.status, 'CANCELLED');
 assert.equal(cancelledRow.items[0].outstandingQtyBase, '0');

 // Issued but untouched: still cancellable, and the RR accepts another PO.
 const second = await po.createPurchaseOrder(accountant, orderBody());
 await po.confirmPurchaseOrder(accountant, second.id, { ...input(), expectedVersion: 1 });
 assert.equal((await getPurchaseOrder(accountant, second.id)).cancellable, true);
 await po.cancelPurchaseOrder(accountant, second.id, { ...input(), expectedVersion: 2, reason: 'Supplier withdrew' });
 await assert.rejects(po.cancelPurchaseOrder(accountant, second.id, { ...input(), expectedVersion: 3, reason: 'Again' }), /Chỉ hủy PO nháp/);
 const third = await po.createPurchaseOrder(accountant, orderBody());
 assert.deepEqual((await m.PurchaseOrder.find({ replenishmentRequestId: req._id }).lean()).map(row => row._id), [third.id]);
 assert.deepEqual((await reconcilePurchasing()).issues, []);
});

run('HTTP catalogue contracts enforce permissions, immutable codes and concurrency tokens',async()=>{
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port+'/api';
 const api=async(method,path,user,body)=>{const response=await fetch(root+path,{method,headers:{'content-type':'application/json',...(user&&{authorization:'Bearer '+jwt.sign({userId:String(user._id)},process.env.JWT_SECRET||'wmsd_default_super_secret_jwt_key_2026')})},...(body&&{body:JSON.stringify(body)})});return {status:response.status,body:await response.json()};};
 try{
 assert.equal((await api('GET','/uoms')).status,401);assert.equal((await api('POST','/uoms',worker,{code:'TEST',name:'Test'})).status,403);
 const created=await api('POST','/uoms',owner,{code:'CUSTOM',name:'Custom'});assert.equal(created.status,200);const unit=created.body.data;
 assert.equal((await api('POST','/uoms',owner,{code:'CUSTOM',name:'Duplicate'})).status,409);
 const areaUnit=await api('POST','/uoms',owner,{code:'AREA2',name:'Area 2',areaMm2:'1000000'});assert.equal(areaUnit.status,200);assert.equal(areaUnit.body.data.areaMm2,'1000000');
 assert.equal((await api('POST','/uoms',owner,{code:'AREA3',name:'Area 3',areaMm2:'0'})).status,400);
 assert.equal((await api('PUT','/uoms/'+areaUnit.body.data.id,owner,{expectedUpdatedAt:areaUnit.body.data.updatedAt,name:'Area',areaMm2:'5'})).status,400);
 await m.Uom.updateOne({_id:areaUnit.body.data.id},{$set:{isActive:false}}); // keep later conversion lists unchanged
 assert.equal((await api('PUT','/uoms/'+unit.id,owner,{expectedUpdatedAt:unit.updatedAt,name:'Changed',code:'NEW'})).status,400);
 assert.equal((await api('PATCH','/uoms/'+unit.id+'/status',owner,{expectedUpdatedAt:unit.updatedAt,isActive:false,reason:'Stop'})).status,200);
 assert.equal((await api('PUT','/uoms/'+unit.id,owner,{expectedUpdatedAt:unit.updatedAt,name:'Stale'})).status,409);
 assert.equal((await api('GET','/suppliers/names',worker)).status,403);assert.equal((await api('GET','/suppliers/names',accountant)).status,200);
 const category=await m.Category.findOne();const body={sku:key(),name:'New',manufacturerCode:'TEST',categoryId:String(category._id),baseUnit:'PIECE',wholeBaseUnits:true,lengthMm:'600.125',widthMm:'600',heightMm:'10',color:'White',surface:'Matte',origin:'VN',description:'Description'};
 const box = await m.Uom.findOne({code:'BOX'});
 const initialConversion = {uomId:String(box._id),basePerUnit:'6',validFrom:'2020-01-01'};
 const productResult=await api('POST','/products',owner,{...body,conversions:[{...initialConversion,verificationReference:null}]});assert.equal(productResult.status,201);assert.equal(productResult.body.data.nominalSize,'600.125x600');
 const productId=productResult.body.data.id;
 assert.equal(await m.ProductBatch.countDocuments({productId}),0);
 assert.equal(productResult.body.data.conversions[0].basePerUnit,'6');
 assert.equal(productResult.body.data.conversions[0].verificationReference,'Khai báo khi tạo sản phẩm');
 const conversionPath='/products/'+productId+'/conversions';
 const detailPath='/products/'+productId;
 assert.equal((await api('GET',detailPath+'?batchId=null',owner)).status,400);
 assert.equal((await api('GET',detailPath+'?batchId='+String(batch._id),owner)).status,400);
 await m.ProductBatch.create({
   productId: new mongoose.Types.ObjectId(productId), manufacturerLot: key(), identificationStatus: 'UNKNOWN',
   piecesPerCarton: 1, cartonLengthMm: '600', cartonWidthMm: '600', cartonHeightMm: '10',
 });
 const workerDetail = await api('GET',detailPath,worker);
 assert.equal(workerDetail.status,200);
 assert.equal(workerDetail.body.data.currentConversions.find(row=>row.uom.code==='BOX').basePerUnit,'6');
 const verifiedBatch = await m.ProductBatch.create({
   productId, manufacturerLot: key(), identificationStatus: 'VERIFIED',
   piecesPerCarton: 8, cartonLengthMm: '600', cartonWidthMm: '600', cartonHeightMm: '10',
 });
 const fallbackDetail = await api('GET', detailPath, worker);
 assert.deepEqual(fallbackDetail.body.data.currentConversions, workerDetail.body.data.currentConversions);
 assert.equal(fallbackDetail.body.data.currentConversions[0].productBatchId, null);
 const noConversionProduct = await api('POST','/products',owner,{
   ...body, sku:key(), name:'No conversion product',
 });
 assert.equal(noConversionProduct.status,201);
 // Only the auto-generated M2 factor (1e6 / (600.125 x 600)); nothing user-declared.
 assert.deepEqual((await api('GET','/products/'+noConversionProduct.body.data.id,owner)).body.data.currentConversions.map(row=>[row.uom.code,row.basePerUnit,row.verificationReference]),[['M2','2.777199194612','Tự tính từ kích thước sản phẩm']]);
 const orphanedConversion = await m.Conversion.create({
   productId, productBatchId: verifiedBatch._id, uomId: new mongoose.Types.ObjectId(), basePerUnit: '4',
   version: 1, validFrom: new Date('2020-02-01'), verificationReference: 'Legacy unit',
 });
 const historyWithMissingUnit = await api('GET', conversionPath, worker);
 assert.equal(historyWithMissingUnit.status, 200, historyWithMissingUnit.body.message);
 assert.equal(historyWithMissingUnit.body.data.total, 3) // BOX, auto M2 and the orphan;
 const orphanedItem = historyWithMissingUnit.body.data.items.find(row => row.id === String(orphanedConversion._id));
 assert.equal(orphanedItem.uom, null);
 assert.equal(orphanedItem.basePerUnit, '4');
 assert.deepEqual((await api('GET', detailPath, worker)).body.data.currentConversions, fallbackDetail.body.data.currentConversions);
 assert.equal((await api('POST',conversionPath,worker,initialConversion)).status,403);
 assert.equal((await api('POST',conversionPath,owner,initialConversion)).status,409);
 const futureConversion = {...initialConversion,basePerUnit:'8',validFrom:'2099-01-01'};
 assert.equal((await api('POST',conversionPath,owner,{...futureConversion,verificationReference:'a'.repeat(501)})).status,400);
 const references = [undefined, '', '   ', null, '  Công văn số 99/TB-NM  '];
 for (const [index, reference] of references.entries()) {
   const created = await api('POST', conversionPath, owner, {
     ...futureConversion, validFrom: `2099-01-0${index + 1}`, verificationReference: reference,
   });
   assert.equal(created.status, 201);
   const expected = reference?.trim() || 'Cập nhật quy cách thủ công';
   assert.equal(created.body.data.verificationReference, expected);
   assert.equal((await m.Conversion.findById(created.body.data.id)).verificationReference, expected);
 }
 const lotConversion = await api('POST', conversionPath, owner, {
   ...initialConversion, productBatchId: String(verifiedBatch._id), basePerUnit:'8',
 });
 assert.equal(lotConversion.status, 201);
 assert.equal(lotConversion.body.data.verificationReference, 'Quy cách gắn theo lô');
 const history=await api('GET',conversionPath+'?limit=1&productBatchId=null',owner);
 assert.equal(history.status,200);assert.equal(history.body.data.total,7);assert.equal(history.body.data.items[0].isCurrent,false);
 assert.equal((await api('POST','/products',owner,{...body,sku:key(),baseUnit:'CUSTOM'})).status,400);
 const { sku: createdSku, ...updateFields } = { ...body, sku: productResult.body.data.sku };
 const editInput = { ...updateFields, name: 'Updated tile', expectedUpdatedAt: productResult.body.data.updatedAt };
 assert.equal((await api('PUT', detailPath, worker, editInput)).status, 403);
 for (const [field, value] of [['manufacturerCode', 'OTHER BRAND'], ['color', 'Blue']]) {
   await m.Product.create({ ...updateFields, sku: createdSku, [field]: value });
   const result = await api('PUT', detailPath, owner, { ...editInput, [field]: value });
   assert.equal(result.status, 400);
   assert.equal(result.body.fieldErrors[0].path, `body.${field}`);
 }
 const unchanged = await m.Product.findById(productId);
 assert.deepEqual([unchanged.manufacturerCode, unchanged.sku, unchanged.color], [body.manufacturerCode, createdSku, body.color]);
 assert.equal(unchanged.updatedAt.toISOString(), editInput.expectedUpdatedAt);
 const editResult = await api('PUT', detailPath, owner, editInput);
 assert.equal(editResult.status, 200);
 assert.equal(editResult.body.data.name, editInput.name);
 assert.equal((await api('PUT', detailPath, owner, editInput)).status, 409);
 const lockInput = { expectedUpdatedAt: editResult.body.data.updatedAt, isActive: false, reason: 'End of line' };
 assert.equal((await api('PATCH', detailPath + '/status', worker, lockInput)).status, 403);
 assert.equal((await api('PATCH', detailPath + '/status', owner, { ...lockInput, reason: '  ' })).status, 400);
 const lockResult = await api('PATCH', detailPath + '/status', owner, lockInput);
 assert.equal(lockResult.status, 200);
 assert.equal(lockResult.body.data.isActive, false);
 assert.equal((await api('GET', detailPath, worker)).body.data.isActive, false);
 assert.equal((await api('PATCH', detailPath + '/status', owner, lockInput)).status, 409);
 const unlockResult = await api('PATCH', detailPath + '/status', owner, {
   expectedUpdatedAt: lockResult.body.data.updatedAt, isActive: true, reason: 'Resume sales',
 });
 assert.equal(unlockResult.status, 200);
 assert.equal(unlockResult.body.data.isActive, true);
 const statusAudit = await m.AuditLog.find({ subjectId: productId, action: 'CHANGE_PRODUCT_STATUS' });
 assert.deepEqual(statusAudit.map(row => row.reason).sort(), ['End of line', 'Resume sales']);
 const sup=await api('POST','/suppliers',accountant,{code:key(),name:'NCC',contactName:'Contact',taxCode:'TAX',notes:'Note'});assert.equal(sup.status,201);assert.equal(sup.body.data.status,'ACTIVE');
 assert.equal((await api('PATCH','/suppliers/'+sup.body.data.id+'/status',owner,{expectedUpdatedAt:sup.body.data.updatedAt,status:'SUSPENDED',reason:'Pause'})).status,200);
 const receipt=await postedReceipt();const order=await getPurchaseOrder(worker,String(receipt.header.purchaseOrderId));assert.ok(!('unitPurchasePrice' in order.items[0]));assert.ok(!('totalAmount' in order));
 }finally{await new Promise((r,e)=>server.close(err=>err?e(err):r()));}
});

run('custody reinspection, stale decisions, wrong roles and concurrent claims are guarded',async()=>{
 await assert.rejects(postedReceipt('SEALED',false,'DAMAGED'),/phải tạm giữ/);
 let held=await postedReceipt('SEALED',true,'DAMAGED');const row=held.items[0];const ev=await m.Attachment.create({ownerDocumentType:'custody_receipts',ownerDocumentId:held._id,purpose:'TEST',originalName:'test.png',mediaType:'image/png',sizeBytes:10,storageKey:'local-test',checksum:'a'.repeat(64),uploadedBy:worker._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});
 const body={...input(),expectedVersion:held.version,decision:'ACCEPT',reason:'Agreed',evidenceIds:[String(ev._id)],lines:[{custodyItemId:String(row._id),qtyBase:'4'}]};
 await assert.rejects(custody.decideCustody(worker,held._id,body));await assert.rejects(custody.decideCustody(accountant,held._id,{...body,evidenceIds:[]}));await assert.rejects(custody.decideCustody(accountant,held._id,body),/GOOD/);
 const check=await custody.reinspectCustody(worker,held._id,{...input(),expectedVersion:held.version,reason:'Rechecked',evidenceIds:[String(ev._id)],lines:[{custodyItemId:String(row._id),qtyBase:'8',qualityCode:'GOOD'}]});held=await m.CustodyReceipt.findById(held._id);
 const decision=await custody.decideCustody(accountant,held._id,{...body,operationKey:key(),expectedVersion:held.version,lines:[{custodyItemId:String(row._id),qtyBase:'4',reinspectionId:check.id}]});held=await m.CustodyReceipt.findById(held._id);
 const inspection=await m.GoodsInspection.findById(row.sources[0].documentId),arrival=await m.GoodsArrival.findById(inspection.header.arrivalId),order=await m.PurchaseOrder.findById(arrival.header.purchaseOrderId);
 const create={...input(),expectedVersion:held.version,expectedPoVersion:order.version,decisionId:decision.decisionId,lines:[{custodyItemId:String(row._id),qtyBase:'4',destinationLocationId:String(receivingLocation._id)}]};
 const results=await Promise.allSettled([custody.createCustodyResolution(worker,held._id,create,'ACCEPT'),custody.createCustodyResolution(worker,held._id,{...create,operationKey:key()},'ACCEPT')]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
 const gr=await m.PurchaseReceipt.findById(results.find(r=>r.status==='fulfilled').value.id);const before=await m.StockTransaction.countDocuments({sourceId:gr._id});const livePo=await m.PurchaseOrder.findById(order._id);
 await assert.rejects(purchaseReceipt.postReceipt(worker,gr._id,{...input(),expectedVersion:gr.version,expectedPoVersion:livePo.version-1}));assert.equal(await m.StockTransaction.countDocuments({sourceId:gr._id}),before);
});

run('one RR cannot create concurrent POs and freeze rolls back receipt posting',async()=>{
 const body={creationKey:key(),action:'SUBMIT',warehouseId:String(warehouse._id),neededOn:fixtureDay,triggerReason:'Concurrency',lines:[{productId:String(product._id),enteredUnit:'PIECE',enteredQty:'8',reasonNote:'Test'}]};await acknowledgeIndependentNeed(body);const created=await rr.createReplenishment(worker,body);let req=await m.ReplenishmentRequest.findById(created.id);await rr.reviewReplenishment(owner,created.id,{...input(),expectedVersion:req.version,decision:'APPROVE',reason:'OK',lines:[{lineId:String(req.items[0]._id),approvedQtyBase:'8'}]});req=await m.ReplenishmentRequest.findById(created.id);
 const orderBody={creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier._id),currency:'VND',lines:[{rrLineId:String(req.items[0]._id),approvalId:String(req.header.latestDecisionId),enteredQty:'8',priceUnit: 'PIECE', unitPurchasePrice:'1000'}]};
 const orders=await Promise.allSettled([po.createPurchaseOrder(accountant,orderBody),po.createPurchaseOrder(accountant,{...orderBody,creationKey:key()})]);assert.equal(orders.filter(r=>r.status==='fulfilled').length,1);assert.equal(await m.PurchaseOrder.countDocuments({replenishmentRequestId:req._id}),1);
 // A later PO for an already fully ordered RR line is a 400 validation answer, not a duplicate-key 500.
 await assert.rejects(po.createPurchaseOrder(accountant,{...orderBody,creationKey:key()}),e=>e.statusCode===400&&/đã được lập đủ đơn mua/.test(e.message));
 const order=orders.find(r=>r.status==='fulfilled').value;await po.confirmPurchaseOrder(accountant,order.id,{...input(),expectedVersion:1});let orderDoc=await m.PurchaseOrder.findById(order.id);
 // Cancelling a draft inspection also cancels the arrival created with it.
 const spare=await receiving.createInspection(worker,order.id,{creationKey:key(),expectedPoVersion:orderDoc.version,arrivedAt:new Date().toISOString(),lines:[{poLineId:String(orderDoc.items[0]._id),lotId:String(batch._id),enteredQty:'8',qualityCode:'GOOD',ownershipDecision:'ACCEPT',packagingCondition:'SEALED'}]});
 const spareDoc=await m.GoodsInspection.findById(spare.id);await cancelDraft(worker,spare.id,'INSPECTION',{...input(),expectedVersion:spareDoc.version,reason:'Nhập nhầm'});
 const spareArrival=await m.GoodsArrival.findById(spareDoc.header.arrivalId);assert.deepEqual([spareArrival.workflowStatus,spareArrival.cancelReason],['CANCELLED','Nhập nhầm']);
 const check=await receiving.createInspection(worker,order.id,{creationKey:key(),expectedPoVersion:orderDoc.version,arrivedAt:new Date().toISOString(),lines:[{poLineId:String(orderDoc.items[0]._id),lotId:String(batch._id),enteredQty:'8',qualityCode:'GOOD',ownershipDecision:'ACCEPT',packagingCondition:'SEALED'}]});const inspection=await m.GoodsInspection.findById(check.id);const confirmation=await receiving.confirmInspection(worker,check.id,{...input(),expectedVersion:1,expectedPoVersion:orderDoc.version,destinations:[{inspectionItemId:String(inspection.items[0]._id),locationId:String(receivingLocation._id)}]});
 const receiptId=confirmation.resultRefs[0].documentId;orderDoc=await m.PurchaseOrder.findById(order.id);const lock=await m.StocktakeLocationLock.create({stocktakeId:new mongoose.Types.ObjectId(),locationId:receivingLocation._id,scopeVersion:1,lockedAt:new Date(),lockedBy:worker._id,status:'LOCKED',version:1});
 try{await assert.rejects(purchaseReceipt.postReceipt(worker,receiptId,{...input(),expectedVersion:1,expectedPoVersion:orderDoc.version}),/khóa/);assert.equal(await m.StockTransaction.countDocuments({sourceId:receiptId}),0);assert.equal((await m.PurchaseReceipt.findById(receiptId)).workflowStatus,'DRAFT');}finally{await m.StocktakeLocationLock.deleteOne({_id:lock._id});}
});
run('BF03 additive seed supplies selectable stock and rerun never restores consumed quantity',async()=>{
 const {seedBF03}=await import('../scripts/seed-bf03.mjs');
 const relocations=await import('../src/modules/location-movements/location-movement.service.js');
 const preview=await seedBF03(mongoose.connection,{warehouseCode:warehouse.code});
 assert.equal(preview.status,'PREVIEW');
 assert.equal(await m.Product.countDocuments({sku:'BF03-DEMO-6060'}),0);
 const seeded=await seedBF03(mongoose.connection,{warehouseCode:warehouse.code,apply:true});
 assert.equal(seeded.status,'SEEDED');
 const options=await relocations.locationMovementOptions(worker,String(warehouse._id));
 const demoProduct=options.products.find(p=>p.sku==='BF03-DEMO-6060');
 assert.equal(demoProduct.baseUnit,'Viên');
 const demoBatch=options.batches.find(b=>b.productId===demoProduct.id);
 const sourcePoint=options.holdingPoints.find(p=>options.locations.find(l=>l.id===p.locationId)?.code==='BF03-A');
 const source=options.balances.find(b=>b.holdingPointId===sourcePoint.id&&b.batchId===demoBatch.id);
 assert.equal(source.quantityBase,'40');
 const destination=options.locations.find(l=>l.code==='BF03-B');
 const created=await relocations.createLocationMovement(worker,{idempotencyKey:key(),warehouseId:String(warehouse._id),reason:'Seed smoke',lines:[{sourceBalanceId:source.id,sourceBalanceVersion:source.version,toLocationId:destination.id,enteredUnit:'Thùng',enteredQty:'1'}]});
 const document=await m.TransferOrder.findById(created.id);
 await relocations.confirmLocationMovement(worker,created.id,{idempotencyKey:key(),expectedVersion:document.version,lines:[{lineId:String(document.items[0]._id),actualQtyBase:'4'}]});
 const rerun=await seedBF03(mongoose.connection,{warehouseCode:warehouse.code,apply:true});
 assert.equal(rerun.status,'ALREADY_SEEDED');assert.equal(rerun.currentSourceQty,'36');
 assert.equal(await m.OpeningStock.countDocuments({documentNo:'BF03-OPENING-'+warehouse.code}),1);
});

run('multi-PO per RR tracks purchaseLineLinks, hasRemainingForPo and supports closing APPROVED RR',async()=>{
 const product2=await m.Product.create({sku:'MULTI-PO-P2',name:'Gạch nhà cung cấp 2',manufacturerCode:'TV',color:'Xám',categoryId:product.categoryId,lengthMm:'600',widthMm:'600',heightMm:'10',baseUnit:'PIECE',wholeBaseUnits:true,isActive:true});
 const supplier2=await m.Supplier.create({code:'SUP-MULTI-2',name:'Nhà cung cấp 2',phone:'0909000222',status:'ACTIVE'});
 const body={creationKey:key(),action:'SUBMIT',warehouseId:String(warehouse._id),neededOn:'2026-12-10',triggerReason:'Multi supplier RR',lines:[
  {productId:String(product._id),enteredUnit:'PIECE',enteredQty:'10',reasonNote:'NCC 1'},
  {productId:String(product2._id),enteredUnit:'PIECE',enteredQty:'20',reasonNote:'NCC 2'},
 ]};
 await acknowledgeIndependentNeed(body);
 const created=await rr.createReplenishment(worker,body);
 let req=await m.ReplenishmentRequest.findById(created.id);
 await rr.reviewReplenishment(owner,created.id,{...input(),expectedVersion:req.version,decision:'APPROVE',reason:'OK',lines:[
  {lineId:String(req.items[0]._id),approvedQtyBase:'10'},
  {lineId:String(req.items[1]._id),approvedQtyBase:'20'},
 ]});
 req=await m.ReplenishmentRequest.findById(created.id);
 const line1Id=String(req.items[0]._id),line2Id=String(req.items[1]._id),approvalId=String(req.header.latestDecisionId);

 // PO 1 orders line 1 completely (10/10) from supplier 1.
 const po1=await po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier._id),currency:'VND',lines:[
  {rrLineId:line1Id,approvalId,enteredQty:'10',priceUnit: 'PIECE', unitPurchasePrice:'1000'},
 ]});
 // RR still appears in hasRemainingForPo=true because line 2 has 20 remaining.
 const remainingAfterPo1=await rrService.listReplenishments(accountant,{page:1,limit:50,status:'APPROVED',hasRemainingForPo:true});
 assert.ok(remainingAfterPo1.items.some(row=>String(row.id)===String(req._id)));

 // Detail returns real purchaseLineLinks for line 1.
 const detail1=await rrService.getReplenishment(accountant,String(req._id));
 assert.equal(detail1.purchaseLineLinks.length,1);
 assert.equal(detail1.purchaseLineLinks[0].replenishmentLineId,line1Id);
 assert.equal(detail1.purchaseLineLinks[0].linkedQtyBase,'10');

 // PO 2 orders 1/2 of line 2 (10/20) from supplier 2.
 const po2=await po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier2._id),currency:'VND',lines:[
  {rrLineId:line2Id,approvalId,enteredQty:'10',priceUnit: 'PIECE', unitPurchasePrice:'2000'},
 ]});
 // Exceeding remaining 10 on line 2 is rejected.
 await assert.rejects(po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier2._id),currency:'VND',lines:[
  {rrLineId:line2Id,approvalId,enteredQty:'11',priceUnit: 'PIECE', unitPurchasePrice:'2000'},
 ]}),e=>e.statusCode===400);

 // Closing RR is blocked while DRAFT POs exist.
 req=await m.ReplenishmentRequest.findById(created.id);
 await assert.rejects(rr.closeReplenishment(accountant,String(req._id),{...input(),expectedVersion:req.version,reason:'Đóng sớm'}),e=>e.statusCode===400&&/đơn mua hàng nháp/.test(e.message));
 // Warehouse role cannot close RR.
 await assert.rejects(rr.closeReplenishment(worker,String(req._id),{...input(),expectedVersion:req.version,reason:'Kho thử đóng'}),e=>e.statusCode===403);

 // Confirm both POs, then Accountant closes the RR with 10 remaining on line 2.
 await po.confirmPurchaseOrder(accountant,po1.id,{...input(),expectedVersion:1});
 await po.confirmPurchaseOrder(accountant,po2.id,{...input(),expectedVersion:1});
 req=await m.ReplenishmentRequest.findById(created.id);
 const closed=await rr.closeReplenishment(accountant,String(req._id),{...input(),expectedVersion:req.version,reason:'Không cần đặt thêm 10 viên còn lại'});
 assert.equal(closed.workflowStatus,'CLOSED');

 // Closed RR no longer shows in hasRemainingForPo=true and cannot create a new PO.
 const remainingAfterClose=await rrService.listReplenishments(accountant,{page:1,limit:50,hasRemainingForPo:true});
 assert.ok(!remainingAfterClose.items.some(row=>String(row.id)===String(req._id)));
 await assert.rejects(po.createPurchaseOrder(accountant,{creationKey:key(),warehouseId:String(warehouse._id),supplierId:String(supplier2._id),currency:'VND',lines:[
  {rrLineId:line2Id,approvalId,enteredQty:'5',priceUnit: 'PIECE', unitPurchasePrice:'2000'},
 ]}),e=>e.statusCode===400);
 const closedDetail=await rrService.getReplenishment(accountant,String(req._id));
 assert.equal(closedDetail.closureReason,'Không cần đặt thêm 10 viên còn lại');
 const approvedList=await rrService.listReplenishments(accountant,{page:1,limit:100,approvalDecision:'APPROVE',search:req.documentNo});
 assert.equal(approvedList.items[0]?.closedByUser?.id,String(accountant._id));
 assert.equal(closedDetail.purchaseLineLinks.length,2);
});

import { receivingOperation } from '../src/modules/po-receiving/purchase-read.service.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';

run('HTTP review approves the full RR for a PO, and a historical reduced approval still caps the PO', async () => {
 const submit = async () => {
  const body = { creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: '2026-12-10', triggerReason: 'HTTP review',
   lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '8', reasonNote: 'Fixture' }] };
  await acknowledgeIndependentNeed(body);
  const created = await rr.createReplenishment(worker, body);
  return m.ReplenishmentRequest.findById(created.id);
 };
 const server = app.listen(0, '127.0.0.1');
 try {
  await new Promise(resolve => server.once('listening', resolve));
  const token = jwt.sign({ userId: String(owner._id) }, process.env.JWT_SECRET || 'wmsd_default_super_secret_jwt_key_2026');
  const review = async (request, approvedQtyBase) => (await fetch(`http://127.0.0.1:${server.address().port}/api/replenishments/${request.id}/review`, {
   method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
   body: JSON.stringify({ ...input(), expectedVersion: request.version, decision: 'APPROVE', reason: 'OK',
    lines: [{ lineId: String(request.items[0]._id), approvedQtyBase }] }),
  })).status;
  const approve = async () => {
   const request = await submit();
   assert.equal(await review(request, '7'), 400);
   assert.equal((await m.ReplenishmentRequest.findById(request.id)).workflowStatus, 'SUBMITTED');
   assert.equal(await review(request, '8'), 200);
   return m.ReplenishmentRequest.findById(request.id);
  };
  const form = { warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND' };
  const line = request => ({ rrLineId: String(request.items[0]._id), approvalId: String(request.header.latestDecisionId),
   priceUnit: 'PIECE', unitPurchasePrice: '1000' });
  const order = (request, enteredQty) => po.createPurchaseOrder(accountant, { ...form, creationKey: key(), lines: [{ ...line(request), enteredQty }] });

  const approved = await approve();
  const created = await order(approved, '8');
  const draft = await getPurchaseOrder(accountant, created.id);
  const updated = await po.updatePurchaseOrder(accountant, created.id, { ...form, ...input(), expectedVersion: created.version,
   lines: [{ ...line(approved), id: draft.items[0]._id, enteredQty: '8' }] });
  assert.equal((await po.confirmPurchaseOrder(accountant, created.id, { ...input(), expectedVersion: updated.version })).workflowStatus, 'OPEN');

  // Rows written before 03/12/2026 may hold an approved quantity below the requested one.
  const legacy = await approve();
  await m.ReplenishmentRequest.collection.updateOne({ _id: legacy._id },
   { $set: { 'items.0.approvedQtyBase': mongoose.Types.Decimal128.fromString('5') } });
  await m.ApprovalHistory.collection.updateOne({ _id: legacy.header.latestDecisionId },
   { $set: { 'itemDecisions.0.approvedQtyBase': mongoose.Types.Decimal128.fromString('5'), 'itemDecisions.0.reason': 'Cũ' } });
  const detail = await rrService.getReplenishment(owner, legacy.id);
  assert.equal(detail.items[0].approvedQtyBase, '5');
  assert.equal(detail.approvals[0].lines[0].reason, 'Cũ');
  await assert.rejects(order(legacy, '8'), /vượt nguồn được duyệt/);
  await order(legacy, '5');
 } finally {
  await new Promise(resolve => server.close(resolve));
 }
});

// A product of its own per review-fix case, with a four-piece carton unit and one verified lot.
async function cartonFixture(code) {
 const box = await m.Uom.findOne({ code: 'RV_BOX' }) ?? await m.Uom.create({ code: 'RV_BOX', name: 'Thùng rà soát', isCarton: true });
 const item = await m.Product.create({ sku: code, name: code, manufacturerCode: 'RV', categoryId: product.categoryId, color: 'White',
  baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
 const convert = basePerUnit => productService.createConversion(owner, String(item._id), { uomId: String(box._id), basePerUnit, verificationReference: 'Fixture' });
 await convert('4');
 const lot = await m.ProductBatch.create({ productId: item._id, manufacturerLot: code, identificationStatus: 'VERIFIED', piecesPerCarton: 4,
  cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50', manufacturedOn: new Date(saigonDateOnly(new Date())) });
 return { item, lot, convert };
}

async function approvedRequest(item, approvedQtyBase) {
 const body = { creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: '2026-12-10', triggerReason: 'Review fix fixture',
  lines: [{ productId: String(item._id), enteredUnit: 'PIECE', enteredQty: approvedQtyBase, reasonNote: 'Fixture' }] };
 await acknowledgeIndependentNeed(body);
 const created = await rr.createReplenishment(worker, body);
 let request = await m.ReplenishmentRequest.findById(created.id);
 await rr.reviewReplenishment(owner, created.id, { ...input(), expectedVersion: request.version, decision: 'APPROVE', reason: 'OK',
  lines: [{ lineId: String(request.items[0]._id), approvedQtyBase }] });
 request = await m.ReplenishmentRequest.findById(created.id);
 const line = { rrLineId: String(request.items[0]._id), approvalId: String(request.header.latestDecisionId), priceUnit: 'PIECE', unitPurchasePrice: '1000' };
 const form = { warehouseId: String(warehouse._id), supplierId: String(supplier._id), currency: 'VND' };
 const order = (enteredQty, uomCode = 'PIECE') => po.createPurchaseOrder(accountant, { ...form, creationKey: key(), lines: [{ ...line, enteredQty, uomCode }] });
 return { request, line, form, order };
}

async function issueOrder(id) {
 const doc = await m.PurchaseOrder.findById(id);
 return po.confirmPurchaseOrder(accountant, id, { ...input(), expectedVersion: doc.version });
}

run('PO lines of one RR line share the BR-08 allowance whichever PO is issued first', async () => {
 const { item } = await cartonFixture('RV-GROUP');
 for (const cartonsFirst of [false, true]) {
  const { order } = await approvedRequest(item, '10');
  const loose = await order('5');
  const cartons = await order('2', 'RV_BOX');
  if (!cartonsFirst) {
   // The RR detail exposes each line's carton allowance so the PO forms apply the same group rule.
   const { purchaseLineLinks } = await rrService.getReplenishment(accountant, String((await m.PurchaseOrder.findById(loose.id)).replenishmentRequestId));
   const allowanceOf = id => purchaseLineLinks.find(link => link.purchaseOrder.id === id).roundingAllowanceQtyBase;
   assert.equal(allowanceOf(loose.id), '0');
   assert.equal(allowanceOf(cartons.id), '4');
  }
  for (const created of cartonsFirst ? [cartons, loose] : [loose, cartons]) {
   assert.equal((await issueOrder(created.id)).workflowStatus, 'OPEN');
  }
  const ids = [loose.id, cartons.id];
  assert.deepEqual((await reconcilePurchasing()).issues.filter(issue => ids.includes(issue.poId)), []);
 }
 // A new PO line cannot piggyback on an existing carton PO's rounding allowance to exceed the approval.
 const alreadyCovered = await approvedRequest(item, '10');
 await alreadyCovered.order('3', 'RV_BOX');
 await assert.rejects(alreadyCovered.order('1'), /đã được lập đủ đơn mua/);
 const partialCarton = await approvedRequest(item, '10');
 await partialCarton.order('1', 'RV_BOX');
 await assert.rejects(partialCarton.order('9'), /vượt nguồn được duyệt/);
});

run('a new or raised carton line rounds up by its own carton, not a bigger carton of another PO', async () => {
 const { item, convert } = await cartonFixture('RV-OWN-CARTON');
 const { order, line, form } = await approvedRequest(item, '100');
 await convert('60');
 await order('1', 'RV_BOX');
 await convert('10');
 await assert.rejects(order('9', 'RV_BOX'), /vượt nguồn được duyệt/);
 await assert.rejects(order('5', 'RV_BOX'), /vượt nguồn được duyệt/);
 const created = await order('4', 'RV_BOX');
 const draft = await m.PurchaseOrder.findById(created.id);
 await assert.rejects(po.updatePurchaseOrder(accountant, created.id, { ...form, ...input(), expectedVersion: draft.version, expectedOn: '2026-12-20',
  lines: [{ ...line, id: String(draft.items[0]._id), uomCode: 'RV_BOX', enteredQty: '5' }] }), /vượt nguồn được duyệt/);
});

run('editing a draft PO keeps the saved conversion factor of a kept unit', async () => {
 const { item, convert } = await cartonFixture('RV-FACTOR');
 const { order, line, form } = await approvedRequest(item, '12');
 const created = await order('2', 'RV_BOX');
 await convert('6');
 const draft = await m.PurchaseOrder.findById(created.id);
 await po.updatePurchaseOrder(accountant, created.id, { ...form, ...input(), expectedVersion: draft.version, expectedOn: '2026-12-20',
  lines: [{ ...line, id: String(draft.items[0]._id), uomCode: 'RV_BOX', enteredQty: '2' }] });
 const saved = await m.PurchaseOrder.findById(created.id);
 assert.deepEqual([String(saved.items[0].baseUnitsPerUnit), String(saved.items[0].qtyBase)], ['4', '8']);
});

run('an issued PO is still received after its product is switched off, and replacing an inspection locks the PO', async () => {
 const { item, lot } = await cartonFixture('RV-INACTIVE');
 const issued = await approvedRequest(item, '8');
 const later = await approvedRequest(item, '8');
 const created = await issued.order('8');
 await issueOrder(created.id);
 await m.Product.updateOne({ _id: item._id }, { isActive: false });
 await assert.rejects(later.order('8'), /ngừng hoạt động/);

 let order = await m.PurchaseOrder.findById(created.id);
 const today = saigonDateOnly(new Date());
 const line = { poLineId: String(order.items[0]._id), lotId: String(lot._id), enteredUnit: 'PIECE', enteredQty: '4', qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'SEALED' };
 const creationKey = key();
 // The same client key on a non-purchase operation must not break the lookup.
 await m.OperationRecord.collection.insertOne({ _id: new mongoose.Types.ObjectId(), actorId: worker._id, requestKey: creationKey, operationKey: key(), subjectType: 'conversions', subjectId: new mongoose.Types.ObjectId() });
 // 00:30 in Vietnam on the manufacturing day is still the previous day in UTC.
 const checked = await receiving.createInspection(worker, created.id, { creationKey, expectedPoVersion: order.version, arrivedAt: `${today}T00:30:00+07:00`, lines: [line] });
 const found = await receivingOperation(worker, created.id, creationKey);
 assert.equal(String(found?.subjectId), checked.id);

 const inspection = await m.GoodsInspection.findById(checked.id);
 const confirmed = await receiving.confirmInspection(worker, checked.id, { ...input(), expectedVersion: inspection.version, expectedPoVersion: order.version,
  destinations: [{ inspectionItemId: String(inspection.items[0]._id), locationId: String(receivingLocation._id) }] });
 const draftReceipt = await m.PurchaseReceipt.findById(confirmed.resultRefs.find(ref => ref.documentType === 'goods_receipts').documentId);
 order = await m.PurchaseOrder.findById(created.id);
 await purchaseReceipt.postReceipt(worker, draftReceipt._id, { ...input(), expectedVersion: draftReceipt.version, expectedPoVersion: order.version });
 const postedReceipt = await m.PurchaseReceipt.findById(draftReceipt._id);
 order = await m.PurchaseOrder.findById(created.id);
 await reversals.reverseReceipt(worker, postedReceipt._id, { ...input(), expectedVersion: postedReceipt.version, expectedPoVersion: order.version, reason: 'Recount' });

 const before = await m.PurchaseOrder.findById(created.id);
 const current = await m.GoodsInspection.findById(checked.id);
 const replaced = await correction.replaceInspection(worker, checked.id, { ...input(), expectedVersion: current.version, expectedPoVersion: before.version,
  arrivedAt: new Date().toISOString(), reason: 'Recount', lines: [line, { ...line, qualityCode: 'PENDING', ownershipDecision: 'CUSTODY' }] });
 const after = await m.PurchaseOrder.findById(created.id);
 assert.equal(after.version, before.version);
 assert.ok(after.updatedAt > before.updatedAt);
 await assert.rejects(po.closeRemainder(accountant, created.id, { ...input(), expectedVersion: before.version, reason: 'Short', lines: [{ poLineId: line.poLineId, qtyBase: '8' }] }), /phiếu kiểm nhận nháp/);

 const replacement = await m.GoodsInspection.findById(replaced.id);
 const result = await receiving.confirmInspection(worker, replaced.id, { ...input(), expectedVersion: replacement.version, expectedPoVersion: after.version,
  destinations: [{ inspectionItemId: String(replacement.items[0]._id), locationId: String(receivingLocation._id) }] });
 const refOf = type => result.resultRefs.find(ref => ref.documentType === type).documentId;
 const receipt = await m.PurchaseReceipt.findById(refOf('goods_receipts'));
 order = await m.PurchaseOrder.findById(created.id);
 await purchaseReceipt.postReceipt(worker, receipt._id, { ...input(), expectedVersion: receipt.version, expectedPoVersion: order.version });
 const held = await m.CustodyReceipt.findById(refOf('custody_receipts'));
 const bay = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'RV-HOLD', locationType: 'CUSTODY', usableLengthMm: '5000', usableWidthMm: '5000' });
 await custody.postCustodyReceipt(worker, held._id, { ...input(), expectedVersion: held.version, destinations: [{ lineId: String(held.items[0]._id), locationId: String(bay._id) }] });
 assert.equal((await m.PurchaseReceipt.findById(receipt._id)).workflowStatus, 'POSTED');
 assert.equal((await m.CustodyReceipt.findById(held._id)).workflowStatus, 'POSTED');
});

run('RR closing follows permissions, and a closed RR still reads as approved without exposing unreadable POs', async () => {
 const { item } = await cartonFixture('RV-CLOSE');
 const { request, order } = await approvedRequest(item, '8');
 const created = await order('4');
 await issueOrder(created.id);
 const permissions = await m.Permission.find({ code: { $in: ['replenishment_request:read', 'replenishment_request:approve'] } });
 const role = await m.Role.create({ code: 'RR_CLOSER', name: 'RR closer', permissionIds: permissions.map(row => row._id), isSystemRole: false });
 const saved = await m.User.create({ username: 'rr-closer', fullName: 'RR closer', passwordHash: 'test-only-unused', roleId: role._id, warehouseIds: [warehouse._id] });
 const closer = await m.User.findById(saved._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } });
 const detail = await rrService.getReplenishment(closer, String(request._id));
 assert.equal(detail.purchaseLineLinks[0].purchaseOrder.access, 'UNAVAILABLE');
 assert.equal((await rrService.getReplenishment(accountant, String(request._id))).purchaseLineLinks[0].purchaseOrder.access, 'READABLE');
 const current = await m.ReplenishmentRequest.findById(request._id);
 const closed = await rr.closeReplenishment(closer, String(request._id), { ...input(), expectedVersion: current.version, reason: 'Enough' });
 assert.equal(closed.workflowStatus, 'CLOSED');
 const approved = await rrService.listReplenishments(owner, { page: 1, limit: 100, approvalDecision: 'APPROVE', search: request.documentNo });
 assert.equal(approved.items[0]?.closedByUser?.id, String(closer._id));
});
