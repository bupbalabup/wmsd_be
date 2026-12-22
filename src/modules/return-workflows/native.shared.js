import { vnDay } from '../../shared/utils/vn-date.js';
import { shareRead } from './share-read.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { custodyResolutionQuantity } from '../custody/custody-stock.js';
import { newBusinessDocument } from '../../shared/utils/document-number.js';
import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { ApiError, validationError, notFoundError, versionConflict } from '../../shared/utils/ApiError.js';
import { requirePermission, requireWarehouseAccess, canAccessWarehouse, hasPermission, isOwner } from '../../shared/utils/access.js';
import { command, newId, same, saveVersion, checkVersion, hash } from '../../shared/utils/document-command.js';
import { cartonUnitCode, findUom } from '../../shared/utils/conversions.js';
import { transaction, serialize } from '../../shared/utils/persistence.js';
import { balanceAt, sourceContext, guardLocations, locationAt, beginStock, splitPortions, retainPortions, remainingReservation, pendingTaskQuantity, unreservedPendingTaskQuantity, verifyCapacity, receiveStock, INBOUND_LOCATION_TYPES } from '../../shared/utils/stock.js';
export { m, exact, ApiError, validationError, notFoundError, versionConflict, requirePermission, requireWarehouseAccess, canAccessWarehouse, hasPermission, isOwner, command, newId, same, saveVersion, checkVersion, hash, transaction, serialize, balanceAt, sourceContext, guardLocations, locationAt, beginStock, splitPortions, remainingReservation, pendingTaskQuantity, verifyCapacity, receiveStock };
export function applyPlannedDate(doc, plannedDate) {
 if(plannedDate===undefined || plannedDate===doc.header.plannedDate)return;
 if(plannedDate && plannedDate<vnDay())throw validationError('Ngày hẹn không được trước hôm nay.');
 doc.header.plannedDate=plannedDate;
}
export const resources = {
 'customer-returns': [m.CustomerReturn,'customer_return:read'],
 'failed-deliveries': [m.FailedDelivery,'failed_delivery:read'], 'supplier-returns': [m.SupplierReturn,'supplier_return:read'],
};
export const sum = (rows, field = 'qtyBase') => rows.reduce((n,row) => n.plus(String(row[field] ?? '0')), exact('0'));
export const source = (doc,item,relationCode='SOURCE',qty) => ({ subjectCollection: doc.constructor.collection.name, documentId:doc._id, ...(item && {itemId:item._id}), relationCode, ...(qty && {linkedQty:String(qty)}) });
export const ref = (doc,item) => ({ documentType:doc.constructor.collection.name, documentId:doc._id, ...(item && {itemId:item._id}), revision:doc.version });
export function envelope(Model,user,header,items=[],status='OPEN',note) {return newBusinessDocument(Model,user,header,items,status,note);}
const legacyCartonCode = code => ['box', 'thung', 'thùng', 'hop'].includes(code?.trim().toLowerCase());

export async function returnUnitCode(code, productId, lotId, session) {
 if (!legacyCartonCode(code) || await findUom(code, session, { required: false })) return code;
 return await cartonUnitCode({ _id: productId }, lotId && { _id: lotId }, null, session,
  { required: false, activeOnly: true }) ?? code;
}

export async function returnPackagingSnapshot(snapshot, productId, lotId, session) {
 const packageUnit = await returnUnitCode(snapshot?.packageUnit, productId, lotId, session);
 if (!snapshot || packageUnit === snapshot.packageUnit) return snapshot;
 return { ...(snapshot.toObject?.() ?? snapshot), packageUnit };
}

export async function returnDocumentUnits({enteredUnit,baseUnitSnapshot,packagingSnapshot,productId,lotId},session) {
 return {
  enteredUnit: await returnUnitCode(enteredUnit, productId, lotId, session),
  baseUnitSnapshot: await returnUnitCode(baseUnitSnapshot, productId, lotId, session),
  packagingSnapshot: await returnPackagingSnapshot(packagingSnapshot, productId, lotId, session),
 };
}

export function copy(sourceItem,quantity,lineNo=1,extra={}) {
 const amount=exact(quantity),factor=exact(sourceItem.baseUnitsPerUnit),entered=amount.div(factor);
 if(!amount.gt(0)||!entered.mul(factor).eq(amount)||entered.decimalPlaces()>6) throw validationError('Lượng không biểu diễn chính xác theo quy đổi lịch sử');
 return {_id:newId(),lineNo,lineKind:'STANDARD',productId:sourceItem.productId,lotId:sourceItem.lotId,enteredUnit:sourceItem.enteredUnit,baseUnitSnapshot:sourceItem.baseUnitSnapshot,baseUnitsPerUnit:String(sourceItem.baseUnitsPerUnit),packagingSnapshot:sourceItem.packagingSnapshot,enteredQty:entered.toFixed(),qtyBase:amount.toFixed(),productNameSnapshot:sourceItem.productNameSnapshot,...extra};
}
export async function copyReturnLine(sourceItem, quantity, lineNo, extra, session) {
 const line = copy(sourceItem, quantity, lineNo, extra);
 return { ...line, ...await returnDocumentUnits(line, session) };
}

export function validateCartonQuantity(cartonQtyBase, qtyBase, perCarton) {
 const cartonQuantity = exact(cartonQtyBase ?? 0);
 if (cartonQuantity.isZero()) return;
 const cartonSize = exact(perCarton ?? 0);
 if (!cartonSize.gt(0) || cartonQuantity.gt(exact(qtyBase)) || !cartonQuantity.mod(cartonSize).isZero()) {
  throw validationError('Số lượng nguyên kiện không khớp với quy cách lô hoặc tổng số lượng');
 }
}

export async function fromBalance(balance,quantity,session,extra={}) {
 const batch=await m.ProductBatch.findById(balance.batchId).session(session),product=batch&&await m.Product.findById(batch.productId).session(session);
 if(!batch||!product?.isActive||batch.identificationStatus!=='VERIFIED'||(product.wholeBaseUnits&&!exact(quantity).isInteger()))throw validationError('Lô hoặc số lượng không hợp lệ');
 return {_id:newId(),lineNo:1,lineKind:'STANDARD',productId:product._id,lotId:batch._id,enteredUnit:product.baseUnit,baseUnitSnapshot:product.baseUnit,baseUnitsPerUnit:'1',enteredQty:String(quantity),qtyBase:String(quantity),productNameSnapshot:product.name,...extra};
}
export async function scoped(Model,id,user,session,permission) {
 if(permission)requirePermission(user,permission);
 const load=()=>Model.findById(id).session(session);
 const doc=Model===m.CustomerReturn && permission==='customer_return:read' && !session && currentRole(user)?.code==='WAREHOUSE'
  ? await shareRead(['warehouse-return',id,user.warehouseIds],load)
  : await load();
 if(!doc)throw notFoundError();
 let warehouse=doc.header?.warehouseId;
 if(!warehouse&&Model===m.CustomerRequest){const requests=await m.WarehouseIssueRequest.find({'header.customerRequestId':doc._id}).session(session);const accessible=requests.find(r=>canAccessWarehouse(user,r.header.requestedWarehouseId));warehouse=accessible?.header.requestedWarehouseId;}
 if(!warehouse&&Model===m.CustomerRequest){const requests=await m.WarehouseIssueRequest.find({'header.customerRequestId':doc._id}).session(session);warehouse=requests.find(r=>canAccessWarehouse(user,r.header.requestedWarehouseId))?.header.requestedWarehouseId;}
 if(!warehouse)throw notFoundError('Không xác định được kho của hồ sơ');
 requireWarehouseAccess(user,warehouse);
 if((Model===m.CustomerReturn||Model===m.SupplierReturn)&&doc.workflowStatus==='DRAFT'&&!doc.header.wasSubmitted&&!same(doc.createdBy,user._id))throw notFoundError();
 if(Model===m.CustomerReturn && hasPermission(user,'customer_return:create')&&!hasPermission(user,'customer_return:inspect')&&!same(doc.createdBy,user._id))throw notFoundError();
 return doc;
}
export const replay = Model => (id,user,session) => scoped(Model,id,user,session);
export async function evidence(doc,ids,session) {
 if(!ids?.length)throw validationError('Cần chứng cứ đã tải lên');
 const rows=await m.Attachment.find({_id:{$in:ids},ownerDocumentId:doc._id,status:'ATTACHED',accessCategory:'BUSINESS'}).session(session);
 if(rows.length!==new Set(ids.map(String)).size)throw validationError('Chứng cứ không thuộc hồ sơ hoặc chưa được lưu');
 return rows;
}
export async function itemById(Model,itemId,user,session) {
 const doc=await Model.findOne({'items._id':itemId}).session(session);if(!doc)throw notFoundError();
 if(doc.header?.warehouseId)requireWarehouseAccess(user,doc.header.warehouseId);
 return {doc,item:doc.items.id(itemId)};
}
export async function lockSource(doc,item,session) {
 const sourceKey=`${doc.constructor.collection.name}:${doc._id}:${item._id}`;
 await m.ReturnSourceLock.updateOne({sourceKey},{$setOnInsert:{sourceKind:doc.constructor.collection.name,sourceDocumentId:doc._id,sourceItemId:item._id},$inc:{version:1}},{session,upsert:true});
}
export const receivedClaim = claim => sum(claim.events.filter(event=>event.kind==='RECEIVED'),'quantityBase')
 .minus(sum(claim.events.filter(event=>event.kind==='RECEIPT_REVERSED'),'quantityBase'));
export const remainingClaim = claim => exact(claim.claimedQtyBase)
  .minus(receivedClaim(claim)).minus(sum(claim.events.filter(e => e.kind === 'RELEASED'), 'quantityBase'))
  .plus(sum(claim.events.filter(e => e.kind === 'REACQUIRED'), 'quantityBase'));

export function canSeeReturnPrices(user, resource) {
  const role = currentRole(user)?.code;
  return ['OWNER', 'ACCOUNTANT'].includes(role) || (resource === 'customer-returns' && role === 'SALES');
}

// A submitted request can only be replaced before warehouse work starts.
export function canResubmitReturn(doc) {
  if (doc.documentKind === 'SUPPLIER_RETURN') {
    if (doc.header.stockOrder) return ['PENDING_APPROVAL', 'READY'].includes(doc.workflowStatus);
    return ['PENDING_APPROVAL', 'AGREEMENT_PENDING'].includes(doc.workflowStatus)
      && !doc.agreements?.length && !doc.preDispatchInspections?.length;
  }
  return doc.documentKind === 'CUSTOMER_RETURN' && doc.header.intakeMode === 'DIRECT' &&
    ['PENDING_APPROVAL', 'OPEN'].includes(doc.workflowStatus) && !doc.pendingInspection && !doc.inspections?.length;
}

export function canWithdrawReturn(doc, user) {
  const supplier = doc.documentKind === 'SUPPLIER_RETURN';
  return same(doc.createdBy, user._id) &&
    hasPermission(user, supplier ? 'supplier_return:create' : 'customer_return:create') &&
    (supplier
      ? ['PENDING_APPROVAL','AGREEMENT_PENDING'].includes(doc.workflowStatus) && !doc.agreements?.length && !doc.preDispatchInspections?.length
      : doc.documentKind === 'CUSTOMER_RETURN' && ['OPEN','PENDING_APPROVAL'].includes(doc.workflowStatus) && !doc.inspections?.length && !doc.pendingInspection);
}
export function customerReturnPrice(sourceItem, order) {
 const snapshot = sourceItem?.salePriceSnapshot;
 if (!order || !order.currencyCode || snapshot?.unitSellingPrice == null
     || !exact(snapshot.unitSellingPrice).gt(0) || !exact(snapshot.baseUnitsPerSaleUnit ?? '0').gt(0)) return undefined;
 return { amount: String(snapshot.unitSellingPrice), unit: snapshot.saleUnit,
  baseUnitsPerUnit: String(snapshot.baseUnitsPerSaleUnit), currencyCode: order.currencyCode };
}

export async function customerReceivedQuantity(sourceLineId, session) {
 const claims = await m.ReturnQuantityClaim.find({ sourceLineId, claimKind: 'CR' }).select('events').session(session);
 return claims.reduce((total, claim) => total.plus(receivedClaim(claim)), exact('0'));
}

export async function claimTotal(sourceId,kind,session,excludeLines) {
 const claims=await m.ReturnQuantityClaim.find({sourceLineId:sourceId,claimKind:kind,...(excludeLines && {requestLineId:{$nin:excludeLines}})}).session(session);
  // Received claims remain charged to the original source; released portions can only be used again after reacquisition.
 return claimedQuantity(claims);
}

export function claimedQuantity(claims) {
 return claims.reduce((n,c)=>n.plus(exact(c.claimedQtyBase)
  .minus(sum(c.events.filter(e=>e.kind==='RELEASED'),'quantityBase'))
  .plus(sum(c.events.filter(e=>e.kind==='REACQUIRED'),'quantityBase'))),exact('0'));
}
export async function reacquireClaim(itemId,quantity,document,user,session) {
 const claim=await m.ReturnQuantityClaim.findOne({requestLineId:itemId}).session(session);
 if(!claim||!exact(quantity).gt(0))throw validationError('Không có hạn mức đã giải phóng để cấp lại');
 const released=sum(claim.events.filter(e=>e.kind==='RELEASED'),'quantityBase');
 const reacquired=sum(claim.events.filter(e=>e.kind==='REACQUIRED'),'quantityBase');
 if(exact(quantity).gt(released.minus(reacquired)))throw validationError('Hạn mức đã giải phóng không còn đủ để cấp lại');
 const before=claim.version;
 claim.events.push({kind:'REACQUIRED',quantityBase:String(quantity),sourceRef:ref(document),performedBy:user._id,performedAt:new Date()});
 claim.version++;
 await claim.validate();
 const result=await m.ReturnQuantityClaim.updateOne({_id:claim._id,version:before},{$set:{events:claim.events},$inc:{version:1}},{session});
 if(result.matchedCount!==1)throw versionConflict();
 return claim;
}
export async function resolveClaim(itemId,quantity,kind,document,user,session) {
 const claim=await m.ReturnQuantityClaim.findOne({requestLineId:itemId}).session(session);
 if(!claim||exact(quantity).gt(kind==='RECEIPT_REVERSED'?receivedClaim(claim):remainingClaim(claim)))throw validationError('Vượt hạn mức trả còn lại');
 const before=claim.version;claim.events.push({kind,quantityBase:String(quantity),sourceRef:ref(document),performedBy:user._id,performedAt:new Date()});claim.version++;
 await claim.validate();const result=await m.ReturnQuantityClaim.updateOne({_id:claim._id,version:before},{$set:{events:claim.events},$inc:{version:1}},{session});if(result.matchedCount!==1)throw versionConflict();
}
export async function activeSourceTransactions(doc,session) {
 const roots=await m.StockTransaction.find({sourceId:doc._id,reversedTransactionId:{$exists:false}}).session(session);
 const active=[];
 for(const root of roots){
  // Packing moves stock to staging under the same issue and line as the final dispatch.
  if(doc.documentKind==='GI_SUPPLIER_RETURN'&&['PACK_SR','UNPACK_SR'].includes(root.operation))continue;
  let isActive=true,current=root,seen=new Set();while(current){if(seen.has(String(current._id)))throw validationError('Lịch sử đảo có vòng lặp');seen.add(String(current._id));const next=await m.StockTransaction.findOne({reversedTransactionId:current._id}).session(session);if(!next)break;isActive=!isActive;current=next;}if(isActive)active.push(root);}
 return active;
}
export async function supplierSourceAvailable(doc, itemId, session) {
 const posted = await effectivePosted(doc, itemId, session);
 if (doc.documentKind !== 'CUSTODY_RECEIPT') return posted;
 return posted.minus(await custodyResolutionQuantity(doc, itemId, session, { includeCurrentDecision: true }));
}

// One reversal-chain snapshot for both the total and the lot breakdown in the picker.
export async function issueQuantities(doc,itemId) {
 const transactions=doc.workflowStatus==='POSTED'?await activeSourceTransactions(doc):[];
 return {
  posted:await effectivePosted(doc,itemId,undefined,transactions),
  lots:await postedIssueLots(doc,itemId,undefined,transactions),
 };
}
export async function effectivePosted(doc,itemId,session,transactions) {
 if(doc.workflowStatus!=='POSTED')return exact('0');
 const roots=transactions??await activeSourceTransactions(doc,session);
 let total=exact('0');
 for(const root of roots)total=total.plus(sum(root.movements.filter(x=>same(x.sourceLineId,itemId)&&(['GI_SALE','GI_SUPPLIER_RETURN'].includes(doc.documentKind)?x.fromBalanceId:x.toBalanceId)),'quantityBase'));
 return total;
}
export function commonLotPackaging(lots) {
 const first=lots?.[0];
 if(!first?.baseUnitsPerPackage || !lots.every(lot=>lot.baseUnitsPerPackage!=null &&
  exact(lot.baseUnitsPerPackage).eq(first.baseUnitsPerPackage) && lot.packageUnit===first.packageUnit)) return {};
 return {baseUnitsPerPackage:first.baseUnitsPerPackage,packageUnit:first.packageUnit};
}

export async function postedIssueLots(doc,itemId,session,transactions,context) {
 if(doc.workflowStatus!=='POSTED')return [];
 const item=doc.items.id(itemId);
 const totals=new Map();
 for(const transaction of transactions??await activeSourceTransactions(doc,session))for(const movement of transaction.movements.filter(row=>same(row.sourceLineId,itemId)&&row.fromBalanceId)){
  const key=String(movement.fromBalanceId);totals.set(key,(totals.get(key)??exact('0')).plus(String(movement.quantityBase)));
 }
 const balances=context ? [...totals.keys()].map(id=>context.balances.get(id)).filter(Boolean)
  : await m.InventoryBalance.find({_id:{$in:[...totals.keys()]}}).select('batchId').session(session);
 const batches=context?.batches ?? await m.ProductBatch.find({_id:{$in:balances.map(row=>row.batchId).filter(Boolean)}}).select('productId manufacturerLot piecesPerCarton').session(session);
 const byLot=new Map();
 for(const balance of balances){if(!balance.batchId)continue;const batch=batches.find(row=>same(row._id,balance.batchId));if(!batch)continue;const key=String(balance.batchId);byLot.set(key,(byLot.get(key)??exact('0')).plus(totals.get(String(balance._id))??'0'));}
 if(!byLot.size&&item?.lotId){
  const batch=context ? batches.find(row=>same(row._id,item.lotId)) : await m.ProductBatch.findById(item.lotId).select('productId manufacturerLot piecesPerCarton').session(session);
  const quantity=await effectivePosted(doc,itemId,session,transactions);
  if(batch&&quantity.gt(0)){if(!context)batches.push(batch);byLot.set(String(item.lotId),quantity);}
 }
 const result=[];
 for(const [lotId,quantityBase] of byLot){
  const lot=batches.find(row=>String(row._id)===lotId);
  const cartonSize=(item&&same(item.lotId,lotId)?item.packagingSnapshot?.baseUnitsPerPackage:undefined)??lot?.piecesPerCarton;
  const packageUnit=cartonSize==null ? undefined :
   (same(item?.lotId,lotId) ? item?.packagingSnapshot?.packageUnit : undefined) ??
   await cartonUnitCode({_id:lot.productId},lot,null,session,{required:false,cartonConversions:context?.cartonConversions});
  result.push({lotId,manufacturerLot:lot?.manufacturerLot??'—',quantityBase:quantityBase.toFixed(),
   ...(cartonSize!=null&&{baseUnitsPerPackage:String(cartonSize),packageUnit})});
 }
 return result.sort((a,b)=>a.manufacturerLot.localeCompare(b.manufacturerLot)||a.lotId.localeCompare(b.lotId));
}
export async function committedCustomerReturnLot(sourceLineId,lotId,session,excludeReturnId) {
 const docs=await m.CustomerReturn.find({'items.details.originalIssueLineId':sourceLineId,'items.lotId':lotId,...(excludeReturnId && {_id:{$ne:excludeReturnId}})}).select('items').session(session);
 const lineIds=docs.flatMap(doc=>doc.items.filter(item=>same(item.details?.originalIssueLineId,sourceLineId)&&same(item.lotId,lotId)).map(item=>item._id));
 const claims=await m.ReturnQuantityClaim.find({requestLineId:{$in:lineIds},claimKind:'CR'}).session(session);
 return claims.reduce((total,claim)=>total.plus(exact(claim.claimedQtyBase).minus(sum(claim.events.filter(event=>event.kind==='RELEASED'),'quantityBase')).plus(sum(claim.events.filter(event=>event.kind==='REACQUIRED'),'quantityBase'))),exact('0'));
}
export async function undeliveredReturnedQuantity(itemId,session) {
 const receipts=await m.FailedDeliveryReceipt.find({workflowStatus:'POSTED','items.details.salesIssueLineId':itemId}).session(session);let total=exact('0');
 for(const receipt of receipts)for(const row of receipt.items.filter(i=>same(i.details.salesIssueLineId,itemId)))total=total.plus(await effectivePosted(receipt,row._id,session));
 return total;
}
export function standaloneSaleReturnAllowance(issued,undelivered,openFailedDelivery) {
 const available=exact(issued).minus(String(undelivered)).minus(String(openFailedDelivery));return available.gt(0)?available:exact('0');
}
export async function issueSource(itemId,user,session,{allowWarehouseCreatedStandalone=false}={}) {
 const {doc,item}=await itemById(m.SalesGoodsIssue,itemId,user,session);
 if(doc.header.fulfillmentMode==='DIRECT'){
  const crq=await m.CustomerRequest.findById(doc.header.customerRequestId).session(session),crqItem=crq?.items.id(item.customerRequestItemId);
  if(!crqItem||!same(crqItem.productId,item.productId))throw validationError('Dòng phiếu xuất không khớp yêu cầu khách hàng');
  if(user.roleId?.code==='SALES'&&!same(crq.createdBy,user._id))throw notFoundError();
  await lockSource(doc,item,session);
  return {doc,item,crq,crqItem,issued:await effectivePosted(doc,itemId,session),delivered:sum((doc.customerReceipts||[]).filter(r=>same(r.issueLineId,itemId)),'quantityBase')};
 }
 if(doc.documentKind==='GI_SALE'&&doc.header.issueKind==='SALE'&&doc.header.referenceNo&&!doc.header.customerRequestId){
  if(user.roleId?.code==='SALES'&&!same(doc.createdBy,user._id)&&!(allowWarehouseCreatedStandalone&&hasPermission(user,'customer_return:create')))throw notFoundError();
  await lockSource(doc,item,session);
  return {doc,item,issued:await effectivePosted(doc,itemId,session),customerName:doc.header.customerName,customerPhone:doc.header.customerPhone,standaloneSale:true};
 }
 const od=await m.DeliveryOrder.findOne({'items._id':item.details.outboundDeliveryLineId}).session(session);
 const odItem=od?.items.id(item.details.outboundDeliveryLineId);
 const wir=odItem&&await m.WarehouseIssueRequest.findOne({'items._id':odItem.details.issueRequestLineId}).session(session);
 const wirItem=wir?.items.id(odItem.details.issueRequestLineId);
 const crq=wirItem&&await m.CustomerRequest.findById(wir.header.customerRequestId).session(session);
 const crqItem=crq?.items.id(wirItem.details.customerRequestLineId);
 if(!crqItem||!same(od.header.issueRequestId,wir._id)||![odItem,wirItem,crqItem].every(i=>same(i.productId,item.productId)))throw validationError('Chuỗi CRQ/WIR/OD/GI không hợp lệ');
 await lockSource(doc,item,session);
 const issued=await effectivePosted(doc,itemId,session);
 const delivered=sum(crq.deliveryConfirmations.filter(c=>c.workflowStatus==='CONFIRMED').flatMap(c=>c.items).filter(i=>same(i.details.salesIssueLineId,itemId)));
 return {doc,item,od,odItem,wir,wirItem,crq,crqItem,issued,delivered};
}
export async function takeStock(balanceId,quantity,itemId,posting,user,session,{reservationDocumentId,allowOpening=false,captureReversal=false}={}) {
 const ctx=await sourceContext(balanceId,session),{balance,location,product}=ctx;
 if(!location)throw validationError('Tồn nguồn không nằm trong ô kho');requireWarehouseAccess(user,location.warehouseId);await guardLocations([location._id],session);
 const amount=exact(quantity),before=exact(balance.quantityBase);
 if(!amount.gt(0)||(product.wholeBaseUnits&&!amount.isInteger()))throw validationError('Lượng thực hiện không hợp lệ');
 const reservations=await m.StockReservation.find({balanceId}).session(session);
 const own=reservations.filter(r=>same(r.demandRef.documentId,reservationDocumentId)),other=reservations.filter(r=>!same(r.demandRef.documentId,reservationDocumentId));
 const pending=await unreservedPendingTaskQuantity(balanceId,session);
 if(amount.plus(sum(other.map(r=>({qtyBase:remainingReservation(r)})))).plus(pending).gt(before))throw validationError('Không đủ tồn tự do');
 const {kept,taken}=splitPortions(balance.packagingPortions,amount,user._id,{allowOpening});balance.quantityBase=before.minus(amount).toFixed();
 // Keep subdocument identity when consuming an earlier arrival, as moveStock does.
 retainPortions(balance,kept);
 await balance.validate();
 // The document is validated above; native persistence preserves each retained
 // portion's timestamps instead of applying array-replacement timestamps.
 const result=await m.InventoryBalance.collection.updateOne({_id:balance._id,version:balance.version},{$set:{quantityBase:balance.quantityBase,packagingPortions:balance.packagingPortions.map(portion=>portion.toObject()),updatedAt:new Date()},$inc:{version:1}},{session});if(result.matchedCount!==1)throw versionConflict();
 const dispatchReservations=[];
 let consume=amount;for(const r of own){const available=remainingReservation(r),q=available.lt(consume)?available:consume;if(!q.gt(0))continue;const result=await m.StockReservation.updateOne({_id:r._id,version:r.version},{$set:{consumedQty:exact(r.consumedQty).plus(q).toFixed()},$inc:{version:1}},{session});if(result.matchedCount!==1)throw versionConflict();consume=consume.minus(q);if(captureReversal)dispatchReservations.push({reservationId:r._id,quantity:q.toFixed()});}
 posting.movements.push({transactionId:posting._id,lineNo:posting.movements.length+1,sourceLineId:itemId,fromBalanceId:balance._id,quantityBase:amount.toFixed(),fromBefore:before.toFixed(),fromAfter:balance.quantityBase,...(captureReversal&&{dispatchReservations,dispatchPortions:taken})});
 return {ctx,portions:taken};
}
export async function postIn(doc,item,user,session,posting,{locationId,qualityCode,ownerType='STORE',ownerId=null,portions}={},{restoreBalanceId}={}) {
 const loc=await locationAt(locationId,doc.header.warehouseId,qualityCode==='GOOD'?[...INBOUND_LOCATION_TYPES,'STORAGE','CUSTODY']:['QUARANTINE','CUSTODY'],session);
 if(ownerType==='STORE'&&loc.locationType==='CUSTODY')throw validationError('Hàng sở hữu không nhập vào ô giữ hộ');
 await guardLocations([loc._id],session);
 const balance=await balanceAt({type:'LOCATION',locationId:loc._id},{batchId:item.lotId,ownerType,ownerId},qualityCode,session);
 await receiveStock(balance,item,portions,posting,user,session,undefined,{restorePartialDispatch:restoreBalanceId!=null&&same(balance._id,restoreBalanceId)});
 await verifyCapacity([loc._id],session,[loc._id]);return balance;
}
export async function savePosted(doc,posting,user,session) {
 await posting.save({session});doc.stockTransactionId=posting._id;doc.postedBy=user._id;doc.postedAt=new Date();doc.workflowStatus='POSTED';if(doc.isNew)await doc.save({session});else return saveVersion(doc,doc.version,session);return doc;
}
export async function assertWholeQuantity(productId, quantity, session) {
 const product = await m.Product.findById(productId).select('wholeBaseUnits').session(session);
 if (!product || product.wholeBaseUnits && !exact(quantity).isInteger()) throw validationError('Số lượng phải nguyên theo đơn vị gốc của sản phẩm');
}
