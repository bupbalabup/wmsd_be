import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { rackGeometry } from '../src/models/capacity.js';
import * as service from '../src/modules/return-workflows/native.service.js';
import { lookup } from '../src/modules/return-workflows/native.lookup.js';
import { detail } from '../src/modules/return-workflows/native.read.js';
import { requestReviewSchema } from '../src/modules/return-workflows/native.validation.js';
import { listReturnInspections } from '../src/modules/return-workflows/inspection-list.js';
import { buildReviewedDemo } from '../src/seeds/rebuild/data.js';
const enabled=process.env.RUN_RETURNS_NATIVE_TESTS==='1',id=()=>new mongoose.Types.ObjectId(),sid=v=>String(v._id??v),key=()=>String(id());
const stored={storageKey:'isolated-test/evidence',checksum:'a'.repeat(64),mediaType:'image/png',sizeBytes:100,originalName:'test.png'};
let users,warehouse,location,balance,receipt,batch,supplier,custody;
const input=()=>({idempotencyKey:key(),note:'Actual test facts'});
async function attachment(doc,user){return m.Attachment.create({...stored,ownerDocumentType:doc.constructor.collection.name,ownerDocumentId:doc._id,purpose:'RETURN_EVIDENCE',uploadedBy:user._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});}
test.before(async()=>{
 if(!enabled)return;await mongoose.connect(`mongodb://127.0.0.1:${process.env.RUN_HIEUDT_TESTS === '1' ? 27018 : 27017}/returns_test_${id()}?replicaSet=${process.env.RUN_HIEUDT_TESTS === '1' ? 'hieudt-test' : 'rs0'}`,{serverSelectionTimeoutMS:10000});
 const data=await buildReviewedDemo();for(const [name,Model]of m.models){await Model.createCollection();if(data[name]?.length)await Model.collection.insertMany(data[name]);await Model.createIndexes();}
 users={};for(const code of ['WAREHOUSE','ACCOUNTANT','OWNER']){const role=await m.Role.findOne({code});const u=await m.User.findOne({roleId:role._id});u.warehouseIds=(await m.Warehouse.find()).map(w=>w._id);await u.save();users[code]=await m.User.findById(u._id).populate('roleId');}
 warehouse=await m.Warehouse.findOne({code:'WH01'});if(!warehouse)warehouse=await m.Warehouse.findOne();
 location=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'RET-TEST',locationType:'STORAGE',isPickable:true,usableLengthMm:5000,usableWidthMm:5000});
 receipt=await m.PurchaseReceipt.findOne();batch=await m.ProductBatch.findById(receipt.items[0].lotId);
 const point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:location._id});balance=await m.InventoryBalance.create({holdingPointId:point._id,batchId:batch._id,qualityStatus:'GOOD',ownerType:'STORE',ownerId:null,quantityBase:'40',version:0,packagingPortions:[{packagingState:'SEALED',quantityBase:'40',sealedPackCount:40/batch.piecesPerCarton,packagingSnapshot:{packageUnit:'Hộp',baseUnitsPerPackage:String(batch.piecesPerCarton),outerLengthMm:batch.cartonLengthMm,outerWidthMm:batch.cartonWidthMm,outerHeightMm:batch.cartonHeightMm},createdBy:users.WAREHOUSE._id}]});
 supplier=await m.Supplier.findOne();
 custody=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'RET-custody',locationType:'CUSTODY',usableLengthMm:5000,usableWidthMm:5000});
});
test.after(async()=>{if(enabled){if(!/^returns_test_[a-f\d]{24}$/.test(mongoose.connection.name))throw new Error('Unsafe test DB');await mongoose.connection.dropDatabase();await mongoose.disconnect();}});

test('supplier returns respect remaining custody quantity after approval', { skip: !enabled }, async()=>{
 const s=await import('../src/modules/return-workflows/native.shared.js');
 let custodyReceipt;
 await s.transaction(async session=>{custodyReceipt=await s.envelope(m.CustodyReceipt,users.WAREHOUSE,{warehouseId:warehouse._id,ownerType:'SUPPLIER',ownerId:supplier._id,receivedAt:new Date(),receivedBy:users.WAREHOUSE._id},[s.copy(receipt.items[0],'4')],'DRAFT','Actual supplier custody');const posting=s.beginStock(custodyReceipt,users.WAREHOUSE,'TEST_CUSTODY',input());await s.postIn(custodyReceipt,custodyReceipt.items[0],users.WAREHOUSE,session,posting,{locationId:custody._id,qualityCode:'PENDING',ownerType:'SUPPLIER',ownerId:supplier._id});await s.savePosted(custodyReceipt,posting,users.WAREHOUSE,session);});
 const point=await m.StockHoldingPoint.findOne({locationId:custody._id}),sourceBalance=await m.InventoryBalance.findOne({holdingPointId:point._id,ownerType:'SUPPLIER',ownerId:supplier._id,batchId:batch._id});
 const payload={note:'Supplier custody test',warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(custodyReceipt.items[0]),balanceId:sourceBalance.id,qtyBase:'4'}]};
 const custodyCommands=await import('../src/modules/custody/custody.service.js');
 const decisionEvidence=await attachment(custodyReceipt,users.ACCOUNTANT);
 await custodyCommands.decideCustody(users.ACCOUNTANT,custodyReceipt.id,{operationKey:key(),expectedVersion:custodyReceipt.version,decision:'RETURN',reason:'Committed before supplier request',evidenceIds:[decisionEvidence.id],lines:[{custodyItemId:sid(custodyReceipt.items[0]),qtyBase:'2'}]});
 await assert.rejects(service.createSupplierReturn(users.WAREHOUSE,{...payload,idempotencyKey:key(),saveDraft:true}),/chưa cam kết|already claimed/);
 const sources=await lookup(users.WAREHOUSE,{kind:'sources',purpose:'supplier-returns',documentId:custodyReceipt.id,warehouseId:warehouse.id,supplierId:supplier.id,page:1,limit:10});
 assert.equal(sources.items.find(row=>String(row._id)===sid(custodyReceipt.items[0]))?.availableQty,'2');
 const result=await service.createSupplierReturn(users.WAREHOUSE,{...payload,idempotencyKey:key(),
  lines:[{...payload.lines[0],qtyBase:'2'}]});
 assert.equal((await m.SupplierReturn.findById(result.id)).workflowStatus,'PENDING_APPROVAL');
});

test('accounting stock return works from product approval through pick, pack and confirm', { skip: !enabled }, async()=>{
 const actualSupplier = receipt.header.supplierId || supplier._id;
 const payload = { ...input(), stockOrder:true, warehouseId:warehouse.id, supplierId:sid(actualSupplier),
  lines:[{ productId:sid(batch.productId), qtyBase:'4', unitReturnPrice:'1500' }] };
 await assert.rejects(service.createSupplierReturn(users.WAREHOUSE,payload),error=>error.statusCode===403);
 const created = await service.createSupplierReturn(users.ACCOUNTANT,{...payload,saveDraft:true});
 let doc = await m.SupplierReturn.findById(created.id).orFail();
 assert.equal(doc.items[0].lotId,undefined);
 assert.equal(doc.items[0].details.originLineId,undefined);
 const sourceBefore = Number((await m.InventoryBalance.findById(balance.id)).quantityBase);
 const command = (fields={}) => ({idempotencyKey:key(),expectedVersion:doc.version,...fields});
 const reload = async () => {doc=await m.SupplierReturn.findById(doc.id).orFail();};
 await service.changeReturnDraft(m.SupplierReturn,users.ACCOUNTANT,doc.id,
  {...payload,...command()},'submit');
 await reload();
 await service.reviewSupplierRequest(users.OWNER,doc.id,command({decision:'REVISE',reason:'Verify return price'}));
 await reload();
 assert.equal(doc.workflowStatus,'REVISION_REQUIRED');
 await service.changeReturnDraft(m.SupplierReturn,users.ACCOUNTANT,doc.id,
  {...payload,...command(),lines:[{...payload.lines[0],unitReturnPrice:'1600'}]},'submit');
 await reload();
 await service.reviewSupplierRequest(users.OWNER,doc.id,command({decision:'APPROVE'}));
 await reload();
 assert.equal(doc.workflowStatus,'READY');
 const warehouseAction=async(step,fields)=>{const result=await service.supplierStockAction(step,users.WAREHOUSE,doc.id,command(fields));await reload();return result;};
 await warehouseAction('issue',{});
 const pick = {lineId:sid(doc.items[0]),balanceId:balance.id,qtyBase:'4'};
 await assert.rejects(warehouseAction('pick',{lines:[{...pick,qtyBase:'5'}]}),/vượt đơn đã duyệt/);
 await warehouseAction('pick',{lines:[pick]});
 assert.equal(Number((await m.InventoryBalance.findById(balance.id)).quantityBase),sourceBefore);
 const staging=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'000-SR-STAGE',locationType:'STAGING'});
 await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'001-SR-STAGE',locationType:'STAGING'});
 await warehouseAction('pack',{});
 assert.equal(Number((await m.InventoryBalance.findById(balance.id)).quantityBase),sourceBefore-4);
 assert.equal(doc.workflowStatus,'PACKED');
 const postInput=command();
 await assert.rejects(service.supplierStockAction('post',users.ACCOUNTANT,doc.id,postInput),error=>error.statusCode===403);
 const posted=await service.supplierStockAction('post',users.WAREHOUSE,doc.id,postInput);
 await reload();
 const replay=await service.supplierStockAction('post',users.WAREHOUSE,doc.id,postInput);
 assert.equal(replay.replayed,true);
 assert.equal(replay.stockTransactionId,posted.stockTransactionId);
 assert.equal(doc.workflowStatus,'COMPLETED');
 const issue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':doc._id,workflowStatus:'POSTED'}).orFail();
 assert.equal(String(issue.items[0].qtyBase),'4');
 assert.equal(String(issue.header.stagingLocationId),staging.id);
 assert.ok(!issue.header.receivedByName);
 assert.equal(await m.StockTransaction.countDocuments({sourceId:issue._id,operation:'GI_SR'}),1);
 assert.equal(String((await m.InventoryBalance.findById(issue.items[0].stagedBalanceId)).quantityBase),'0');
 assert.equal(issue.acknowledgements?.length ?? 0,0);
});

test('supplier returns require whole owner approval before inspection and still enforce dispatch reversal rack fit', { skip: !enabled }, async()=>{
 const supplierPayload={inspectionRequired:true,note:'Store supplier return',warehouseId:sid(warehouse),supplierId:sid(supplier),lines:[{originLineId:sid(receipt.items[0]),balanceId:sid(balance),qtyBase:'5'}]};
 const supplierReturn=await service.createSupplierReturn(users.WAREHOUSE,{...supplierPayload,idempotencyKey:key(),saveDraft:true});
 let supplierDoc=await m.SupplierReturn.findById(supplierReturn.id);
 assert.equal(await m.StockReservation.countDocuments({'demandRef.documentId':supplierDoc._id}),0);
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,supplierDoc.id,{...supplierPayload,idempotencyKey:key(),expectedVersion:supplierDoc.version},'submit');
 supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 assert.equal(supplierDoc.workflowStatus,'PENDING_APPROVAL');
 const supplierEvidence=await attachment(supplierDoc,users.ACCOUNTANT);
 const evidenceIds=[sid(supplierEvidence)];
 const inspectInput=()=>({...input(),expectedVersion:supplierDoc.version,evidenceIds,lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'4',condition:'One sealed carton'}]});
 const agreementInput=()=>({...input(),expectedVersion:supplierDoc.version,evidenceIds,reference:'Demo supplier agreement',lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'5'}]});
 const review=(decision,reason)=>({idempotencyKey:key(),expectedVersion:supplierDoc.version,decision,reason});
 const waitQueue=async()=>listReturnInspections(users.WAREHOUSE,{flow:'STORE',status:'WAITING',search:supplierDoc.documentNo,page:1,limit:20});
 assert.equal((await waitQueue()).total,0);
 await assert.rejects(service.recordSupplierInspection(users.WAREHOUSE,supplierDoc.id,inspectInput()),error=>error.statusCode===422 || error.statusCode===400);
 await assert.rejects(service.supplierAgreement(users.ACCOUNTANT,supplierDoc.id,agreementInput()),error=>error.statusCode===422 || error.statusCode===400);
 await assert.rejects(service.reviewSupplierRequest(users.ACCOUNTANT,supplierDoc.id,review('APPROVE')),error=>error.statusCode===403);
 const staleApproval=review('APPROVE');
 assert.equal(requestReviewSchema.safeParse({params:{id:supplierDoc.id},body:{...staleApproval,lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'4'}]}}).success,false);
 await service.reviewSupplierRequest(users.OWNER,supplierDoc.id,review('REVISE','Clarify why this lot is being returned'));
 const reservations=await m.StockReservation.find({'demandRef.documentId':supplierDoc._id});
 assert.deepEqual(reservations.map(row=>String(row.releasedQty)),['5']);
 const revised=await detail(users.WAREHOUSE,'supplier-returns',supplierDoc.id);
 assert.equal(revised.canEditDraft,true);
 assert.equal(revised.requestReview.reason,'Clarify why this lot is being returned');
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,supplierDoc.id,{...supplierPayload,note:'Revised return reason',idempotencyKey:key(),expectedVersion:revised.version},'submit');
 supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 await assert.rejects(service.reviewSupplierRequest(users.OWNER,supplierDoc.id,staleApproval),error=>error.statusCode===409);
 await service.reviewSupplierRequest(users.OWNER,supplierDoc.id,review('APPROVE'));
 supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 const approval=await m.ApprovalHistory.findOne({subjectId:supplierDoc._id,decision:'APPROVE'});
 assert.deepEqual(approval.itemDecisions.map(row=>String(row.approvedQtyBase)),['5']);
 assert.equal(supplierDoc.workflowStatus,'AGREEMENT_PENDING');
 await service.supplierAgreement(users.ACCOUNTANT,supplierDoc.id,{...input(),expectedVersion:supplierDoc.version,evidenceIds:[sid(supplierEvidence)],reference:'Demo supplier agreement',lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'5'}]});supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 assert.equal((await waitQueue()).total,1);
 const storeBefore=Number((await m.InventoryBalance.findById(balance.id)).quantityBase);
 const inspectStore=async()=>{
  await service.recordSupplierInspection(users.WAREHOUSE,supplierDoc.id,{...input(),expectedVersion:supplierDoc.version,evidenceIds:[sid(supplierEvidence)],lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'4',condition:'One sealed carton'}]});
  supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 };
 const dispatchStore=async()=>{
  await service.dispatchSupplierReturn(users.WAREHOUSE,supplierDoc.id,{...input(),expectedVersion:supplierDoc.version,evidenceIds:[sid(supplierEvidence)],recipientName:'Supplier representative',lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'4'}]});
  supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 };
 await inspectStore();
 await dispatchStore();
 const mistakenIssue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':supplierDoc._id,workflowStatus:'POSTED'});
 const reverseDispatch={...input(),expectedVersion:supplierDoc.version,documentId:mistakenIssue.id,confirmedOnSite:true};
 const reservationFilter={'demandRef.documentId':supplierDoc._id,'demandRef.itemId':supplierDoc.items[0]._id,balanceId:balance._id};
 const product=await m.Product.findById(batch.productId).orFail();
 const thickness=Number(String(product.heightMm));
 const rack={code:'RET-TEST',level:1,bay:1,heightMm:String((storeBefore-4)*thickness),liftMm:'1'};
 await m.WarehouseLocation.updateOne({_id:location._id},{$set:{
  rack,usableLengthMm:product.lengthMm,usableWidthMm:product.widthMm,
 }});
 const slot=await m.WarehouseLocation.findById(location._id);
 for(const [name,fit] of [
  ['old approval',{measuredLoad:null,fitAcceptedFor:rackGeometry(slot)}],
  ['old measurement',{measuredLoad:{lengthMm:'1000',widthMm:'1000',heightMm:'100'},fitAcceptedFor:null}],
 ]){
  await m.InventoryBalance.updateOne({_id:balance._id},{$set:fit});
  await assert.rejects(service.reverseSupplierDispatch(users.WAREHOUSE,supplierDoc.id,reverseDispatch),/vượt dung lượng vị trí/,name);
  const unchanged=await m.InventoryBalance.findById(balance.id);
  assert.equal(String(unchanged.quantityBase),String(storeBefore-4));
  assert.equal(unchanged.fitAcceptedFor,fit.fitAcceptedFor);
  assert.equal(unchanged.measuredLoad?.heightMm?.toString(),fit.measuredLoad?.heightMm);
  assert.equal(String((await m.StockReservation.findOne(reservationFilter)).consumedQty),'4');
  assert.equal((await m.SupplierReturnIssue.findById(mistakenIssue.id)).workflowStatus,'POSTED');
  assert.equal(await m.StockTransaction.exists({reversedTransactionId:mistakenIssue.stockTransactionId}),null);
 }
 await m.WarehouseLocation.updateOne({_id:location._id},{$set:{'rack.heightMm':String(storeBefore*thickness)}});
 await service.reverseSupplierDispatch(users.WAREHOUSE,supplierDoc.id,reverseDispatch);
 assert.equal(String((await m.StockReservation.findOne(reservationFilter)).consumedQty),'0');
 const restored=await m.InventoryBalance.findById(balance.id);
 assert.equal(String(restored.quantityBase),String(storeBefore));
 assert.equal(restored.fitAcceptedFor,null);
 assert.equal(restored.measuredLoad,null);
});
