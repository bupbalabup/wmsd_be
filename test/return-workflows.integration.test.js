import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { rackGeometry } from '../src/models/capacity.js';
import * as service from '../src/modules/return-workflows/native.service.js';
import * as reads from '../src/modules/return-workflows/native.read.js';
import * as issues from '../src/modules/goods-issues/goods-issue.service.js';
import * as salesExecution from '../src/modules/sales-orders/sales-execution.service.js';
import { lookup } from '../src/modules/return-workflows/native.lookup.js';
import { listReturnInspections } from '../src/modules/return-workflows/inspection-list.js';
import { processNotificationEvent } from '../src/modules/notifications/worker.js';
import { buildReviewedDemo } from '../src/seeds/rebuild/data.js';
import { PERMISSION_CATALOGUE, ROLE_PERMISSIONS } from '../src/seeds/data/permissions.data.js';
const enabled=process.env.RUN_RETURNS_NATIVE_TESTS==='1',id=()=>new mongoose.Types.ObjectId(),sid=v=>String(v._id??v),key=()=>String(id());
const stored={storageKey:'isolated-test/evidence',checksum:'a'.repeat(64),mediaType:'image/png',sizeBytes:100,originalName:'test.png'};
let users,warehouse,location,balance,receipt,batch,supplier,customer,receiving,custody,quarantine;
const input=()=>({idempotencyKey:key(),note:'Actual test facts'});
async function attachment(doc,user){return m.Attachment.create({...stored,ownerDocumentType:doc.constructor.collection.name,ownerDocumentId:doc._id,purpose:'RETURN_EVIDENCE',uploadedBy:user._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'});}
async function asPreBatchCustody(doc) {
 doc.header.intakeMode=undefined;
 doc.header.arrivalMode=undefined;
 return doc.save();
}
async function legacyHistoricalSource(qtyBase, customerName) {
 const verifier=users.ACCOUNTANT;
 const external=new m.ExternalReference({
  sourceSystem:'LEGACY-DELIVERY',referenceKind:'HISTORICAL_DELIVERY',referenceNo:key(),referenceDate:new Date(),
  correlationId:key(),customerId:customer._id,customerName,warehouseId:warehouse._id,status:'VERIFIED',verifiedBy:verifier._id,verifiedAt:new Date(),
  items:[{lineKey:'1',productId:batch.productId,lotId:batch._id,eligibleQty:qtyBase,enteredUnit:'PIECE',baseUnitSnapshot:receipt.items[0].baseUnitSnapshot,baseUnitsPerUnit:'1'}],
 });
 await reads.attachStored(external,stored,verifier);
 return external.save();
}

test.before(async()=>{
 if(!enabled)return;await mongoose.connect(`mongodb://127.0.0.1:${process.env.RUN_HIEUDT_TESTS === '1' ? 27018 : 27017}/returns_test_${id()}?replicaSet=${process.env.RUN_HIEUDT_TESTS === '1' ? 'hieudt-test' : 'rs0'}`,{serverSelectionTimeoutMS:10000});
 const data=await buildReviewedDemo();for(const [name,Model]of m.models){await Model.createCollection();if(data[name]?.length)await Model.collection.insertMany(data[name]);await Model.createIndexes();}
 users={};for(const code of ['OWNER','WAREHOUSE','SALES','ACCOUNTANT']){const role=await m.Role.findOne({code});const u=await m.User.findOne({roleId:role._id});u.warehouseIds=(await m.Warehouse.find()).map(w=>w._id);await u.save();users[code]=await m.User.findById(u._id).populate({path:'roleId',populate:{path:'permissionIds'}});}
 warehouse=await m.Warehouse.findOne({code:'WH01'});if(!warehouse)warehouse=await m.Warehouse.findOne();
 location=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'RET-TEST',locationType:'STORAGE',isPickable:true,usableLengthMm:5000,usableWidthMm:5000});
 receipt=await m.PurchaseReceipt.findOne();batch=await m.ProductBatch.findById(receipt.items[0].lotId);const product=await m.Product.findById(batch.productId);
 const point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:location._id});balance=await m.InventoryBalance.create({holdingPointId:point._id,batchId:batch._id,qualityStatus:'GOOD',ownerType:'STORE',ownerId:null,quantityBase:'40',version:0,packagingPortions:[{packagingState:'SEALED',quantityBase:'40',sealedPackCount:40/batch.piecesPerCarton,packagingSnapshot:{packageUnit:'BOX',baseUnitsPerPackage:String(batch.piecesPerCarton),outerLengthMm:batch.cartonLengthMm,outerWidthMm:batch.cartonWidthMm,outerHeightMm:batch.cartonHeightMm},createdBy:users.WAREHOUSE._id}]});
 supplier=await m.Supplier.findOne();customer=await m.Customer.findOne();
 for(const [name,kind]of [['receiving','RECEIVING'],['custody','CUSTODY'],['quarantine','QUARANTINE']]){const loc=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:`RET-${name}`,locationType:kind,usableLengthMm:5000,usableWidthMm:5000});if(name==='receiving')receiving=loc;if(name==='custody')custody=loc;if(name==='quarantine')quarantine=loc;}
});
test.after(async()=>{if(enabled){if(!/^returns_test_[a-f\d]{24}$/.test(mongoose.connection.name))throw new Error('Unsafe test DB');await mongoose.connection.dropDatabase();await mongoose.disconnect();}});
const run=(name,fn)=>test(name,{skip:!enabled},fn);
for(const ending of ['normal','mixed','close','supplier-damage','receipt reversed']){
 const close=ending==='close';
 const supplierDamage=ending==='supplier-damage';
 run(`customer receives 6 then handles the remaining 4 (${ending})`,async()=>{
  const external=await legacyHistoricalSource('10','Khách trả nhiều đợt');
  const created=await service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,
   lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'10',reason:'Trả nhiều đợt'}]});
  const load=()=>m.CustomerReturn.findById(created.id);
  let doc=await load();
  assert.equal(doc.header.arrivalMode,'MULTIPLE');
  const photo=await attachment(doc,users.WAREHOUSE);
  const checkEvidence=ending==='normal' ? {} : {evidenceIds:[photo.id]};
  const incoming=(line,quantity,damageCause='NONE')=>({returnLineId:sid(line),qtyReceived:quantity,
   packagingCondition:'LOOSE',qualityCode:damageCause==='NONE'?'GOOD':'DAMAGED',assessmentReason:'Đã đối chiếu tình trạng'});
  const inspect=async(lines,saveDraft=false)=>service.inspectCustomerReturn(users.WAREHOUSE,doc.id,
   {...input(),expectedVersion:doc.version,...checkEvidence,lines,...(saveDraft&&{saveDraft:true})});
  const shortClose=actor=>service.shortCloseCustomerReturn(actor,doc.id,{...input(),expectedVersion:doc.version});
  const post=async()=>{
   const view=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);
   await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,
    ...checkEvidence,lines:view.receivableLines.map(line=>({lineId:line.lineId,qtyBase:line.remainingQtyBase,locationId:receiving.id,qualityCode:'GOOD'}))});
   doc=await load();
  };
  const firstArrival=supplierDamage?[incoming(doc.items[0],'5'),incoming(doc.items[0],'1','SUPPLIER')]:[incoming(doc.items[0],'6')];
  await inspect(firstArrival,true);
  doc=await load();
  await assert.rejects(shortClose(users.SALES),{statusCode:400});
  await inspect(firstArrival);
  doc=await load();
  assert.equal(doc.workflowStatus,'ACCEPTED');
  await assert.rejects(shortClose(users.SALES),{statusCode:400});
  if(supplierDamage){
   const draft=await m.CustomerReturnReceipt.findOne({'header.returnId':doc._id,workflowStatus:'DRAFT'});
   assert.deepEqual(draft.items.map(line=>[String(line.qtyBase),line.qualityCode]),[['5','GOOD']]);
   const refused=doc.inspections.at(-1);
   assert.equal(refused.portions[0].eligibilityStatus,'INELIGIBLE');
   assert.equal(refused.portions[0].qualityCode,'DAMAGED');
   assert.equal(refused.portions[0].installationStatus,undefined);
   await assert.rejects(service.saveCustomerPostingDraft(users.WAREHOUSE,doc.id,{
    ...input(),expectedVersion:doc.version,lines:[{lineId:sid(refused.returnLineId),qtyBase:'1',qualityCode:'DAMAGED',locationId:quarantine.id}],
   }),{statusCode:400});
   await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,
    evidenceIds:[photo.id],recipientName:'Khách nhận lại',lines:[{lineId:sid(refused.returnLineId),qtyBase:'1'}]},true);
   doc=await load();
   assert.equal(doc.workflowStatus,'PARTIAL');
  }
  await post();
  assert.equal(doc.workflowStatus,'OPEN');
  if(ending==='receipt reversed'){
   const originalInspection=sid(doc.inspections[0]);
   const posted=await m.CustomerReturnReceipt.findOne({'header.returnId':doc._id,workflowStatus:'POSTED'});
   assert.deepEqual(posted.items.map(line=>[sid(line.inspectionId),String(line.qtyBase)]),[[originalInspection,'6']]);
   await service.reverseCustomerReceipt(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,documentId:posted.id});
   doc=await load();
   assert.equal((await m.CustomerReturnReceipt.findById(posted.id)).workflowStatus,'REVERSED');
   assert.equal(doc.inspections.length,1);
   const reversedView=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);
   const [unarrivedLineId]=reversedView.arrivalLineIds;
   assert.deepEqual(reversedView.arrivalLineIds.map(lineId=>String(doc.items.id(lineId).qtyBase)),['4']);
   assert.deepEqual(reversedView.receivableLines.map(line=>[sid(line.lineId),line.remainingQtyBase]),[[sid(doc.inspections[0].returnLineId),'6']]);
   await assert.rejects(inspect([incoming(doc.items.id(unarrivedLineId),'6')]),{statusCode:400});
   assert.equal((await inspectionQueue(doc,'CUSTOMER','WAITING')).total,0);
   const queue=await inspectionQueue(doc,'CUSTOMER','CONFIRMED');
   await post();
   assert.equal(doc.workflowStatus,'OPEN');
   assert.deepEqual(doc.inspections.map(sid),[originalInspection]);
   const reposted=await m.CustomerReturnReceipt.findOne({'header.returnId':doc._id,workflowStatus:'POSTED'});
   assert.deepEqual(reposted.items.map(line=>[sid(line.inspectionId),String(line.qtyBase)]),[[originalInspection,'6']]);
   assert.equal((await inspectionQueue(doc,'CUSTOMER','WAITING')).total,1);
   assert.equal((await inspectionQueue(doc,'CUSTOMER','CONFIRMED')).items[0]?.nextAction,undefined);
   assert.equal(queue.items[0]?.inspectionId,originalInspection);
   assert.equal(queue.items[0]?.nextAction,'REVIEW_REVERSED_RECEIPT');
  }
  const view=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);
  const remainder=doc.items.id(view.arrivalLineIds[0]);
  assert.equal(String(remainder.qtyBase),'4');
  await assert.rejects(shortClose(users.WAREHOUSE),{statusCode:403});
  if(close){
   await shortClose(users.SALES);
   doc=await load();
   assert.equal(String(doc.shortClosure.lines[0].qtyBase),'4');
   const claim=await m.ReturnQuantityClaim.findOne({requestLineId:remainder._id});
   assert.equal(claim.events.at(-1).kind,'RELEASED');
  }else{
   await assert.rejects(inspect([incoming(remainder,'3'),incoming(remainder,'2')]),{statusCode:400});
   await inspect(ending==='mixed'?[incoming(remainder,'3'),incoming(remainder,'1','CUSTOMER')]:[incoming(remainder,'4')]);
   doc=await load();
   const draft=await m.CustomerReturnReceipt.findOne({'header.returnId':doc._id,workflowStatus:'DRAFT'});
   assert.deepEqual(draft.items.map(line=>[String(line.qtyBase),line.qualityCode]),[[ending==='mixed'?'3':'4','GOOD']]);
   if(ending==='mixed')await assert.rejects(service.saveCustomerPostingDraft(users.WAREHOUSE,doc.id,{
    ...input(),expectedVersion:doc.version,lines:[{lineId:sid(doc.inspections.at(-1).returnLineId),qtyBase:'1',qualityCode:'DAMAGED',locationId:quarantine.id}],
   }),{statusCode:400});
   await post();
   if(ending==='mixed'){
    const refused=doc.inspections.at(-1);
    assert.equal(doc.workflowStatus,'PARTIAL');
    await assert.rejects(shortClose(users.SALES),{statusCode:400});
    await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,
     evidenceIds:[photo.id],recipientName:'Khách nhận lại',lines:[{lineId:sid(refused.returnLineId),qtyBase:'1'}]},true);
    doc=await load();
    assert.equal(String(doc.handbacks[0].quantityBase),'1');
   }
  }
  assert.equal(doc.workflowStatus,'COMPLETED');
  assert.equal(await m.CustomerReturnReceipt.countDocuments({'header.returnId':doc._id,workflowStatus:'POSTED'}),close?1:2);
 });
}
for(const existing of [false,true]){
 run(existing?'Warehouse can hand back an old pending customer exception':'Warehouse refuses an arrival containing only damaged customer goods',async()=>{
  const external=await legacyHistoricalSource('10','Khách trả gạch hỏng');
  const created=await service.createCustomerReturn(users.SALES,{...input(),arrivalMode:'MULTIPLE',warehouseId:warehouse.id,
   lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'10',reason:'Khách trả gạch'}]});
  let doc=await m.CustomerReturn.findById(created.id);
  const photo=await attachment(doc,users.WAREHOUSE);
  await service.inspectCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[photo.id],
   lines:[{returnLineId:sid(doc.items[0]),qtyReceived:'6',packagingCondition:'LOOSE',installationStatus:'UNUSED',
    damageCause:'SUPPLIER',deadlineStatus:'WITHIN',deadlineReference:'Còn thời hạn',assessmentReason:'Gạch nứt'}]});
  doc=await m.CustomerReturn.findById(doc.id);
  const lineId=sid(doc.inspections.at(-1).returnLineId);
  if(existing){
   await m.CustomerReturn.updateOne({_id:doc._id},{$set:{workflowStatus:'INSPECTED',arrivalExceptionPending:true}});
   doc=await m.CustomerReturn.findById(doc.id);
  }else{
   assert.equal(doc.workflowStatus,'REJECTED');
   assert.ok(!doc.arrivalExceptionPending);
  }
  const decision={idempotencyKey:key(),reason:'Attempted exception',expectedVersion:doc.version,decision:'APPROVE',lines:[{lineId,qtyBase:'6'}]};
  await returnCommandThroughApi('OWNER',`customer-returns/${doc.documentNo}/exception-decision`,decision,404);
  const before=await m.StockTransaction.countDocuments();
  await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[photo.id],
   recipientName:'Khách nhận lại',lines:[{lineId,qtyBase:'6'}]},true);
  doc=await m.CustomerReturn.findById(doc.id);
  assert.ok(!doc.arrivalExceptionPending);
  assert.equal(doc.workflowStatus,'OPEN');
  assert.equal(await m.StockTransaction.countDocuments(),before);
  assert.equal(await m.CustomerReturnReceipt.countDocuments({'header.returnId':doc._id}),0);
  await service.shortCloseCustomerReturn(users.SALES,doc.id,{...input(),expectedVersion:doc.version});
  doc=await m.CustomerReturn.findById(doc.id);
  assert.equal(String(doc.shortClosure.lines[0].qtyBase),'4');
 });
}
const inspectionQueue = (doc, flow, status) => listReturnInspections(users.WAREHOUSE, {
 page: 1, limit: 1, warehouseId: warehouse.id, search: doc.documentNo, flow, status,
});
async function returnCommandThroughApi(role, path, body, expectedStatus=200){
 process.env.JWT_SECRET='isolated-returns-http-secret';
 const {default:app}=await import('../src/app.js');
 const {default:jwt}=await import('jsonwebtoken');
 const {once}=await import('node:events');
 const server=app.listen(0,'127.0.0.1');
 await once(server,'listening');
 try{
  const resource=await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`,{
   method:body?'POST':'GET',
   headers:{Authorization:'Bearer '+jwt.sign({userId:users[role].id},process.env.JWT_SECRET),'Content-Type':'application/json'},
   ...(body&&{body:JSON.stringify(body)}),
  });
  const result=await resource.json();
  assert.equal(resource.status,expectedStatus,JSON.stringify(result));
  return result.data;
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
}

for(const postFirst of [false,true]){
 run('customer corrects the same arrival from 5 to 6 ('+(postFirst?'posted':'draft')+')',async()=>{
  const external=await legacyHistoricalSource('10','Khách sửa kết quả kiểm');
  const created=await service.createCustomerReturn(users.SALES,{...input(),arrivalMode:'MULTIPLE',warehouseId:warehouse.id,
   lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'10',reason:'Trả hàng'}]});
  const load=()=>m.CustomerReturn.findById(created.id);
  let doc=await load();
  const photo=await attachment(doc,users.WAREHOUSE);
  const inspect=(line,qtyReceived)=>service.inspectCustomerReturn(users.WAREHOUSE,doc.id,{
   ...input(),expectedVersion:doc.version,evidenceIds:[photo.id],lines:[{returnLineId:sid(line),qtyReceived,
    packagingCondition:'LOOSE',installationStatus:'UNUSED',damageCause:'NONE',deadlineStatus:'WITHIN',
    deadlineReference:'Trong hạn',assessmentReason:'Số lượng thực tế'}]});
  const post=async()=>{
   const view=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);
   return service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[photo.id],
    lines:view.receivableLines.map(line=>({lineId:line.lineId,qtyBase:line.remainingQtyBase,locationId:receiving.id,qualityCode:'GOOD'}))});
  };
  await inspect(doc.items[0],'5');
  doc=await load();
  const receivingBalance = async()=>{
   const holdingPoint=await m.StockHoldingPoint.findOne({locationId:receiving._id});
   const balances=await m.InventoryBalance.find({holdingPointId:holdingPoint?._id,batchId:batch._id,ownerType:'STORE',qualityStatus:'GOOD'});
   return balances.reduce((total,row)=>total+Number(String(row.quantityBase)),0);
  };
  const stockBefore=await receivingBalance();
  const original=doc.inspections.at(-1);
  const firstReceipt=await m.CustomerReturnReceipt.findOne({'header.returnId':doc._id,workflowStatus:'DRAFT'});
  const correct=(actor=users.WAREHOUSE)=>service.replaceCustomerInspection(actor,doc.id,{
   ...input(),expectedVersion:doc.version,inspectionVersion:original.returnVersion});
  await assert.rejects(correct(),{statusCode:400});
  if(postFirst){
   await post();
   doc=await load();
   await assert.rejects(correct(),{statusCode:400});
   await service.reverseCustomerReceipt(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,documentId:firstReceipt.id,evidenceIds:[photo.id]});
  }else{
   await service.cancelReturnPostingDraft(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,documentId:firstReceipt.id});
  }
  doc=await load();
  await assert.rejects(correct(users.SALES),{statusCode:403});
  await assert.rejects(service.replaceCustomerInspection(users.WAREHOUSE,doc.id,{
   ...input(),expectedVersion:doc.version,inspectionVersion:original.returnVersion+1}),{statusCode:400});
  const replacement={...input(),expectedVersion:doc.version,inspectionVersion:original.returnVersion};
  const path='customer-returns/'+encodeURIComponent(doc.id)+'/inspection/replace';
  await returnCommandThroughApi('WAREHOUSE',path,replacement);
  assert.equal((await returnCommandThroughApi('WAREHOUSE',path,replacement)).replayed,true);
  doc=await load();
  assert.equal(doc.workflowStatus,'OPEN');
  const replacementRow=(await inspectionQueue(doc,'CUSTOMER','WAITING')).items[0];
  assert.equal(replacementRow?.nextAction,'REPLACE_INSPECTION');
  assert.equal(replacementRow?.sequence,1);
  await assert.rejects(service.shortCloseCustomerReturn(users.SALES,doc.id,{...input(),expectedVersion:doc.version}),{statusCode:400});
  const next=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);
  assert.equal(next.arrivalLineIds.length,1);
  const restored=doc.items.id(next.arrivalLineIds[0]);
  assert.equal(String(restored.qtyBase),'10');
  await assert.rejects(inspect(restored,'11'),{statusCode:400});
  await inspect(restored,'6');
  doc=await load();
  assert.equal(doc.inspections.at(-1).replacesReturnVersion,original.returnVersion);
  const result=await post();
  doc=await load();
  assert.equal(doc.workflowStatus,'OPEN');
  const progress=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);
  assert.equal(progress.items.reduce((sum,row)=>sum+Number(row.progress.received),0),6);
  assert.equal(progress.items.reduce((sum,row)=>sum+Number(row.progress.awaitingArrival),0),4);
  assert.equal(await m.StockTransaction.countDocuments({sourceId:result.resultRefs[0].documentId}),1);
  assert.equal(await receivingBalance(),stockBefore+6);
  const queue=await listReturnInspections(users.WAREHOUSE,{page:1,limit:25,flow:'CUSTOMER',search:doc.documentNo});
  assert.ok(queue.items.some(row=>row.sequence===1&&row.status==='CANCELLED'));
  assert.ok(queue.items.some(row=>row.sequence===1&&row.status==='CONFIRMED'));
  assert.ok(queue.items.some(row=>row.sequence===2&&row.status==='WAITING'));
 });
}
run('defect proposal, independent review, partial execution, replay and scope',async()=>{
 const body={...input(),warehouseId:sid(warehouse),balanceId:sid(balance),quantity:'8',sourceKind:'MANUAL',reason:'Cracked tiles',disposition:{outcome:'SCRAP',quantity:'8',reason:'Unsafe'}};
 const created=await service.createDefect(users.WAREHOUSE,body,stored);assert.equal((await service.createDefect(users.WAREHOUSE,body,stored)).id,created.id);
 let doc=await m.DefectReport.findById(created.id);await assert.rejects(service.decideDefect(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,decision:'APPROVE',reason:'Review'}));
 await service.decideDefect(users.OWNER,doc.id,{...input(),expectedVersion:doc.version,decision:'APPROVE',reason:'Review'});doc=await m.DefectReport.findById(doc.id);
 const evidence=await attachment(doc,users.WAREHOUSE),execution={...input(),expectedVersion:doc.version,evidenceIds:[evidence.id],lines:[{lineId:sid(doc.resolutionPlans[0].items[0]),qtyBase:'4'}]};
 await service.executeDefect(users.WAREHOUSE,doc.id,execution);await service.executeDefect(users.WAREHOUSE,doc.id,execution);assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase),'36');
 doc=await m.DefectReport.findById(doc.id);await service.executeDefect(users.WAREHOUSE,doc.id,{...execution,...input(),expectedVersion:doc.version});assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase),'32');
 assert.equal((await m.DefectReport.findById(doc.id)).workflowStatus,'CLOSED');
 const outsider={...users.WAREHOUSE.toObject(),warehouseIds:[]};await assert.rejects(reads.detail(outsider,'defects',doc.id));
});
run('supplier proposal, agreement, dispatch, acknowledgement and close do not double-post',async()=>{
 const body={...input(),warehouseId:sid(warehouse),supplierId:sid(supplier),lines:[{originLineId:sid(receipt.items[0]),balanceId:sid(balance),qtyBase:'4'}]};
 const draftResult=await service.createSupplierReturn(users.WAREHOUSE,{...body,idempotencyKey:key(),saveDraft:true});
 const draft=await m.SupplierReturn.findById(draftResult.id);
 const review=await service.reviewReturnDraft(m.SupplierReturn,users.WAREHOUSE,draft.id);
 assert.equal(review[0].lineId,sid(draft.items[0]));
 assert.equal(review[0].physical,'32');
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,draft.id,{...body,idempotencyKey:key(),expectedVersion:draft.version},'submit');
 const withdrawal={...input(),expectedVersion:draft.version+1};
 await service.withdrawReturn(m.SupplierReturn,users.WAREHOUSE,draft.id,withdrawal);
 assert.equal((await service.withdrawReturn(m.SupplierReturn,users.WAREHOUSE,draft.id,withdrawal)).replayed,true);
 assert.equal((await m.SupplierReturn.findById(draft.id)).workflowStatus,'CANCELLED');
 assert.equal(String((await m.StockReservation.findOne({'demandRef.documentId':draft.id})).releasedQty),'4');
 const created=await service.createSupplierReturn(users.WAREHOUSE,body);let doc=await m.SupplierReturn.findById(created.id);const ev=await attachment(doc,users.ACCOUNTANT);
 assert.equal((await reads.detail(users.WAREHOUSE,'supplier-returns',doc.id)).counterpartyName,supplier.name);
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],reference:'Supplier confirmed four',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]});doc=await m.SupplierReturn.findById(doc.id);
 const presentation=await reads.detail(users.WAREHOUSE,'supplier-returns',doc.id);
 assert.deepEqual(presentation.sourceDocuments,[{id:receipt.id,documentNo:receipt.documentNo,kind:'PURCHASE'}]);
 assert.equal(presentation.agreements[0].verifiedByName,users.ACCOUNTANT.fullName);
 await assert.rejects(service.withdrawReturn(m.SupplierReturn,users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version}),{statusCode:400});
 const stockBeforeDispatch=Number((await m.InventoryBalance.findById(balance._id)).quantityBase);
 const dispatch={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Actual carrier',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]};await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,dispatch);await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,dispatch);
 assert.equal(Number((await m.InventoryBalance.findById(balance._id)).quantityBase),stockBeforeDispatch-4);doc=await m.SupplierReturn.findById(doc.id);const issue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':doc._id});
 await service.acknowledgeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(issue.items[0]),qtyBase:'4',outcome:'ACCEPTED'}]});doc=await m.SupplierReturn.findById(doc.id);
 await service.closeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version});assert.equal((await m.SupplierReturn.findById(doc.id)).workflowStatus,'COMPLETED');assert.equal(Number((await m.InventoryBalance.findById(balance._id)).quantityBase),stockBeforeDispatch-4);
 while(await processNotificationEvent(new Date(0))){}
 const notices=await m.Notification.find({sourceType:'supplier_returns',sourceId:doc._id,recipientId:users.WAREHOUSE._id});
 assert.equal(notices.filter(notice=>notice.type==='ACK_SR').length,1);
 assert.equal(notices.filter(notice=>notice.type==='CLOSE_SR').length,1);
});
run('standalone sale 8, customer return 4 and supplier return 4 use separate lots',async()=>{
 const product=await m.Product.findById(batch.productId);
 const saleBatch=await m.ProductBatch.create({productId:product._id,manufacturerLot:'DEMO-SALE-LOT',identificationStatus:'VERIFIED',piecesPerCarton:4,cartonLengthMm:'620',cartonWidthMm:'620',cartonHeightMm:'50'});
 const saleStorage=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'DEMO-SALE-STORAGE',locationType:'STORAGE',isPickable:true,usableLengthMm:5000,usableWidthMm:5000});
 const saleStaging=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'DEMO-SALE-STAGING',locationType:'STAGING',usableLengthMm:5000,usableWidthMm:5000});
 const salePoint=await m.StockHoldingPoint.create({type:'LOCATION',locationId:saleStorage._id});
 const saleBalance=await m.InventoryBalance.create({holdingPointId:salePoint._id,batchId:saleBatch._id,qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'8',version:0,packagingPortions:[{packagingState:'SEALED',quantityBase:'8',sealedPackCount:2,packagingSnapshot:{packageUnit:'BOX',baseUnitsPerPackage:'4',outerLengthMm:'620',outerWidthMm:'620',outerHeightMm:'50'},createdBy:users.WAREHOUSE._id}]});
 const stockTotal=async batchId=>(await m.InventoryBalance.find({batchId,ownerType:'STORE'})).reduce((total,row)=>total+Number(String(row.quantityBase)),0);
 const beforeSale=await stockTotal(saleBatch._id);
 const created=await issues.createIssue(users.WAREHOUSE,{...input(),expectedVersion:1,issueKind:'SALE',warehouseId:sid(warehouse),referenceNo:'SO-001',customerName:'Demo customer',customerPhone:'0900000000',lines:[{productId:sid(product),qtyBase:'8'}]});
 let sale=await m.SalesGoodsIssue.findById(created.id);assert.equal(sale.workflowStatus,'DRAFT');assert.equal(await stockTotal(saleBatch._id),beforeSale);
 const picking=await issues.createIssuePicking(users.WAREHOUSE,sale.id,{...input(),expectedVersion:sale.version,allocations:[{lineId:sid(sale.items[0]),sourceBalanceId:sid(saleBalance),qtyBase:'8',locationId:sid(saleStaging)}]});
 let task=await m.TransferOrder.findById(picking.id);await salesExecution.confirmPicking(users.WAREHOUSE,task.id,{...input(),expectedVersion:task.version,lines:task.items.map(item=>({lineId:sid(item),qtyBase:'8'}))});
 sale=await m.SalesGoodsIssue.findById(sale.id);assert.equal(sale.workflowStatus,'PICKED');await issues.postIssue(users.WAREHOUSE,sale.id,{...input(),expectedVersion:sale.version,recipientName:'Demo carrier'});
 sale=await m.SalesGoodsIssue.findById(sale.id);assert.equal(sale.workflowStatus,'POSTED');assert.equal(await stockTotal(saleBatch._id),beforeSale-8);
 const source=await lookup(users.SALES,{kind:'sources',purpose:'customer-returns',warehouseId:sid(warehouse),search:'SO-001',page:1,limit:10});
 const sourceRow=source.items.find(row=>row.documentId===sid(sale));assert.equal(sourceRow?.availableQty,'8');assert.equal(sourceRow?.referenceNo,'SO-001');assert.equal(sourceRow?.sourceLots?.[0]?.manufacturerLot,'DEMO-SALE-LOT');
 const customerPayload={warehouseId:sid(warehouse),lines:[{salesIssueLineId:sid(sale.items[0]),qtyBase:'4',reason:'Customer returned one carton'}]};
 const withdrawn=await service.createCustomerReturn(users.SALES,{...customerPayload,idempotencyKey:key()});
 const withdrawable=await m.CustomerReturn.findById(withdrawn.id);
 await service.withdrawReturn(m.CustomerReturn,users.SALES,withdrawn.id,{...input(),expectedVersion:withdrawable.version});
 assert.equal((await m.CustomerReturn.findById(withdrawn.id)).workflowStatus,'CANCELLED');
 assert.equal((await m.ReturnQuantityClaim.findOne({requestLineId:withdrawable.items[0]._id})).events[0].kind,'RELEASED');
 const returned=await service.createCustomerReturn(users.SALES,{...customerPayload,idempotencyKey:key(),saveDraft:true});
 const draft=await m.CustomerReturn.findById(returned.id);
 assert.equal(draft.workflowStatus,'DRAFT');
 assert.equal((await service.reviewReturnDraft(m.CustomerReturn,users.SALES,draft.id))[0].available,'8');
 assert.equal(await m.ReturnQuantityClaim.countDocuments({requestLineId:draft.items[0]._id}),0);
 await service.changeReturnDraft(m.CustomerReturn,users.SALES,draft.id,{...customerPayload,idempotencyKey:key(),expectedVersion:draft.version},'edit');
 await service.changeReturnDraft(m.CustomerReturn,users.SALES,draft.id,{...customerPayload,idempotencyKey:key(),expectedVersion:draft.version+1},'submit');
 let customerReturn=await m.CustomerReturn.findById(returned.id);const evidence=await attachment(customerReturn,users.WAREHOUSE);
 assert.equal((await inspectionQueue(customerReturn, 'CUSTOMER', 'WAITING')).items[0]?.editMode, 'inspect');
 const check={evidenceIds:[sid(evidence)],lines:[{returnLineId:sid(customerReturn.items[0]),qtyReceived:'4',packagingCondition:'SEALED',installationStatus:'UNUSED',damageCause:'NONE',deadlineStatus:'WITHIN',deadlineReference:'Demo policy',assessmentReason:'One returned carton'}]};
 await service.inspectCustomerReturn(users.WAREHOUSE,customerReturn.id,{...input(),...check,expectedVersion:customerReturn.version,saveDraft:true});
 customerReturn=await m.CustomerReturn.findById(customerReturn.id);
 assert.equal(customerReturn.workflowStatus,'OPEN');
 assert.equal(customerReturn.inspections.length,0);
 assert.equal(customerReturn.pendingInspection.lines[0].qtyReceived,'4');
 assert.equal((await inspectionQueue(customerReturn, 'CUSTOMER', 'DRAFT')).items[0]?.status, 'DRAFT');
 await service.inspectCustomerReturn(users.WAREHOUSE,customerReturn.id,{...input(),...check,expectedVersion:customerReturn.version});
 customerReturn=await m.CustomerReturn.findById(customerReturn.id);
 assert.equal(customerReturn.workflowStatus,'ACCEPTED');
 await returnCommandThroughApi('SALES',`customer-returns/${customerReturn.id}/decision`,{
  idempotencyKey:key(),expectedVersion:customerReturn.version,decision:'APPROVE',reason:'Manual decision is retired for new returns',
 },404);
 const receiptQuery={'header.returnId':customerReturn._id};
 const confirmed = await returnCommandThroughApi('WAREHOUSE', `return-workflows/inspections?flow=CUSTOMER&status=CONFIRMED&limit=1&search=${encodeURIComponent(customerReturn.documentNo)}`);
 assert.equal(confirmed[0]?.inspectionId, sid(customerReturn.inspections[0]));
 await assert.rejects(listReturnInspections(users.SALES, { page: 1, limit: 10 }), { statusCode: 403 });
 await assert.rejects(listReturnInspections({ ...users.WAREHOUSE.toObject(), warehouseIds: [] }, {
  page: 1, limit: 10, warehouseId: warehouse.id,
 }), { statusCode: 403 });
 const receiptDraft=await m.CustomerReturnReceipt.findOne({...receiptQuery,workflowStatus:'DRAFT'});
 assert.ok(receiptDraft);assert.match(receiptDraft.documentNo,/^PNKT-/);
 assert.equal(confirmed[0]?.nextAction,'OPEN_RECEIPT_DRAFT');
 assert.equal(confirmed[0]?.postingDraftId,receiptDraft.id);
 assert.equal(sid(receiptDraft.items[0].inspectionId),sid(customerReturn.inspections[0]));
 assert.equal(await stockTotal(saleBatch._id),beforeSale-8);
 await returnCommandThroughApi('WAREHOUSE',`customer-returns/${encodeURIComponent(customerReturn.id)}/posting-draft`,{
  ...input(),expectedVersion:customerReturn.version,evidenceIds:[sid(evidence)],
  lines:[{lineId:sid(customerReturn.items[0]),qtyBase:'4',locationId:sid(receiving),qualityCode:'GOOD'}],
 });
 customerReturn=await m.CustomerReturn.findById(customerReturn.id);
 assert.equal(sid((await m.CustomerReturnReceipt.findById(receiptDraft.id)).items[0].destinationLocationId),sid(receiving));
 assert.equal(await stockTotal(saleBatch._id),beforeSale-8);
 const beforeReturn=await stockTotal(saleBatch._id);await service.receiveCustomerReturn(users.WAREHOUSE,customerReturn.id,{...input(),expectedVersion:customerReturn.version,evidenceIds:[sid(evidence)],lines:[{lineId:sid(customerReturn.items[0]),qtyBase:'4',locationId:sid(receiving),qualityCode:'GOOD'}]});
 assert.equal(await stockTotal(saleBatch._id),beforeReturn+4);
 customerReturn=await m.CustomerReturn.findById(customerReturn.id);
 const postedReturn=await m.CustomerReturnReceipt.findOne({'header.returnId':customerReturn._id,workflowStatus:'POSTED'});
 assert.equal(postedReturn.id,receiptDraft.id);
 assert.equal((await returnCommandThroughApi('WAREHOUSE',`customer-returns/${encodeURIComponent(customerReturn.id)}/reversal-preflight?documentId=${encodeURIComponent(postedReturn.id)}`)).eligible,true);
 const reverse={...input(),expectedVersion:customerReturn.version,evidenceIds:[sid(evidence)],documentId:postedReturn.id};
 await returnCommandThroughApi('WAREHOUSE',`customer-returns/${encodeURIComponent(customerReturn.id)}/reverse-receipt`,reverse);
 await returnCommandThroughApi('WAREHOUSE',`customer-returns/${encodeURIComponent(customerReturn.id)}/reverse-receipt`,reverse);
 assert.equal(await stockTotal(saleBatch._id),beforeReturn);
 customerReturn=await m.CustomerReturn.findById(customerReturn.id);
 assert.equal(customerReturn.workflowStatus,'ACCEPTED');
 await service.receiveCustomerReturn(users.WAREHOUSE,customerReturn.id,{...input(),expectedVersion:customerReturn.version,evidenceIds:[sid(evidence)],lines:[{lineId:sid(customerReturn.items[0]),qtyBase:'4',locationId:sid(receiving),qualityCode:'GOOD'}]});
 assert.equal(await stockTotal(saleBatch._id),beforeReturn+4);
 const afterReturn=await lookup(users.SALES,{kind:'sources',purpose:'customer-returns',warehouseId:sid(warehouse),documentId:sid(sale),page:1,limit:10});assert.equal(afterReturn.items.find(row=>row.documentId===sid(sale))?.availableQty,'4');
 await assert.rejects(service.createCustomerReturn(users.SALES,{...input(),warehouseId:sid(warehouse),lines:[{salesIssueLineId:sid(sale.items[0]),qtyBase:'5',reason:'Exceeds remaining source allowance'}]}),/Vượt lượng khách đã nhận còn được trả/);
 const supplierPayload={note:'Store supplier return',warehouseId:sid(warehouse),supplierId:sid(supplier),lines:[{originLineId:sid(receipt.items[0]),balanceId:sid(balance),qtyBase:'5'}]};
 const supplierReturn=await service.createSupplierReturn(users.WAREHOUSE,{...supplierPayload,idempotencyKey:key(),saveDraft:true});
 let supplierDoc=await m.SupplierReturn.findById(supplierReturn.id);
 assert.equal(await m.StockReservation.countDocuments({'demandRef.documentId':supplierDoc._id}),0);
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,supplierDoc.id,{...supplierPayload,idempotencyKey:key(),expectedVersion:supplierDoc.version},'submit');
 supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 const supplierEvidence=await attachment(supplierDoc,users.ACCOUNTANT);
 await service.supplierAgreement(users.ACCOUNTANT,supplierDoc.id,{...input(),expectedVersion:supplierDoc.version,evidenceIds:[sid(supplierEvidence)],reference:'Demo supplier agreement',lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'5'}]});supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 assert.equal((await inspectionQueue(supplierDoc, 'STORE', 'WAITING')).items[0]?.editMode, 'supplier');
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
 const checkedStore=(await inspectionQueue(supplierDoc, 'STORE', 'CONFIRMED')).items[0];
 assert.equal(checkedStore?.inspectionId, sid(supplierDoc.preDispatchInspections[0]));
 assert.equal(checkedStore?.nextAction,'OPEN_DISPATCH_DRAFT');
 const storeDraft=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':supplierDoc._id,workflowStatus:'DRAFT'});
 assert.equal(checkedStore?.postingDraftId,storeDraft.id);
 const issuesApi=await import('../src/modules/goods-issues/goods-issue.service.js');
 const listedDraft=await issuesApi.listIssues(users.WAREHOUSE,{page:1,limit:20,q:storeDraft.documentNo,status:'DRAFT'});
 assert.equal(listedDraft.total,1);
 assert.equal(listedDraft.items[0].id,storeDraft.id);
 const draftDetail=await issuesApi.getIssue(users.WAREHOUSE,storeDraft.id);
 assert.equal(draftDetail.supplierReturn.id,supplierDoc.id);
 assert.equal(draftDetail.header.issueKind,'SUPPLIER_RETURN');
 assert.ok(draftDetail.items[0].sourceLocations.length);
 assert.ok(storeDraft);assert.match(storeDraft.documentNo,/^PXNCC-/);
 assert.deepEqual(supplierDoc.preDispatchInspections[0].draftDispatchIds,[storeDraft.id]);
 await returnCommandThroughApi('WAREHOUSE',`supplier-returns/${encodeURIComponent(supplierDoc.id)}/posting-draft`,{
  ...input(),expectedVersion:supplierDoc.version,recipientName:'Saved recipient',postingDraftId:storeDraft.id,
  lines:[{lineId:sid(supplierDoc.items[0]),qtyBase:'4'}],
 });
 supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 assert.equal((await m.SupplierReturnIssue.findById(storeDraft.id)).header.receivedByName,'Saved recipient');
 assert.equal(Number((await m.InventoryBalance.findById(balance.id)).quantityBase),storeBefore);
 await dispatchStore();
 const mistakenIssue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':supplierDoc._id,workflowStatus:'POSTED'});
 assert.equal(mistakenIssue.id,storeDraft.id);
 assert.equal(Number((await m.InventoryBalance.findById(balance.id)).quantityBase),storeBefore-4);
 const reversePath=`supplier-returns/${encodeURIComponent(supplierDoc.id)}/reverse-dispatch`;
 const reverseDispatch={...input(),expectedVersion:supplierDoc.version,evidenceIds:[sid(supplierEvidence)],documentId:mistakenIssue.id,confirmedOnSite:true};
 const reservationFilter={'demandRef.documentId':supplierDoc._id,balanceId:balance._id};
 assert.equal(String((await m.StockReservation.findOne(reservationFilter)).consumedQty),'4');
 const foreignPallet=await m.InventoryBalance.create({holdingPointId:balance.holdingPointId,batchId:saleBatch._id,
  qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'4',version:0});
 await returnCommandThroughApi('WAREHOUSE',reversePath,reverseDispatch,400);
 assert.equal(Number((await m.InventoryBalance.findById(balance.id)).quantityBase),storeBefore-4);
 assert.equal(String((await m.StockReservation.findOne(reservationFilter)).consumedQty),'4');
 await m.InventoryBalance.deleteOne({_id:foreignPallet._id});
 const rack={code:'RET-TEST',level:1,bay:1,heightMm:'159',liftMm:'10'};
 const stacking={cartonsPerLayer:(storeBefore-4)/batch.piecesPerCarton,maxLayers:2,
  lengthMm:'1000',widthMm:'1000',baseHeightMm:'50',layerHeightMm:'50'};
 await m.ProductBatch.collection.updateOne({_id:batch._id},{$set:{stacking}});
 await m.WarehouseLocation.updateOne({_id:location._id},{$set:{rack}});
 const slot=await m.WarehouseLocation.findById(location._id);
 for(const [name,fit] of [
  ['old approval',{measuredLoad:null,fitAcceptedFor:rackGeometry(slot)}],
  ['old measurement',{measuredLoad:{lengthMm:'1000',widthMm:'1000',heightMm:'100'},fitAcceptedFor:null}],
 ]){
  await m.InventoryBalance.updateOne({_id:balance._id},{$set:fit});
  await assert.rejects(service.reverseSupplierDispatch(users.WAREHOUSE,supplierDoc.id,reverseDispatch),/cao khả dụng 149 mm/,name);
  const unchanged=await m.InventoryBalance.findById(balance.id);
  assert.equal(String(unchanged.quantityBase),String(storeBefore-4));
  assert.equal(unchanged.fitAcceptedFor,fit.fitAcceptedFor);
  assert.equal(unchanged.measuredLoad?.heightMm?.toString(),fit.measuredLoad?.heightMm);
  assert.equal(String((await m.StockReservation.findOne(reservationFilter)).consumedQty),'4');
  assert.equal((await m.SupplierReturnIssue.findById(mistakenIssue.id)).workflowStatus,'POSTED');
  assert.equal(await m.StockTransaction.exists({reversedTransactionId:mistakenIssue.stockTransactionId}),null);
 }
 await m.WarehouseLocation.updateOne({_id:location._id},{$set:{'rack.heightMm':'160'}});
 await returnCommandThroughApi('WAREHOUSE',reversePath,reverseDispatch);
 assert.equal((await returnCommandThroughApi('WAREHOUSE',reversePath,reverseDispatch)).replayed,true);
 assert.equal(String((await m.StockReservation.findOne(reservationFilter)).consumedQty),'0');
 const restored=await m.InventoryBalance.findById(balance.id);
 assert.equal(String(restored.quantityBase),String(storeBefore));
 assert.equal(restored.fitAcceptedFor,null);
 assert.equal(restored.measuredLoad,null);
 await m.WarehouseLocation.updateOne({_id:location._id},{$unset:{rack:''}});
 await m.ProductBatch.collection.updateOne({_id:batch._id},batch.stacking
  ? {$set:{stacking:batch.stacking.toObject()}} : {$unset:{stacking:''}});
 supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);
 assert.equal((await inspectionQueue(supplierDoc,'STORE','DISPATCHED')).items[0]?.nextAction,'REVIEW_REVERSED_DISPATCH');
 await inspectStore();await dispatchStore();
 assert.equal(Number((await m.InventoryBalance.findById(balance.id)).quantityBase),storeBefore-4);supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);const supplierIssue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':supplierDoc._id,workflowStatus:'POSTED'});assert.equal(String(supplierIssue.items[0].lotId),sid(batch));assert.notEqual(String(supplierIssue.items[0].lotId),sid(saleBatch));
 await service.acknowledgeSupplierReturn(users.ACCOUNTANT,supplierDoc.id,{...input(),expectedVersion:supplierDoc.version,evidenceIds:[sid(supplierEvidence)],lines:[{lineId:sid(supplierIssue.items[0]),qtyBase:'4',outcome:'ACCEPTED'}]});supplierDoc=await m.SupplierReturn.findById(supplierDoc.id);await returnCommandThroughApi('ACCOUNTANT',`supplier-returns/${encodeURIComponent(supplierDoc.id)}/close`,{...input(),expectedVersion:supplierDoc.version,shortClose:true});assert.equal((await m.SupplierReturn.findById(supplierDoc.id)).workflowStatus,'COMPLETED');
});
run('customer custody, current inspection decision and receipt preserve physical quantity',async()=>{
 const external=await legacyHistoricalSource('4');
 const c=await service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'4',reason:'Unused cartons'}]});let doc=await m.CustomerReturn.findById(c.id);assert.equal(doc.header.customerName,customer.name);const ev=await attachment(doc,users.WAREHOUSE);
 await asPreBatchCustody(doc);
 const inspection={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],custodyLocationId:custody.id,lines:[{returnLineId:sid(doc.items[0]),qtyReceived:'4',packagingCondition:'SEALED',installationStatus:'UNUSED',damageCause:'NONE',deadlineStatus:'WITHIN',deadlineReference:'Verified contract',assessmentReason:'Unused intact goods'}]};
 await service.inspectCustomerReturn(users.WAREHOUSE,doc.id,inspection);doc=await m.CustomerReturn.findById(doc.id);
 // Recreate the saved state of a custody inspection from before automatic acceptance.
 await m.CustomerReturnReceipt.deleteOne({'header.returnId':doc._id,workflowStatus:'DRAFT'});
 await m.CustomerReturn.updateOne({_id:doc._id},{$set:{workflowStatus:'INSPECTED',decisions:[]}});
 const oldStockCount=await m.StockTransaction.countDocuments();
 assert.equal((await reads.detail(users.WAREHOUSE,'customer-returns',doc.id)).canReassess,true);
 await service.inspectCustomerReturn(users.WAREHOUSE,doc.id,{
  ...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:inspection.lines,
 },true);
 doc=await m.CustomerReturn.findById(doc.id);
 assert.equal(doc.workflowStatus,'ACCEPTED');
 assert.equal(await m.StockTransaction.countDocuments(),oldStockCount);
 const { listSchema } = await import('../src/modules/return-workflows/native.validation.js');
 const listQuery = listSchema.parse({ query: { status: 'ACCEPTED,PARTIAL', receivable: 'true' } }).query;
 assert.ok((await reads.list(users.WAREHOUSE, 'customer-returns', listQuery)).items.some(row => row._id === doc.id));
 assert.equal((await reads.detail(users.WAREHOUSE, 'customer-returns', doc.id)).receivableLines[0].remainingQtyBase, '4');
 const ownedBefore=await m.InventoryBalance.find({ownerType:'STORE',batchId:batch._id}),totalBefore=ownedBefore.reduce((n,b)=>n+Number(String(b.quantityBase)),0);
 const receive={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',locationId:receiving.id,qualityCode:'GOOD'}]};await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,receive);await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,receive);
 const ownedAfter=await m.InventoryBalance.find({ownerType:'STORE',batchId:batch._id});assert.equal(ownedAfter.reduce((n,b)=>n+Number(String(b.quantityBase)),0),totalBefore+4);assert.equal((await m.CustomerReturn.findById(doc.id)).workflowStatus,'COMPLETED');
 const claim=await m.ReturnQuantityClaim.findOne({requestLineId:doc.items[0]._id});assert.equal(claim.events.at(-1).kind,'RECEIVED');
});
run('customer return stores and returns plain-text order reference without a Sales Order',async()=>{
 const external=await legacyHistoricalSource('8');
 for(const salesOrderReference of [undefined,'EXT-SO-019']){
  const result=await service.createCustomerReturn(users.SALES,{idempotencyKey:key(),warehouseId:warehouse.id,salesOrderReference,lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'2',reason:'Unused cartons'}]});
  const doc=await reads.detail(users.SALES,'customer-returns',result.id);
  assert.equal(doc.header.salesOrderReference,salesOrderReference);
  assert.equal(doc.header.salesOrderId,undefined);
 }
});
run('multiple customer custody arrivals retain later packaging timestamps on receipt',async()=>{
 const location=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'RET-MULTI-CUSTODY',locationType:'CUSTODY',usableLengthMm:5000,usableWidthMm:5000});
 const external=await legacyHistoricalSource('8'),returns=[];
 for(let i=0;i<2;i++){
  const created=await service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'4',reason:'Unused cartons'}]});let doc=await m.CustomerReturn.findById(created.id);assert.equal(doc.header.customerName,customer.name);const ev=await attachment(doc,users.WAREHOUSE);
  await asPreBatchCustody(doc);
  await service.inspectCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],custodyLocationId:location.id,lines:[{returnLineId:sid(doc.items[0]),qtyReceived:'4',packagingCondition:'SEALED',installationStatus:'UNUSED',damageCause:'NONE',deadlineStatus:'WITHIN',deadlineReference:'Actual terms',assessmentReason:'Intact goods'}]});
  doc=await m.CustomerReturn.findById(doc.id);assert.equal(doc.workflowStatus,'ACCEPTED');returns.push({id:doc.id,evidenceId:ev.id});
 }
 const point=await m.StockHoldingPoint.findOne({locationId:location._id}),before=await m.InventoryBalance.findOne({holdingPointId:point._id});const retained=before.packagingPortions[1].toObject();
 const doc=await m.CustomerReturn.findById(returns[0].id);await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[returns[0].evidenceId],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',locationId:receiving.id,qualityCode:'GOOD'}]});
 const after=await m.InventoryBalance.findById(before._id);assert.equal(String(after.quantityBase),'4');assert.equal(after.packagingPortions.length,1);assert.equal(sid(after.packagingPortions[0]),sid(retained));assert.equal(after.packagingPortions[0].createdAt.getTime(),retained.createdAt.getTime());
});
run('failed delivery receives actual stock and reopens demand atomically with replay',async()=>{
 const original=await m.SalesGoodsIssue.findOne();const originalOd=await m.DeliveryOrder.findOne({'items._id':original.items[0].details.outboundDeliveryLineId});const originalWir=await m.WarehouseIssueRequest.findById(originalOd.header.issueRequestId);const originalSo=await m.SalesOrder.findById(originalWir.header.salesOrderId);
 const clone=doc=>{const x=doc.toObject();x._id=id();x.documentNo='TEST-'+id();x.version=1;x.items=x.items.map(i=>({...i,_id:id()}));delete x.createdAt;delete x.updatedAt;return x;};
 const so=clone(originalSo);so.header.externalReferenceId=id();so.deliveryConfirmations=[];so.paymentConfirmations=[];so.workflowStatus='OPEN';const order=await m.SalesOrder.create(so);
 const w=clone(originalWir);w.header.salesOrderId=order._id;w.items[0].details.salesOrderLineId=order.items[0]._id;const request=await m.WarehouseIssueRequest.create(w);
 const o=clone(originalOd);o.header.issueRequestId=request._id;o.items[0].details.issueRequestLineId=request.items[0]._id;const delivery=await m.DeliveryOrder.create(o);
 const g=clone(original);g.items[0].details.outboundDeliveryLineId=delivery.items[0]._id;g.items[0].qtyBase='4';g.items[0].enteredQty='4';g.items[0].baseUnitsPerUnit='1';g.items[0].enteredUnit='PIECE';const issue=await m.SalesGoodsIssue.create(g);
 const transactionId=id();await m.StockTransaction.create({_id:transactionId,sourceType:'sales_goods_issues',sourceId:issue._id,operation:'PGI',eventKey:'1',requestKey:key(),requestHash:'f'.repeat(64),performedBy:users.WAREHOUSE._id,occurredAt:new Date(),recordedAt:new Date(),movements:[{transactionId,lineNo:1,sourceLineId:issue.items[0]._id,fromBalanceId:balance._id,quantityBase:'4',fromBefore:'32',fromAfter:'28'}]}).catch(async error=>{throw error;});
 const created=await service.createFailedDelivery(users.WAREHOUSE,{...input(),warehouseId:sid(issue.header.warehouseId),lines:[{salesIssueLineId:sid(issue.items[0]),qtyBase:'4'}]},stored);let doc=await m.FailedDelivery.findById(created.id);const ev=await attachment(doc,users.WAREHOUSE);
 await service.inspectFailedDelivery(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',qualityCode:'GOOD',packagingCondition:'SEALED'}]});doc=await m.FailedDelivery.findById(doc.id);
 const available = (await reads.detail(users.WAREHOUSE, 'failed-deliveries', doc.id)).receivableLines;
 assert.deepEqual(available.map(row => [row.remainingQtyBase, row.packagingCondition]), [['4', 'SEALED']]);
 const receive={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',locationId:receiving.id,qualityCode:'GOOD'}]};await service.receiveFailedDelivery(users.WAREHOUSE,doc.id,receive);await service.receiveFailedDelivery(users.WAREHOUSE,doc.id,receive);
 const receipt=await m.FailedDeliveryReceipt.findOne({'items.details.failedDeliveryLineId':doc.items[0]._id});assert.equal(String(receipt.demandReopenings[0].reopenedQtyBase),'4');assert.equal((await m.SalesOrder.findById(order._id)).version,2);assert.equal(await m.FailedDeliveryReceipt.countDocuments({'items.details.failedDeliveryLineId':doc.items[0]._id}),1);
});
run('historical delivery verification has evidence, exact claims and concurrent caps without stock posting',async()=>{
 const before=await m.StockTransaction.countDocuments(),body={...input(),sourceSystem:'ACTUAL-EXTERNAL',referenceNo:'HISTORY-TEST',referenceDate:new Date().toISOString(),correlationId:key(),customerName:'Historical customer',warehouseId:warehouse.id,lines:[{productId:sid(batch.productId),lotId:batch.id,qtyBase:'12',enteredUnit:'PIECE',baseUnitsPerUnit:'1',returnedQty:'4'}]};
 await assert.rejects(reads.createHistoricalSource(users.WAREHOUSE,body,stored));
 const result=await reads.createHistoricalSource(users.ACCOUNTANT,body,stored);assert.equal((await reads.createHistoricalSource(users.ACCOUNTANT,body,stored)).id,result.id);const external=await m.ExternalReference.findById(result.id);assert.equal(external.status,'VERIFIED');assert.equal(external.evidenceIds.length,1);
 const make=()=>service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'8',reason:'Historical unused return'}]});
 const outcomes=await Promise.allSettled([make(),make()]);assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);assert.equal(await m.StockTransaction.countDocuments(),before);
 const created=await m.CustomerReturn.findOne({'items.details.historicalExternalLineId':external.items[0]._id});
 assert.equal(created.header.intakeMode,'DIRECT');assert.equal(created.header.customerName,body.customerName);assert.equal(created.header.customerId,undefined);
 assert.equal((await m.ReturnQuantityClaim.findOne({requestLineId:created.items[0]._id})).sourceKind,'EXTERNAL');
 const operation=await m.OperationRecord.findOne({operationCode:'VERIFY_HISTORICAL_DELIVERY',subjectId:external._id});assert.equal(operation.actorId.toString(),users.ACCOUNTANT.id);
});
run('failed stocktake posting rolls back every write and stale operations cannot bypass permission',async()=>{
 const created=await service.createDefect(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,balanceId:balance.id,quantity:'4',sourceKind:'MANUAL',reason:'Test freeze',disposition:{outcome:'SCRAP',quantity:'4',reason:'Test freeze'}},stored);let doc=await m.DefectReport.findById(created.id);
 await service.decideDefect(users.OWNER,doc.id,{...input(),expectedVersion:doc.version,decision:'APPROVE',reason:'Independent review'});doc=await m.DefectReport.findById(doc.id);const ev=await attachment(doc,users.WAREHOUSE);
 const lock=await m.StocktakeLocationLock.create({stocktakeId:id(),locationId:location._id,scopeVersion:1,lockedAt:new Date(),lockedBy:users.WAREHOUSE._id,status:'LOCKED',version:1});const count=await m.StockTransaction.countDocuments(),before=String((await m.InventoryBalance.findById(balance._id)).quantityBase),operationInput={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.resolutionPlans.at(-1).items[0]),qtyBase:'4'}]};
 await assert.rejects(service.executeDefect(users.WAREHOUSE,doc.id,operationInput));assert.equal(await m.StockTransaction.countDocuments(),count);assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase),before);assert.equal((await m.DefectReport.findById(doc.id)).version,doc.version);
 await m.StocktakeLocationLock.deleteOne({_id:lock._id});await assert.rejects(service.executeDefect(users.WAREHOUSE,doc.id,{...operationInput,expectedVersion:1}));
 await service.executeDefect(users.WAREHOUSE,doc.id,operationInput);await assert.rejects(service.executeDefect(users.SALES,doc.id,operationInput));
});
run('split use case allows a fresh disposition after rejection without duplicating the hold',async()=>{
 const created=await service.createDefect(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,balanceId:balance.id,quantity:'4',sourceKind:'MANUAL',reason:'Release after recheck'},stored);let doc=await m.DefectReport.findById(created.id);const ev=await attachment(doc,users.WAREHOUSE);
 await service.submitDefectProposal(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',outcome:'RELEASE',targetQuality:'GOOD'}]});doc=await m.DefectReport.findById(doc.id);
 await service.decideDefect(users.OWNER,doc.id,{...input(),expectedVersion:doc.version,decision:'REJECT',reason:'Need recheck'});doc=await m.DefectReport.findById(doc.id);
 await service.submitDefectProposal(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',outcome:'RELEASE',targetQuality:'GOOD'}]});doc=await m.DefectReport.findById(doc.id);assert.equal(doc.holds.length,1);assert.equal(doc.resolutionPlans.length,2);
});
run('rejected customer goods remain customer-owned until a real, bounded handback',async()=>{
 const external=await legacyHistoricalSource('4');
 const created=await service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'4',reason:'Inspection required'}]});let doc=await m.CustomerReturn.findById(created.id);const ev=await attachment(doc,users.WAREHOUSE);
 await asPreBatchCustody(doc);
 await service.inspectCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],custodyLocationId:custody.id,lines:[{returnLineId:sid(doc.items[0]),qtyReceived:'4',packagingCondition:'SEALED',installationStatus:'INSTALLED',damageCause:'CUSTOMER',deadlineStatus:'WITHIN',deadlineReference:'Actual terms',assessmentReason:'Installed goods'}]});doc=await m.CustomerReturn.findById(doc.id);
 assert.equal(doc.workflowStatus,'REJECTED');
 const before=await m.CustomerReturnReceipt.countDocuments(),body={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Actual customer',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]};
 await assert.rejects(service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...body,lines:[{lineId:sid(doc.items[0]),qtyBase:'8'}]},true));await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,body,true);assert.equal(await m.CustomerReturnReceipt.countDocuments(),before);
 const handback=await m.CustodyRelease.findOne({'items.sources.documentId':doc._id});assert.equal(handback.header.ownerType,'CUSTOMER');assert.equal(sid(handback.header.ownerId),customer.id);assert.equal(handback.header.recipientName,'Actual customer');
});
run('custom operation permissions work without inheriting named-role business access',async()=>{
 const permissions=users.WAREHOUSE.roleId.permissionIds.filter(p=>['defect:read','defect:create'].includes(p.code));const role=await m.Role.create({code:'QUALITY_ASSISTANT',name:'Quality assistant',permissionIds:permissions.map(p=>p._id)});const user=await m.User.create({username:key(),fullName:'Independent quality assistant',passwordHash:'test-only',roleId:role._id,warehouseIds:[warehouse._id]});const actor=await m.User.findById(user._id).populate({path:'roleId',populate:{path:'permissionIds'}});
 const doc=await service.createDefect(actor,{...input(),warehouseId:warehouse.id,balanceId:balance.id,quantity:'4',sourceKind:'MANUAL',reason:'Quality observation'},stored);assert.ok((await reads.detail(actor,'defects',doc.id))._id);await assert.rejects(service.decideDefect(actor,doc.id,{...input(),expectedVersion:1,decision:'APPROVE',reason:'No approval grant'}));
});
run('HTTP routes enforce authentication, validation and native DTOs',async()=>{
 process.env.JWT_SECRET='isolated-returns-http-secret';const {default:app}=await import('../src/app.js');const {default:jwt}=await import('jsonwebtoken');const {once}=await import('node:events');const server=app.listen(0,'127.0.0.1');await once(server,'listening');const url=`http://127.0.0.1:${server.address().port}/api`;
 try{assert.equal((await fetch(url+'/defects')).status,401);const headers={Authorization:'Bearer '+jwt.sign({userId:users.WAREHOUSE.id},process.env.JWT_SECRET)};
  const response=await fetch(url+'/return-workflows/options',{headers});assert.equal(response.status,200);const options=await response.json();assert.ok(options.data.holdingPoints);assert.ok(options.data.permissions.includes('defect:create'));assert.equal(options.data.conversions,undefined);
  for(const resource of ['customer-returns','supplier-returns']){
   const list=await fetch(url+`/${resource}?limit=1`,{headers});assert.equal(list.status,200);const body=await list.json();assert.ok(Array.isArray(body.data));assert.equal(body.meta.limit,1);
  }
  const invalidDispatch=await fetch(url+`/supplier-returns/${id()}/dispatch`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'});
  assert.equal(invalidDispatch.status,400);
  assert.equal((await fetch(url+'/defects?page=0',{headers})).status,400);const trace=await fetch(url+`/lots/${batch.id}/trace`,{headers});assert.equal(trace.status,200);const data=await trace.json();assert.ok(data.data.movements);assert.equal(JSON.stringify(data.data).includes('unitSellingPrice'),false);
 }finally{await new Promise(resolve=>server.close(resolve));server.closeAllConnections();}
});
run('supplier disputes stay open until an evidenced acknowledgement correction',async()=>{
 const created=await service.createSupplierReturn(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(receipt.items[0]),balanceId:balance.id,qtyBase:'4'}]});let doc=await m.SupplierReturn.findById(created.id);const ev=await attachment(doc,users.ACCOUNTANT);
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],reference:'Four agreed',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]});doc=await m.SupplierReturn.findById(doc.id);
 await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Carrier',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]});doc=await m.SupplierReturn.findById(doc.id);let issue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':doc._id});
 await service.acknowledgeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(issue.items[0]),qtyBase:'4',outcome:'REJECTED'}]});doc=await m.SupplierReturn.findById(doc.id);await assert.rejects(service.closeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version}));issue=await m.SupplierReturnIssue.findById(issue._id);
 await service.acknowledgeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],supersedesAcknowledgementId:sid(issue.acknowledgements[0]),lines:[{lineId:sid(issue.items[0]),qtyBase:'4',outcome:'ACCEPTED'}]});doc=await m.SupplierReturn.findById(doc.id);await service.closeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version});issue=await m.SupplierReturnIssue.findById(issue._id);assert.equal(issue.acknowledgements.length,2);assert.equal(issue.acknowledgements[0].workflowStatus,'SUPERSEDED');
});
run('supplier returns consume only the explicitly selected defect hold',async()=>{
 const created=await service.createDefect(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,balanceId:balance.id,quantity:'4',sourceKind:'MANUAL',reason:'Supplier defect'},stored);const defect=await m.DefectReport.findById(created.id);const hold=defect.holds[0];const others=await m.DefectReport.find({_id:{$ne:defect._id},'holds.status':'ACTIVE'});const statuses=others.flatMap(d=>d.holds.map(h=>[d.id,String(h._id),h.status]));
 const result=await service.createSupplierReturn(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(receipt.items[0]),balanceId:balance.id,defectHoldId:sid(hold),qtyBase:'4'}]});let doc=await m.SupplierReturn.findById(result.id);const ev=await attachment(doc,users.ACCOUNTANT);
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],reference:'Four defective pieces',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]});doc=await m.SupplierReturn.findById(doc.id);await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Supplier carrier',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]});
 assert.equal((await m.DefectReport.findById(defect._id)).workflowStatus,'CLOSED');
 assert.equal((await m.DefectReport.findById(defect._id)).holds[0].status,'RESOLVED');for(const [docId,holdId,status]of statuses)assert.equal((await m.DefectReport.findById(docId)).holds.id(holdId).status,status);
});
run('supplier-owned custody uses a custody release and embedded acknowledgement',async()=>{
 const s=await import('../src/modules/return-workflows/native.shared.js');let custodyReceipt;
 await s.transaction(async session=>{custodyReceipt=await s.envelope(m.CustodyReceipt,users.WAREHOUSE,{warehouseId:warehouse._id,ownerType:'SUPPLIER',ownerId:supplier._id,receivedAt:new Date(),receivedBy:users.WAREHOUSE._id},[s.copy(receipt.items[0],'4')],'DRAFT','Actual supplier custody');const posting=s.beginStock(custodyReceipt,users.WAREHOUSE,'TEST_CUSTODY',input());await s.postIn(custodyReceipt,custodyReceipt.items[0],users.WAREHOUSE,session,posting,{locationId:custody._id,qualityCode:'PENDING',ownerType:'SUPPLIER',ownerId:supplier._id});await s.savePosted(custodyReceipt,posting,users.WAREHOUSE,session);});
 const point=await m.StockHoldingPoint.findOne({locationId:custody._id}),sourceBalance=await m.InventoryBalance.findOne({holdingPointId:point._id,ownerType:'SUPPLIER',ownerId:supplier._id,batchId:batch._id});
 const payload={note:'Supplier custody test',warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(custodyReceipt.items[0]),balanceId:sourceBalance.id,qtyBase:'4'}]};
 const result=await service.createSupplierReturn(users.WAREHOUSE,{...payload,idempotencyKey:key(),saveDraft:true});
 let doc=await m.SupplierReturn.findById(result.id);
 assert.equal(await m.StockReservation.countDocuments({'demandRef.documentId':doc._id}),0);
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,doc.id,{...payload,idempotencyKey:key(),expectedVersion:doc.version},'submit');
 doc=await m.SupplierReturn.findById(doc.id);
 // The four held pieces are committed to this supplier return, so no custody decision may claim them again.
 assert.deepEqual((await reads.detail(users.WAREHOUSE,'supplier-returns',doc.id)).sourceDocuments,
  [{id:custodyReceipt.id,documentNo:custodyReceipt.documentNo,kind:'CUSTODY_RECEIPT'}]);
 const custodyService=await import('../src/modules/custody/custody.service.js');const held=await m.CustodyReceipt.findById(custodyReceipt._id),heldEvidence=await attachment(held,users.ACCOUNTANT);
 await assert.rejects(custodyService.decideCustody(users.ACCOUNTANT,held.id,{operationKey:key(),expectedVersion:held.version,decision:'RETURN',reason:'Already committed',evidenceIds:[heldEvidence.id],lines:[{custodyItemId:sid(held.items[0]),qtyBase:'1'}]}),/chưa cam kết/);
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,reference:'Supplier-owned handback',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]});doc=await m.SupplierReturn.findById(doc.id);const send=async()=>{await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,recipientName:'Supplier recipient',lines:[{lineId:sid(doc.items[0]),qtyBase:'3'}]});doc=await m.SupplierReturn.findById(doc.id);};
 const inspect=async saveDraft=>{
  await returnCommandThroughApi('WAREHOUSE',`supplier-returns/${encodeURIComponent(doc.id)}/inspection`,{...input(),expectedVersion:doc.version,...(saveDraft&&{saveDraft:true}),lines:[{lineId:sid(doc.items[0]),qtyBase:'3',condition:'Ready'}]});
  doc=await m.SupplierReturn.findById(doc.id);
 };
 await assert.rejects(send(),/phiếu kiểm/);
 assert.equal((await inspectionQueue(doc, 'CUSTODY', 'WAITING')).total, 1);
 await inspect(true);
 const custodyQueue = await inspectionQueue(doc, 'CUSTODY', 'DRAFT');
 assert.equal(custodyQueue.items[0]?.editMode, 'supplier');
 assert.equal(custodyQueue.items[0]?.inspectionId, sid(doc.preDispatchInspections[0]));
 assert.equal((await inspectionQueue(doc, 'STORE', 'DRAFT')).total, 0);
 await inspect(false);
 const draftQuery={'sources.documentId':doc._id};
 const cancelledDraft=await m.CustodyRelease.findOne({...draftQuery,workflowStatus:'DRAFT'});
 assert.ok(cancelledDraft);assert.match(cancelledDraft.documentNo,/^PXGH-/);
 assert.equal(String((await m.InventoryBalance.findById(sourceBalance._id)).quantityBase),'4');
 await service.changeSupplierInspection(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version},true);
 doc=await m.SupplierReturn.findById(doc.id);assert.equal(doc.preDispatchInspections.at(-1).status,'DRAFT');
 assert.equal((await m.CustodyRelease.findById(cancelledDraft.id)).workflowStatus,'CANCELLED');
 await inspect(false);
 const custodyDraft=await m.CustodyRelease.findOne({...draftQuery,workflowStatus:'DRAFT'});
 assert.notEqual(custodyDraft.id,cancelledDraft.id);
 await send();
 const first=await m.CustodyRelease.findOne({'sources.documentId':doc._id,workflowStatus:'POSTED'});
 assert.equal(first.id,custodyDraft.id);
 assert.equal((await service.returnReversalPreflight(users.WAREHOUSE,doc.id,first.id,true)).eligible,true);
 await assert.rejects(service.reverseSupplierDispatch(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,
  documentId:first.id,confirmedOnSite:false}),{statusCode:400});
 await service.reverseSupplierDispatch(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,documentId:first.id,confirmedOnSite:true});
 assert.equal(String((await m.InventoryBalance.findById(sourceBalance._id)).quantityBase),'4');
 doc=await m.SupplierReturn.findById(doc.id);await inspect(false);await send();
 await assert.rejects(service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,reference:'Below actual dispatch',lines:[{lineId:sid(doc.items[0]),qtyBase:'1'}]}),/thấp hơn/);
 const confirm=async release=>{await service.acknowledgeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,lines:[{lineId:sid(release.items[0]),qtyBase:'3',outcome:'ACCEPTED'}]});doc=await m.SupplierReturn.findById(doc.id);};
 let release=await m.CustodyRelease.findOne({'sources.documentId':doc._id,workflowStatus:'POSTED'});await confirm(release);
 assert.equal((await service.returnReversalPreflight(users.WAREHOUSE,doc.id,release.id,true)).eligible,false);
 await assert.rejects(service.reverseSupplierDispatch(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,
  documentId:release.id,confirmedOnSite:true}),{statusCode:400});
 assert.equal(doc.workflowStatus,'PARTIAL');
 const close={...input(),expectedVersion:doc.version,shortClose:true};
 await assert.rejects(service.closeSupplierReturn(users.WAREHOUSE,doc.id,close));
 await assert.rejects(service.closeSupplierReturn(users.ACCOUNTANT,doc.id,{...close,note:' '}));
 await service.closeSupplierReturn(users.ACCOUNTANT,doc.id,close);
 await service.closeSupplierReturn(users.ACCOUNTANT,doc.id,close);
 const view=await reads.detail(users.ACCOUNTANT,'supplier-returns',doc.id);
 assert.equal(view.workflowStatus,'COMPLETED');
 assert.equal(view.items[0].progress.shortClosed,'1');
 assert.equal(view.items[0].progress.remaining,'0');
 assert.equal(String((await m.InventoryBalance.findById(sourceBalance._id)).quantityBase),'1');
 const reservation=await m.StockReservation.findOne({'demandRef.documentId':doc._id});
 assert.equal(String(reservation.releasedQty),'1');
});
run('stocktake is optional, scoped to the supplier-return warehouse and survives draft submission',async()=>{
 const stocktakeId='KK - WH01 - 261129 - 910001';
 const foreignId='KK - WH02 - 261129 - 910002';
 const cancelledId='KK - WH01 - 261129 - 910003';
 await m.Stocktake.collection.insertMany([
  {_id:stocktakeId,documentNo:stocktakeId,header:{warehouseId:warehouse._id},workflowStatus:'COMPLETED'},
  {_id:foreignId,documentNo:foreignId,header:{warehouseId:id()},workflowStatus:'COMPLETED'},
  {_id:cancelledId,documentNo:cancelledId,header:{warehouseId:warehouse._id},workflowStatus:'CANCELLED'},
 ]);
 const options=await lookup(users.WAREHOUSE,{kind:'stocktakes',purpose:'supplier-returns',warehouseId:warehouse.id,page:1,limit:10,search:'261129 - 91000'});
 assert.deepEqual(options.items.map(row=>String(row._id)),[stocktakeId]);
 await assert.rejects(lookup(users.SALES,{kind:'stocktakes',purpose:'supplier-returns',warehouseId:warehouse.id,page:1,limit:10}),{statusCode:403});
 const create={...input(),warehouseId:warehouse.id,supplierId:supplier.id,inspectionRequired:true,saveDraft:true,
  lines:[{originLineId:sid(receipt.items[0]),balanceId:balance.id,qtyBase:'1'}]};
 for(const invalid of [foreignId,cancelledId])await assert.rejects(
  service.createSupplierReturn(users.WAREHOUSE,{...create,idempotencyKey:key(),relatedStocktakeId:invalid}),{statusCode:400});
 const result=await service.createSupplierReturn(users.WAREHOUSE,{...create,idempotencyKey:key(),relatedStocktakeId:stocktakeId});
 let doc=await m.SupplierReturn.findById(result.id);
 assert.equal(doc.header.relatedStocktakeId,stocktakeId);
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,doc.id,{...create,idempotencyKey:key(),expectedVersion:doc.version},'edit');
 doc=await m.SupplierReturn.findById(doc.id);
 assert.equal(doc.header.relatedStocktakeId,undefined);
 await service.changeReturnDraft(m.SupplierReturn,users.WAREHOUSE,doc.id,{...create,idempotencyKey:key(),expectedVersion:doc.version,relatedStocktakeId:stocktakeId},'submit');
 const view=await reads.detail(users.WAREHOUSE,'supplier-returns',doc.id);
 assert.deepEqual(view.relatedStocktake,{id:stocktakeId,documentNo:stocktakeId});
 assert.equal(view.workflowStatus,'AGREEMENT_PENDING');
 const evidence=await attachment(doc,users.ACCOUNTANT);
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:view.version,evidenceIds:[evidence.id],
  reference:'Từ chối toàn bộ',lines:[{lineId:sid(view.items[0]),qtyBase:'0'}]});
 const verified=await reads.detail(users.WAREHOUSE,'supplier-returns',doc.id);
 assert.equal(verified.items[0].progress.agreed,'0');
 assert.equal(verified.workflowStatus,'REFUSED');
 const reservation=await m.StockReservation.findOne({'demandRef.documentId':doc._id});
 assert.equal(String(reservation.releasedQty),'1');
 const sources=await lookup(users.WAREHOUSE,{kind:'sources',purpose:'supplier-returns',warehouseId:warehouse.id,supplierId:supplier.id,balanceId:balance.id,search:receipt.documentNo,page:1,limit:10});
 assert(sources.items.some(row=>String(row._id)===sid(receipt.items[0])&&Number(row.availableQty)>0));
 await assert.rejects(service.closeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:verified.version}),{statusCode:400});
});
run('one supplier handover can post store stock and supplier custody without key collisions',async()=>{
 const s=await import('../src/modules/return-workflows/native.shared.js');let custodyReceipt;
 await s.transaction(async session=>{custodyReceipt=await s.envelope(m.CustodyReceipt,users.WAREHOUSE,{warehouseId:warehouse._id,ownerType:'SUPPLIER',ownerId:supplier._id},[s.copy(receipt.items[0],'4')],'DRAFT','Mixed handover source');const posting=s.beginStock(custodyReceipt,users.WAREHOUSE,'TEST_CUSTODY',input());await s.postIn(custodyReceipt,custodyReceipt.items[0],users.WAREHOUSE,session,posting,{locationId:custody._id,qualityCode:'PENDING',ownerType:'SUPPLIER',ownerId:supplier._id});await s.savePosted(custodyReceipt,posting,users.WAREHOUSE,session);});
 const point=await m.StockHoldingPoint.findOne({locationId:custody._id}),supplierBalance=await m.InventoryBalance.findOne({holdingPointId:point._id,ownerType:'SUPPLIER',ownerId:supplier._id,batchId:batch._id});
 const result=await service.createSupplierReturn(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(receipt.items[0]),balanceId:balance.id,qtyBase:'4'},{originLineId:sid(custodyReceipt.items[0]),balanceId:supplierBalance.id,qtyBase:'4'}]});let doc=await m.SupplierReturn.findById(result.id);const ev=await attachment(doc,users.ACCOUNTANT);
 const storeLine=sid(doc.items[0]), custodyLine=sid(doc.items[1]);
 await assert.rejects(service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],reference:'One line agreed',lines:[{lineId:storeLine,qtyBase:'2'}]}),/xác minh tất cả dòng/i);
 doc=await m.SupplierReturn.findById(doc.id);
 assert.equal(doc.workflowStatus,'AGREEMENT_PENDING');
 assert.equal(doc.agreements.length,0);
 for(const saveDraft of [true,false])await assert.rejects(service.recordSupplierInspection(users.WAREHOUSE,doc.id,{
  ...input(),expectedVersion:doc.version,evidenceIds:[ev.id],...(saveDraft&&{saveDraft:true}),
  lines:[{lineId:storeLine,qtyBase:'2',condition:'Ready'}]}),{statusCode:400});
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],
  reference:'Custody refused in the first agreement',lines:[{lineId:storeLine,qtyBase:'4'},{lineId:custodyLine,qtyBase:'0'}]});
 doc=await m.SupplierReturn.findById(doc.id);
 assert.equal(doc.workflowStatus,'READY');
 await service.recordSupplierInspection(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,
  evidenceIds:[ev.id],lines:[{lineId:storeLine,qtyBase:'2',condition:'Ready'}]});
 doc=await m.SupplierReturn.findById(doc.id);
 await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'First carrier',lines:[{lineId:storeLine,qtyBase:'2'}]});
 doc=await m.SupplierReturn.findById(doc.id);
 assert.equal(doc.workflowStatus,'PARTIAL');
 await service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],reference:'Both owners agreed',lines:[{lineId:storeLine,qtyBase:'4'},{lineId:custodyLine,qtyBase:'4'}]});
 doc=await m.SupplierReturn.findById(doc.id);
 await service.recordSupplierInspection(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[
  {lineId:storeLine,qtyBase:'2',condition:'Hàng tốt',parts:[{qtyBase:'1',condition:'Hàng tốt'},{qtyBase:'1',condition:'Trầy'}]},
  {lineId:custodyLine,qtyBase:'4',condition:'Hàng tốt',parts:[{qtyBase:'3',condition:'Hàng tốt'},{qtyBase:'1',condition:'Hỏng',qualityCode:'DAMAGED',packagingCondition:'TORN'}]},
 ]});
 doc=await m.SupplierReturn.findById(doc.id);
 assert.equal(doc.preDispatchInspections.at(-1).lines[1].parts[1].qualityCode,'DAMAGED');
 assert.equal(doc.preDispatchInspections.at(-1).lines[1].parts[1].packagingCondition,'TORN');
 const mixedDraft=(await inspectionQueue(doc,'MIXED','CONFIRMED')).items[0];
 assert.equal(mixedDraft?.nextAction,'OPEN_DISPATCH_DRAFT');
 assert.equal(mixedDraft?.postingDraftId,undefined);
 const body={...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Carrier received both',lines:[{lineId:storeLine,qtyBase:'2'},{lineId:custodyLine,qtyBase:'4'}]};
 const sent=await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,body);
 assert.equal((await service.dispatchSupplierReturn(users.WAREHOUSE,doc.id,body)).replayed,true);
 const refs=sent.resultRefs.map(row=>row.documentId);
 assert.equal(await m.SupplierReturnIssue.countDocuments({_id:{$in:refs}}),1);
 assert.equal(await m.CustodyRelease.countDocuments({_id:{$in:refs}}),1);
 assert.equal(await m.StockTransaction.countDocuments({sourceId:{$in:refs}}),2);
 const splitStore=await m.SupplierReturnIssue.findOne({_id:{$in:refs}});
 const splitCustody=await m.CustodyRelease.findOne({_id:{$in:refs}});
 assert.deepEqual(splitStore.items.map(item=>[String(item.qtyBase),item.note]),[['1','Hàng tốt'],['1','Trầy']]);
 assert.deepEqual(splitCustody.items.map(item=>[String(item.qtyBase),item.note]),[['3','Hàng tốt'],['1','Hỏng']]);
 const issuesApi=await import('../src/modules/goods-issues/goods-issue.service.js');
 const firstPage=await issuesApi.listIssues(users.WAREHOUSE,{page:1,limit:1,sourceRequest:doc.documentNo,status:'POSTED'});
 const secondPage=await issuesApi.listIssues(users.WAREHOUSE,{page:2,limit:1,sourceRequest:doc.documentNo,status:'POSTED'});
 assert.equal(firstPage.total,3);
 assert.notEqual(firstPage.items[0].id,secondPage.items[0].id);
 const custodyIssue=await m.CustodyRelease.findOne({_id:{$in:refs}});
 const custodyDetail=await issuesApi.getIssue(users.WAREHOUSE,custodyIssue.id);
 assert.equal(custodyDetail.header.issueKind,'SUPPLIER_CUSTODY_RELEASE');
 assert.equal(custodyDetail.supplierReturn.id,doc.id);
 assert.deepEqual(custodyDetail.items[0].sourceLocations,[custody.code]);
 assert.equal((await issuesApi.listIssues(users.WAREHOUSE,{page:1,limit:20,q:custodyIssue.documentNo})).items[0].id,custodyIssue.id);
 assert.equal((await issuesApi.listIssues(users.SALES,{page:1,limit:20,q:custodyIssue.documentNo})).total,0);
 assert.equal((await issuesApi.listIssues(users.WAREHOUSE,{page:1,limit:20,q:custodyIssue.documentNo,warehouseId:String(id())})).total,0);
});
run('supplier agreements and acknowledgements keep whole units and allow closing after a reduction to accepted dispatch',async()=>{
 const testLocation=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:'RET-WHOLE-UNITS',locationType:'STORAGE',usableLengthMm:5000,usableWidthMm:5000});
 const point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:testLocation._id});
 const testBalance=await m.InventoryBalance.create({holdingPointId:point._id,batchId:batch._id,qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'4',version:0,packagingPortions:[{packagingState:'LOOSE',quantityBase:'4',measuredVolumeMm3:'100000',createdBy:users.WAREHOUSE._id}]});
 const created=await service.createSupplierReturn(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(receipt.items[0]),balanceId:testBalance.id,qtyBase:'4'}]});
 const load=()=>m.SupplierReturn.findById(created.id);
 const initial=await load();
 const ev=await attachment(initial,users.ACCOUNTANT);
 const agreement=async qtyBase=>{
  const doc=await load();
  return service.supplierAgreement(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],reference:'Agreed quantity',lines:[{lineId:sid(doc.items[0]),qtyBase}]});
 };
 await assert.rejects(agreement('3.5'),/Số lượng phải nguyên/);
 assert.equal((await load()).version,initial.version);
 await agreement('4');
 const ready=await load();
 await service.dispatchSupplierReturn(users.WAREHOUSE,ready.id,{...input(),expectedVersion:ready.version,evidenceIds:[ev.id],recipientName:'Supplier',lines:[{lineId:sid(ready.items[0]),qtyBase:'2'}]});
 const issue=await m.SupplierReturnIssue.findOne({'header.supplierReturnId':created.id});
 const acknowledge=async qtyBase=>{
  const doc=await load();
  return service.acknowledgeSupplierReturn(users.ACCOUNTANT,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(issue.items[0]),qtyBase,outcome:'ACCEPTED'}]});
 };
 const partial=await load();
 await assert.rejects(acknowledge('0.5'),/Số lượng phải nguyên/);
 assert.equal((await load()).version,partial.version);
 await acknowledge('2');
 await agreement('2');
 const settled=await load();
 assert.equal(settled.workflowStatus,'ACKNOWLEDGED');
 await service.closeSupplierReturn(users.ACCOUNTANT,settled.id,{...input(),expectedVersion:settled.version});
 assert.equal((await load()).workflowStatus,'COMPLETED');
});
run('whole-unit source claims reject fractional quantities before reserving',async(t)=>{
 const verified=await reads.createHistoricalSource(users.ACCOUNTANT,{...input(),sourceSystem:'WHOLE-UNIT',referenceNo:key(),referenceDate:new Date().toISOString(),correlationId:key(),customerName:'Historical customer',warehouseId:warehouse.id,lines:[{productId:sid(batch.productId),lotId:batch.id,qtyBase:'4',enteredUnit:'PIECE',baseUnitsPerUnit:'1'}]},stored);const external=await m.ExternalReference.findById(verified.id);
 await t.test('customer claim',()=>assert.rejects(service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:sid(external.items[0]),qtyBase:'0.5',reason:'Fractional piece is invalid'}]}),/Số lượng phải nguyên/));
 await t.test('supplier reservation',()=>assert.rejects(service.createSupplierReturn(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,supplierId:supplier.id,lines:[{originLineId:sid(receipt.items[0]),balanceId:balance.id,qtyBase:'0.5'}]})));
});

run('split customer return preserves the source cap and returns only refused custody',async()=>{
 const external=await legacyHistoricalSource('8'),source=sid(external.items[0]);
 await assert.rejects(service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:source,qtyBase:'5',reason:'First'},{historicalExternalLineId:source,qtyBase:'4',reason:'Second'}]}),/Vượt/);
 const draftPayload={warehouseId:warehouse.id,lines:[{historicalExternalLineId:source,qtyBase:'5',reason:'First'},{historicalExternalLineId:source,qtyBase:'4',reason:'Second'}]};
 await assert.rejects(service.createCustomerReturn(users.SALES,{...input(),...draftPayload,saveDraft:true}),/Vượt/);
 const draft=await service.createCustomerReturn(users.SALES,{...input(),...draftPayload,saveDraft:true,lines:draftPayload.lines.map(row=>({...row,qtyBase:'4'}))});
 const savedDraft=await m.CustomerReturn.findById(draft.id);
 await assert.rejects(service.changeReturnDraft(m.CustomerReturn,users.SALES,draft.id,{...input(),...draftPayload,expectedVersion:savedDraft.version},'edit'),/Vượt/);
 assert.deepEqual((await m.CustomerReturn.findById(draft.id)).items.map(row=>String(row.qtyBase)),['4','4']);
 const created=await service.createCustomerReturn(users.SALES,{...input(),warehouseId:warehouse.id,lines:[{historicalExternalLineId:source,qtyBase:'4',reason:'Intact'},{historicalExternalLineId:source,qtyBase:'4',reason:'Cracked'}]});
 let doc=await m.CustomerReturn.findById(created.id);const ev=await attachment(doc,users.WAREHOUSE);
 await asPreBatchCustody(doc);
 await service.inspectCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],custodyLocationId:custody.id,lines:doc.items.map((item,index)=>({returnLineId:sid(item),qtyReceived:'4',packagingCondition:'SEALED',installationStatus:'UNUSED',damageCause:index?'SUPPLIER':'NONE',deadlineStatus:'WITHIN',deadlineReference:'Verified terms',assessmentReason:'Actual inspection'}))});
 doc=await m.CustomerReturn.findById(doc.id);
 assert.equal(doc.workflowStatus,'ACCEPTED');
 await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'4',qualityCode:'GOOD',locationId:receiving.id}]});
 doc=await m.CustomerReturn.findById(doc.id);
 const before=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);assert.equal(before.items[1].progress.handbackAvailable,'4');
 await assert.rejects(service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Customer',lines:[{lineId:sid(doc.items[0]),qtyBase:'4'}]},true),/remaining customer custody/);
 await service.receiveCustomerReturn(users.WAREHOUSE,doc.id,{...input(),expectedVersion:doc.version,evidenceIds:[ev.id],recipientName:'Customer',lines:[{lineId:sid(doc.items[1]),qtyBase:'4'}]},true);
 const after=await reads.detail(users.WAREHOUSE,'customer-returns',doc.id);assert.equal(after.items[1].progress.custodyRemaining,'0');
});
run('split defect plans enforce combined quantities before any execution',async()=>{
 const location=await m.WarehouseLocation.create({warehouseId:warehouse._id,code:key(),locationType:'STORAGE',usableLengthMm:5000,usableWidthMm:5000});
 const point=await m.StockHoldingPoint.create({type:'LOCATION',locationId:location._id});
 const source=await m.InventoryBalance.create({holdingPointId:point._id,batchId:batch._id,qualityStatus:'GOOD',ownerType:'STORE',quantityBase:'4',version:0,packagingPortions:[{packagingState:'LOOSE',quantityBase:'4',measuredVolumeMm3:'1000',createdBy:users.WAREHOUSE._id}]});
 const created=await service.createDefect(users.WAREHOUSE,{...input(),warehouseId:warehouse.id,balanceId:source.id,quantity:'4',sourceKind:'MANUAL',reason:'Inspect pieces'},stored);
 let doc=await m.DefectReport.findById(created.id);const ev=await attachment(doc,users.WAREHOUSE);
 const proposal=()=>({...input(),expectedVersion:doc.version,evidenceIds:[ev.id],lines:[{lineId:sid(doc.items[0]),qtyBase:'3',outcome:'SCRAP'},{lineId:sid(doc.items[0]),qtyBase:'2',outcome:'RELEASE',targetQuality:'GOOD'}]});
 await assert.rejects(service.submitDefectProposal(users.WAREHOUSE,doc.id,proposal()),/committed/);
 const valid=proposal();valid.lines[0].qtyBase='2';await service.submitDefectProposal(users.WAREHOUSE,doc.id,valid);
 doc=await m.DefectReport.findById(doc.id);assert.equal(doc.resolutionPlans[0].items.length,2);
 await assert.rejects(service.decideDefect(users.OWNER,doc.id,{...input(),expectedVersion:doc.version,decision:'APPROVE',reason:'Incomplete decision',lines:[{lineId:sid(doc.resolutionPlans[0].items[0]),qtyBase:'1'}]}),/đủ các dòng/);
 assert.equal((await reads.detail(users.WAREHOUSE,'defects',doc.id)).items[0].progress.proposable,'0');
});
