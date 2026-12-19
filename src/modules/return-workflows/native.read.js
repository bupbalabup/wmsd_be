import { shareRead } from './share-read.js';
import { appendAudit } from '../../shared/utils/audit.js';
import { receiptChanges } from '../goods-receipts/other-receipt-history.js';
import { issueSource as readableIssue } from '../goods-issues/goods-issue.service.js';
import { quantityProgress } from './quantity-progress.js';
import { activeReturnLines, correctionState, multiArrival, pendingCorrection, unarrivedLines } from './customer-arrivals.js';
import { redactPrices } from '../../shared/utils/redact-prices.js';
import { createHash } from 'node:crypto';
import * as s from './native.shared.js';
import { inspectFile, evidenceStorage } from '../../shared/utils/evidence-storage.js';
import { currentRole, rolePermissions } from '../../shared/utils/userRole.js';
import { stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { cartonUnitCode } from '../../shared/utils/conversions.js';
const {m,serialize,scoped,hasPermission,requirePermission,requireWarehouseAccess,canAccessWarehouse,notFoundError,validationError,same,exact,newId,source,ref,command,saveVersion,checkVersion}=s;
const rootEntries=[[m.SalesGoodsIssue,'goods_issue:read'],...Object.values(s.resources),[m.SupplierReturnIssue,'supplier_return:read'],[m.CustodyRelease,'supplier_return:read'],[m.PurchaseOrder,'external_reference:create'],[m.PurchaseReceipt,'goods_receipt_inspection:read'],[m.CustomerReturnReceipt,'customer_return:read'],[m.FailedDeliveryReceipt,'failed_delivery:read'],[m.OtherGoodsReceipt,'goods_receipt_other:read'],[m.CustomerRequest,'external_reference:create']];
const scope=user=>currentRole(user)?.code==='OWNER'?{}:{'header.warehouseId':{$in:user.warehouseIds??[]}};
export async function parent(user,id,session,write=false){
 const sales=currentRole(user)?.code==='SALES';
 for(const [Model,permission] of rootEntries){const found=await Model.exists({_id:id}).session(session);if(!found)continue;
  if (Model === m.OtherGoodsReceipt) requirePermission(user, permission);
  if(!hasPermission(user,permission)&&!hasPermission(user,'stock_movement:read'))requirePermission(user,permission);const doc=await scoped(Model,id,user,session);if(Model===m.SalesGoodsIssue&&sales){const order=doc.header.customerRequestId&&await m.CustomerRequest.findById(doc.header.customerRequestId).session(session);if(!order||!same(order.createdBy,user._id))throw notFoundError();}
  if(write){const permissions=Model===m.SalesGoodsIssue?['goods_issue:post','delivery_confirmation:confirm','failed_delivery:post']:Model===m.DefectReport?['defect:create','defect:execute']:Model===m.CustomerReturn?['customer_return:create','customer_return:inspect','customer_return:post']:Model===m.FailedDelivery?['failed_delivery:inspect','failed_delivery:post']:Model===m.OtherGoodsReceipt?(doc.workflowStatus==='POSTED'?['goods_receipt_other:reverse']:['goods_receipt_other:create']):Model===m.SupplierReturn?['supplier_return:create','supplier_return:record_agreement','supplier_return:dispatch']:['external_reference:create'];if(!permissions.some(p=>hasPermission(user,p)))throw new s.ApiError(403,'Không có quyền ghi chứng cứ');}
  return doc;
 }throw notFoundError();
}
const canSeeReturnPrices=(user,resource)=>{
 const role=currentRole(user)?.code;
 return ['OWNER','ACCOUNTANT'].includes(role)||(resource==='customer-returns'&&role==='SALES');
};
const presentReturn=(user,resource,doc)=>canSeeReturnPrices(user,resource)?doc:redactPrices(doc);
export async function list(user,resource,query){
 const [Model,permission]=s.resources[resource];requirePermission(user,permission);const filter={...scope(user)};
 if(resource==='customer-returns'&&hasPermission(user,'customer_return:create')&&!hasPermission(user,'customer_return:inspect'))filter.createdBy=user._id;
 if(query.warehouseId){requireWarehouseAccess(user,query.warehouseId);filter['header.warehouseId']=query.warehouseId;}
 if((query.plannedFrom||query.plannedTo)&&['customer-returns','supplier-returns'].includes(resource)){
  filter['header.plannedDate']={
   ...(query.plannedFrom&&{$gte:query.plannedFrom}),...(query.plannedTo&&{$lte:query.plannedTo}),
  };
 }
 if(query.status)filter.workflowStatus={$in:query.status};if(query.supplierId)filter['header.supplierId']=query.supplierId;
 if(query.search){
  const match={$regex:query.search.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),$options:'i'};
  filter.$or=[{documentNo:match},{note:match},{'header.agreementReference':match}];
  if(resource==='customer-returns')filter.$or.push(
   {'items.sources':{$elemMatch:{subjectCollection:'sales_goods_issues',relationCode:'RETURN_SOURCE',documentId:match}}},
   {'items.details.reason':match},
  );
 }
 if(query.lotId)filter['items.lotId']=query.lotId;if(query.hasEvidence)filter['evidenceIds.0']={$exists:query.hasEvidence==='yes'};
 if(query.unresolvedOnly){
  const ended=resource==='supplier-returns'?['CLOSED','COMPLETED','REFUSED']:['CLOSED','COMPLETED'];
  filter.workflowStatus=query.unresolvedOnly==='yes'?{...filter.workflowStatus,$nin:ended}
   :{$in:query.status?.filter(status=>ended.includes(status))??ended};
 }
 if(query.disposition)filter['resolutionPlans.items.details.outcome']=query.disposition;
 if(query.sourceKind)filter['header.sourceKind']=query.sourceKind;
 if(query.locationId){const points=await m.StockHoldingPoint.find({locationId:query.locationId});const balances=await m.InventoryBalance.find({holdingPointId:{$in:points.map(p=>p._id)}});filter['items.balanceId']={$in:balances.map(b=>b._id)};}
 if(query.ownerPartyId)filter.items={$elemMatch:{ownerId:query.ownerPartyId}};
 if (query.receivable === 'true' && ['customer-returns', 'failed-deliveries'].includes(resource)) {
  if (resource === 'customer-returns') filter['decisions.decisionId'] = { $exists: true };
  const eligible = resource === 'customer-returns' ? ['ACCEPTED', 'PARTIAL'] : ['INSPECTED', 'PARTIAL'];
  const states = query.status?.filter(status => eligible.includes(status)) ?? eligible;
  filter.workflowStatus = { $in: states };
 }
 const page=query.page??1,limit=query.limit??25;
 const compact=['customer-returns','supplier-returns'].includes(resource)&&query.compact==='true';
 const load=async()=>{
  const queryRows=Model.find(filter).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit);
  if(compact)queryRows.select('_id documentNo workflowStatus createdAt note header.customerName header.plannedDate header.supplierId').lean();
  if(resource!=='customer-returns'||page!==1)return Promise.all([queryRows,Model.countDocuments(filter)]);
  const rows=await queryRows;
  const total=rows.length<limit?rows.length:await Model.countDocuments(filter);
  return [rows,total];
 };
 const present=async()=>{
  const [items,total]=await load();
  if(resource==='supplier-returns'&&items.length){
   const suppliers=await m.Supplier.find({_id:{$in:items.map(item=>item.header.supplierId).filter(Boolean)}}).select('name').lean();
   const names=new Map(suppliers.map(row=>[String(row._id),row.name]));
   return {items:items.map(item=>({...presentReturn(user,resource,serialize(item)),counterpartyName:names.get(String(item.header.supplierId))})),total,page,limit};
  }
  return {items:items.map(item=>presentReturn(user,resource,serialize(item))),total,page,limit};
 };
 return resource==='customer-returns'
  ? shareRead(['return-list',filter,page,limit,compact,canSeeReturnPrices(user,resource)],present) : present();
}
async function receivableLines(resource, doc, related) {
  if (resource === 'customer-returns' && ['ACCEPTED', 'PARTIAL'].includes(doc.workflowStatus)) {
    const approval = await m.ApprovalHistory.findById(doc.decisions.at(-1)?.decisionId).lean();
    if (!approval) return [];
    const posted = related.filter(row => row.documentKind === 'CUSTOMER_RETURN' && row.workflowStatus === 'POSTED').flatMap(row => row.items);
    return (approval.reviewedContent.items ?? []).flatMap(item => {
      const inspection = doc.inspections.filter(row => same(row.returnLineId, item._id)).at(-1);
      if (!inspection || !same(inspection._id, item.inspection?._id)) return [];
      const received = s.sum(posted.filter(row => row.sources.some(ref => same(ref.itemId, item._id))));
      const remaining = exact(item.approvedQtyBase).minus(received);
      if (!remaining.gt(0)) return [];
      const allowedQualities = inspection.portions.some(row => row.damageCause !== 'NONE') ? ['DAMAGED', 'BLOCKED'] : ['GOOD', 'DAMAGED', 'BLOCKED'];
      return [{ lineId: item._id, remainingQtyBase: remaining.toFixed(), allowedQualities }];
    });
  }
  if (resource === 'failed-deliveries' && ['INSPECTED', 'PARTIAL'].includes(doc.workflowStatus)) {
    const sourceIds = new Set(doc.items.map(item => String(item._id)));
    const inspections = related.filter(row => row.documentKind === 'INSPECTION' && row.workflowStatus === 'CONFIRMED')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b._id).localeCompare(String(a._id)));
    const posted = related.filter(row => row.documentKind === 'FAILED_DELIVERY' && row.workflowStatus === 'POSTED').flatMap(row => row.items);
    const latest = new Map();
    for (const row of inspections.flatMap(doc => doc.items)) {
      const { inspectedSourceLineId, qualityCode } = row.details ?? {};
      const key = [inspectedSourceLineId, qualityCode].join(':');
      if (sourceIds.has(inspectedSourceLineId) && !latest.has(key)) latest.set(key, row);
    }
    const claims = await m.ReturnQuantityClaim.find({ requestLineId: { $in: doc.items.map(row => row._id) } }).lean();
    return [...latest.values()].flatMap(row => {
      const lineId = row.details.inspectedSourceLineId;
      const received = s.sum(posted.filter(item => same(item.details?.inspectionLineId, row._id)));
      const claim = claims.find(claim => same(claim.requestLineId, lineId));
      const remaining = exact(row.qtyBase).minus(received);
      if (!claim || !remaining.gt(0) || !s.remainingClaim(claim).gt(0)) return [];
      const limit = s.remainingClaim(claim);
      return [{ lineId, remainingQtyBase: (remaining.lt(limit) ? remaining : limit).toFixed(),
        allowedQualities: [row.details.qualityCode], packagingCondition: row.details.packagingCondition }];
    });
  }
  return [];
}
async function customerReturnLinks(user, doc) {
 const sourceIds = new Set(doc.items.flatMap(item => (item.sources || []).filter(link => link.subjectCollection === m.SalesGoodsIssue.collection.name).map(link => String(link.documentId))));
 const issues = [], orders = new Map();
 for (const id of sourceIds) {
  try {
   const { issue, order } = await readableIssue(user, id);
   if (!same(issue.header.warehouseId,doc.header.warehouseId)) continue;
   if (hasPermission(user,'goods_issue:read')) issues.push({ id, documentNo: issue.documentNo });
   if (order && hasPermission(user,'customer_request:read')) orders.set(String(order._id), { id: String(order._id), documentNo: order.documentNo });
  } catch (error) {
   if (![400,403,404].includes(error.statusCode)) throw error;
  }
 }
 return { sourceIssues: issues, sourceOrders: [...orders.values()] };
}
async function supplierReturnReferences(user, doc) {
 const sources = doc.items.flatMap(item => item.sources ?? []);
 const [store, custody, people] = await Promise.all([
  ...[m.PurchaseReceipt, m.CustodyReceipt].map(Model => hasPermission(user, 'goods_receipt_inspection:read')
   ? Model.find({_id:{$in:sources.filter(link=>link.subjectCollection===Model.collection.name).map(link=>link.documentId)},
     'header.warehouseId':doc.header.warehouseId}).select('documentNo').lean() : []),
  m.User.find({_id:{$in:doc.agreements.map(row=>row.verifiedBy).filter(Boolean)}}).select('fullName username').lean(),
 ]);
 const names = new Map(people.map(person => [String(person._id), person.fullName || person.username]));
 const sourceDocuments = [
  ...store.map(source => ({id:String(source._id),documentNo:source.documentNo,kind:'PURCHASE'})),
  ...custody.map(source => ({id:String(source._id),documentNo:source.documentNo,kind:'CUSTODY_RECEIPT'})),
 ];
 const agreements = doc.agreements.map(row => ({...serialize(row),verifiedByName:names.get(String(row.verifiedBy))}));
 return { sourceDocuments, agreements };
}
export async function detail(user,resource,id){
 const [Model,permission]=s.resources[resource],doc=await scoped(Model,id,user,undefined,permission);
 const isReturnRequest=resource==='customer-returns'||resource==='supplier-returns';
 const relatedFilter={...scope(user),$or:[{'items.sources.documentId':doc._id},{'sources.documentId':doc._id},{'header.returnId':doc._id},{'header.supplierReturnId':doc._id},{'header.planId':{$in:(doc.resolutionPlans??[]).map(p=>p._id)}}]};
 const load=()=>Promise.all([
  Promise.all([m.StockScrapRecord,m.StockQualityChange,m.CustomerReturnReceipt,m.FailedDeliveryReceipt,m.SupplierReturnIssue,m.CustodyReceipt,m.CustodyRelease,m.GoodsInspection].map(Related=>Related.find(relatedFilter))),
  isReturnRequest ? m.StockReversal.find({'sources.documentId':doc._id,'header.warehouseIds':doc.header.warehouseId}) : [],
  resource==='customer-returns' && doc.decisions.at(-1)?.decisionId ? m.ApprovalHistory.findById(doc.decisions.at(-1).decisionId).lean() : undefined,
  isReturnRequest && m.ApprovalHistory.findOne({
   subjectType:doc.constructor.collection.name,subjectId:doc._id,decisionScope:resource==='supplier-returns'?'SUPPLIER_RETURN_REQUEST':'CUSTOMER_RETURN_REQUEST',
  }).sort({subjectRevision:-1}).select('decision reason decidedAt').lean(),
  m.Attachment.find({ownerDocumentId:doc._id,status:'ATTACHED',accessCategory:'BUSINESS'}).select('-storageKey -checksum -uploadSessionId'),
  m.AuditLog.find({subjectId:doc._id}).sort({createdAt:1}).select('-changes'),
  ['customer-returns','failed-deliveries'].includes(resource) && m.Warehouse.findById(doc.header.warehouseId).select('name').lean(),
 ]);
 const customerLinks=()=>currentRole(user)?.code==='WAREHOUSE'
  ? shareRead(['warehouse-return-links',doc._id,doc.version,scope(user)],()=>customerReturnLinks(user,doc))
  : customerReturnLinks(user,doc);
 const [[groups,reversals,approval,requestReview,attachments,history,warehouse],links]=await Promise.all([
  resource==='customer-returns'?shareRead(['return-detail',doc._id,doc.version,relatedFilter],load):load(),
  resource==='customer-returns'?customerLinks():{},
 ]);
 const related=groups.flat().concat(reversals).map(serialize);
 const progress = ['customer-returns', 'supplier-returns', 'defects'].includes(resource) ? quantityProgress(resource, doc, related, approval) : [];
 const supplier = resource === 'supplier-returns' && doc.header.supplierId && await m.Supplier.findById(doc.header.supplierId).select('name').lean();
 const relatedStocktake = resource==='supplier-returns' && doc.header.relatedStocktakeId &&
  hasPermission(user,'stocktake:read') && await m.Stocktake.findOne({_id:doc.header.relatedStocktakeId,'header.warehouseId':doc.header.warehouseId})
   .select('documentNo').lean();
 const supplierBins=new Map();
 const supplierPhysical=new Map();
 if(resource==='supplier-returns'){
  const balances=await m.InventoryBalance.find({_id:{$in:doc.items.map(item=>item.details.sourceBalanceId).filter(Boolean)}}).select('holdingPointId quantityBase').lean();
  const points=await m.StockHoldingPoint.find({_id:{$in:balances.map(balance=>balance.holdingPointId)}}).select('locationId').lean();
  const locations=await m.WarehouseLocation.find({_id:{$in:points.map(point=>point.locationId).filter(Boolean)},warehouseId:doc.header.warehouseId}).select('code').lean();
  const locationById=new Map(locations.map(location=>[String(location._id),location.code]));
  const binByPoint=new Map(points.map(point=>[String(point._id),locationById.get(String(point.locationId))]));
  for(const balance of balances){
   supplierBins.set(String(balance._id),binByPoint.get(String(balance.holdingPointId)));
   supplierPhysical.set(String(balance._id),String(balance.quantityBase));
  }
 }
 const customerInspectionState = resource === 'customer-returns' ? {
  hasPendingReassessment: Boolean(doc.pendingInspection?.reassess),
  ...(multiArrival(doc)&&{arrivalLineIds:unarrivedLines(doc).map(item=>String(item._id)),
   correctionInProgress:Boolean(pendingCorrection(doc)),
   inspectionCorrection:hasPermission(user,'customer_return:inspect') ? correctionState(doc,related.filter(row=>row.documentKind==='CUSTOMER_RETURN')) : undefined,
   canShortClose:doc.workflowStatus==='OPEN'&&!doc.pendingInspection&&!pendingCorrection(doc)&&unarrivedLines(doc).length>0&&hasPermission(user,'customer_return:accept')}),
  canReassess: !multiArrival(doc)&&hasPermission(user, 'customer_return:inspect') &&
   ['INSPECTED', ...(doc.header.intakeMode === 'DIRECT' ? ['ACCEPTED', 'PARTIAL', 'REJECTED'] : [])].includes(doc.workflowStatus) &&
   (doc.header.intakeMode !== 'DIRECT' || (!doc.handbacks?.length && !related.some(row => row.documentKind === 'CUSTOMER_RETURN' && row.workflowStatus === 'POSTED'))),
 } : {};
 const canWithdraw=s.canWithdrawReturn(doc,user);
 const withdrawBlock=same(doc.createdBy,user._id)&&!canWithdraw
  ? resource==='customer-returns'&&['OPEN','INSPECTED','ACCEPTED','PARTIAL'].includes(doc.workflowStatus)&&
    (doc.pendingInspection||doc.inspections?.length)?'INSPECTION'
   : resource==='supplier-returns'&&['AGREEMENT_PENDING','READY','PARTIAL','DISPATCHED','ACKNOWLEDGED'].includes(doc.workflowStatus)&&
    doc.agreements?.length?'AGREEMENT':undefined
  : undefined;
 const activeLineIds=multiArrival(doc)?new Set(activeReturnLines(doc).map(item=>String(item._id))):undefined;
 const displayItems=[...doc.items,...related.flatMap(document=>document.items??[])];
 const lotIds=displayItems.map(item=>item.lotId).filter(Boolean);
 const productIds=displayItems.map(item=>item.productId);
 const displayData=async()=>{
  const [lots,products]=await Promise.all([
   m.ProductBatch.find({_id:{$in:lotIds}}).select('productId manufacturerLot piecesPerCarton'),
   m.Product.find({_id:{$in:productIds}}).select('wholeBaseUnits sku imageUrls'),
  ]);
  const lotPackageUnits=new Map();
  for(const lot of lots) if(displayItems.some(item=>same(item.lotId,lot._id)&&!item.packagingSnapshot?.packageUnit))
   lotPackageUnits.set(String(lot._id),await cartonUnitCode({_id:lot.productId},lot,null,null,{required:false}));
  return {lots,products,lotPackageUnits};
 };
 // Warehouse links depend on assigned warehouses. Sales also requires individual ownership.
 const [{lots,products,lotPackageUnits},references]=await Promise.all([
  resource==='customer-returns'?shareRead(['return-display',doc._id,doc.version,lotIds,productIds,displayItems.map(i=>i.packagingSnapshot?.packageUnit)],displayData):displayData(),
  resource==='supplier-returns'?supplierReturnReferences(user,doc):links,
 ]);
 const productById=new Map(products.map(product=>[String(product._id),product]));
 const lotById=new Map(lots.map(lot=>[String(lot._id),lot]));
 const itemDisplay=item=>{
  const product=productById.get(String(item.productId)),lot=lotById.get(String(item.lotId));
  const cartonSize=item.packagingSnapshot?.baseUnitsPerPackage??lot?.piecesPerCarton;
  return {productSku:product?.sku,productImageUrl:product?.imageUrls?.[0],lotCode:lot?.manufacturerLot,
    ...(cartonSize!=null&&{baseUnitsPerPackage:String(cartonSize)}),
    packageUnit:item.packagingSnapshot?.packageUnit??lotPackageUnits.get(String(item.lotId))};
 };
 for(const document of related) for(const item of document.items??[]) Object.assign(item,itemDisplay(item));
 const result={...serialize(doc),...references,requestReview:requestReview||undefined,canEditDraft:(doc.workflowStatus==='DRAFT'||isReturnRequest&&doc.workflowStatus==='REVISION_REQUIRED')&&same(doc.createdBy,user._id)&&hasPermission(user,resource==='supplier-returns'?'supplier_return:create':'customer_return:create'),warehouseName:warehouse?.name,counterpartyName:doc.header.customerName || supplier?.name,items:doc.items.map(item=>{
  const product=productById.get(String(item.productId));
  return {...serialize(item),...itemDisplay(item),sourceBinCode:supplierBins.get(String(item.details?.sourceBalanceId)),
    ...(resource==='supplier-returns'&&{sourcePhysicalQty:supplierPhysical.get(String(item.details?.sourceBalanceId))??'0'}),
    progress:progress.find(row=>row.lineId===String(item._id)),wholeBaseUnits:product?.wholeBaseUnits};
 }),...customerInspectionState,...(relatedStocktake&&{relatedStocktake:{id:String(relatedStocktake._id),documentNo:relatedStocktake.documentNo}}),canWithdraw,withdrawBlock,...(Model===m.DefectReport&&{unresolvedQty:doc.holds.filter(h=>h.status==='ACTIVE').reduce((n,h)=>n.plus(s.sum(h.allocations,'quantityBase').minus(s.sum(h.events,'quantityBase'))),exact('0')).toFixed()}),resolutionPlans: (doc.resolutionPlans ?? []).map(plan => ({...serialize(plan),items:plan.items.map(item=>({...serialize(item),remainingQtyBase:exact(item.approvedQtyBase ?? item.qtyBase).minus(s.sum(doc.inspections.filter(event=>same(event.itemId,item._id)),'quantityBase')).toFixed()}))})),relatedDocuments:related,receivableLines:await receivableLines(resource,doc,related),evidence:attachments.map(serialize),history:history.map(serialize)};if(activeLineIds){
  const retired=result.items.filter(item=>!activeLineIds.has(String(item._id)));
  result.items=result.items.filter(item=>activeLineIds.has(String(item._id)));
  if(retired.length)result.retiredInspectionLines=retired;
 }
 if(!hasPermission(user,'customer_return:inspect'))delete result.pendingInspection;return presentReturn(user,resource,result);
}
export async function listExternal(user,query){
 requirePermission(user,'external_reference:read');const filter=currentRole(user)?.code==='OWNER'?{}:{warehouseId:{$in:user.warehouseIds??[]}};
 if(query.search){const re=query.search.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');filter.$or=['sourceSystem','referenceNo','correlationId'].map(field=>({[field]:{$regex:re,$options:'i'}}));}
 if(query.status)filter.status={$in:query.status};const page=query.page??1,limit=query.limit??25;
 const [items,total]=await Promise.all([m.ExternalReference.find(filter).select('-items -evidenceIds').sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit),m.ExternalReference.countDocuments(filter)]);
 return {items:items.map(serialize),total,page,limit};
}
export async function options(user,{compact=false}={}){
 if(!Object.values(s.resources).some(([,p])=>hasPermission(user,p))&&!hasPermission(user,'external_reference:create'))throw new s.ApiError(403,'Không có quyền');
 const warehouseFilter={isActive:true,...(currentRole(user)?.code!=='OWNER'&&{_id:{$in:user.warehouseIds??[]}})};
 const warehouses=await shareRead(['return-warehouses',warehouseFilter],()=>m.Warehouse.find(warehouseFilter));
 if(compact)return {warehouses:warehouses.map(serialize),permissions:rolePermissions(user),locations:[],holdingPoints:[],balances:[],lots:[],customers:[],suppliers:[],sourceDocuments:[],sourceLines:[],holds:[]};
 const locations=await m.WarehouseLocation.find({warehouseId:{$in:warehouses.map(w=>w._id)},isActive:true});const points=await m.StockHoldingPoint.find({type:'LOCATION',locationId:{$in:locations.map(l=>l._id)}});const balances=await m.InventoryBalance.find({holdingPointId:{$in:points.map(p=>p._id)},quantityBase:{$gt:0}});
 // Stocktake-locked locations (any role) stay listed with lockedByStocktake; their balances are flagged, not selectable.
 // Rows are kept because a stocktake-sourced defect must still reference the counted balance.
 const frozen=await stocktakeLockedLocations(locations.map(l=>l._id)),frozenPoints=new Set(points.filter(p=>frozen.has(String(p.locationId))).map(p=>String(p._id)));
 const [lots,customers,suppliers]=await Promise.all([m.ProductBatch.find({identificationStatus:'VERIFIED'}).select('-calibre'),Promise.resolve([]),m.Supplier.find({status:'ACTIVE'}).select('code name')]);
 const sourceDocuments=[];if(hasPermission(user,'defect:create'))sourceDocuments.push(...await m.Stocktake.find(scope(user)).select('-resolutionPlans'));// historical resolution plans are not needed as defect sources
 if(hasPermission(user,'supplier_return:create')||hasPermission(user,'external_reference:create')){for(const Model of [m.PurchaseReceipt,m.CustodyReceipt,m.PurchaseOrder,m.SupplierReturnIssue])sourceDocuments.push(...await Model.find(scope(user)).select('-header.unitPurchasePrice'));}
 if(hasPermission(user,'customer_return:create')||hasPermission(user,'customer_return:inspect')||hasPermission(user,'failed_delivery:inspect')){const issues=await m.SalesGoodsIssue.find({...scope(user),workflowStatus:'POSTED'});for(const issue of issues){if(hasPermission(user,'customer_return:create')&&!hasPermission(user,'customer_return:inspect')&&!hasPermission(user,'failed_delivery:inspect')){const item=issue.items[0];if(!item)continue;const od=await m.DeliveryOrder.findOne({'items._id':item.details.outboundDeliveryLineId}),wir=od&&await m.WarehouseIssueRequest.findById(od.header.issueRequestId),crq=wir&&await m.CustomerRequest.findById(wir.header.customerRequestId);if(!crq||!same(crq.createdBy,user._id))continue;}sourceDocuments.push(issue);}}
 const defects=hasPermission(user,'supplier_return:create')?await m.DefectReport.find(scope(user)):[];const holds=defects.flatMap(d=>d.holds.filter(h=>h.status==='ACTIVE'&&!h.stocktakeId).flatMap(h=>h.allocations.map(a=>({_id:String(h._id),balanceId:String(a.balanceId),name:d.documentNo,qtyBase:String(a.quantityBase)}))));
 const historical=hasPermission(user,'customer_return:create')?await m.ExternalReference.find({referenceKind:'HISTORICAL_DELIVERY',status:'VERIFIED',warehouseId:{$in:warehouses.map(w=>w._id)}}):[];
 const historicalLines=historical.flatMap(d=>d.items.map(i=>({...serialize(i),documentId:String(d._id),qtyBase:String(i.eligibleQty),details:{historicalExternalLineId:String(i._id)}})));
 const sourceLines=sourceDocuments.flatMap(d=>d.items.map(i=>({...serialize(i),documentId:String(d._id)})));
 // Options never expose financial snapshots or internal attachment storage keys.
 const safe=value=>Array.isArray(value)?value.map(safe):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!['unitPurchasePrice','unitSellingPrice','lineAmount','orderAmount','totalAmount','salePriceSnapshot','storageKey','checksum'].includes(key)).map(([k,v])=>[k,safe(v)])):value;
 return safe({holds,warehouses:warehouses.map(serialize),locations:locations.map(l=>({...serialize(l),lockedByStocktake:frozen.has(String(l._id))})),balances:balances.map(b=>({...serialize(b),lockedByStocktake:frozenPoints.has(String(b.holdingPointId))})),holdingPoints:points.map(serialize),lots:lots.map(serialize),customers:customers.map(serialize),suppliers:suppliers.map(serialize),sourceDocuments:sourceDocuments.map(serialize),sourceLines:[...sourceLines,...historicalLines],permissions:rolePermissions(user)});
}
export async function storeFile(file){const type=await inspectFile(file);const stored=await evidenceStorage.upload(file.buffer,{public_id:`sep490/returns/${newId()}`,resource_type:type.resourceType,type:'authenticated',overwrite:false});if(stored.type!=='authenticated')throw validationError('Chưa xác nhận lưu riêng tư');return {storageKey:stored.public_id,checksum:createHash('sha256').update(file.buffer).digest('hex'),mediaType:type.mediaType,sizeBytes:file.buffer.length,originalName:file.originalname};}
export async function attachStored(doc,stored,user,session){
 const attachment=await new m.Attachment({...stored,ownerDocumentType:doc.constructor.collection.name,ownerDocumentId:doc._id,ownerRevision:doc.version,purpose:'RETURN_EVIDENCE',uploadedBy:user._id,uploadedAt:new Date(),accessCategory:'BUSINESS',status:'ATTACHED'}).save({session});doc.evidenceIds.addToSet(attachment._id);return attachment;
}
export async function uploadEvidence(user,id,file){
 const initial=await parent(user,id,undefined,true);
 if(initial.constructor===m.OtherGoodsReceipt&&!['DRAFT','POSTED'].includes(initial.workflowStatus))throw validationError('Chỉ gắn chứng cứ cho phiếu nhập khác ở trạng thái nháp hoặc đã ghi sổ');
 const stored=await storeFile(file);
 try {
   return await s.transaction(async session => {
     const doc = await parent(user,id,session,true);
     if (doc.documentKind === 'OTHER' && !['DRAFT','POSTED'].includes(doc.workflowStatus))
       throw validationError('Phiếu nhập khác không nhận chứng cứ ở trạng thái này');
     const attachment = await attachStored(doc,stored,user,session);
     const versionBefore = doc.version;
     const saved = await saveVersion(doc,versionBefore,session);
     if (saved.documentKind === 'OTHER') {
       await appendAudit({
         actorId: user._id, action: 'ATTACH_OTHER_EVIDENCE', entityType: 'goods_receipts',
         entityId: saved._id, warehouseIds: [saved.header.warehouseId], versionBefore,
         versionAfter: saved.version, changes: receiptChanges(saved), session,
       });
     }
     return serialize(attachment);
   });
 } catch(error){// A network/unknown-commit error can follow a committed attachment; retain that asset.
 if([400,403,404,409,422].includes(error.statusCode))await evidenceStorage.destroy(stored.storageKey,stored.mediaType==='application/pdf'?'raw':'image').catch(()=>{});throw error;}
}
export async function downloadEvidence(user,id,evidenceId){const doc=await parent(user,id);const attachment=await m.Attachment.findOne({_id:evidenceId,ownerDocumentId:doc._id,status:'ATTACHED',accessCategory:'BUSINESS'});if(!attachment)throw notFoundError();return {url:await evidenceStorage.download(attachment.storageKey,attachment.mediaType==='application/pdf'?'pdf':attachment.mediaType==='image/png'?'png':'jpg',attachment.mediaType==='application/pdf'?'raw':'image',Math.floor(Date.now()/1000)+60)};}
export async function traceLot(user,id){
 requirePermission(user,'stock_movement:read');const lot=await m.ProductBatch.findById(id).select('-calibre');if(!lot)throw notFoundError();const purchasingOnly=currentRole(user)?.code==='ACCOUNTANT';
 const Models=purchasingOnly?[m.PurchaseOrder,m.GoodsArrival,m.GoodsInspection,m.PurchaseReceipt,m.SupplierReturn,m.SupplierReturnIssue,m.CustodyReceipt,m.CustodyRelease]:[m.PurchaseOrder,m.GoodsArrival,m.GoodsInspection,m.PurchaseReceipt,m.OtherGoodsReceipt,m.SupplierReturn,m.SupplierReturnIssue,m.CustodyReceipt,m.CustodyRelease,m.DefectReport,m.CustomerReturn,m.CustomerReturnReceipt,m.FailedDelivery,m.FailedDeliveryReceipt,m.SalesGoodsIssue,m.TransferOrder,m.StockQualityChange,m.StockScrapRecord];
 const documents=[];for(const Model of Models)documents.push(...await Model.find({...scope(user),'items.lotId':id}));if(!purchasingOnly){for(const issue of documents.filter(d=>d.constructor===m.SalesGoodsIssue)){
  if(issue.header.customerRequestId){const order=await m.CustomerRequest.findById(issue.header.customerRequestId);if(order&&!documents.some(d=>same(d._id,order._id)))documents.push(order);}
  for(const item of issue.items.filter(i=>same(i.lotId,id))){if(!item.details?.outboundDeliveryLineId)continue;const od=await m.DeliveryOrder.findOne({'items._id':item.details.outboundDeliveryLineId});const wir=od&&await m.WarehouseIssueRequest.findById(od.header.issueRequestId);const crq=wir&&await m.CustomerRequest.findById(wir.header.customerRequestId);for(const doc of [od,wir,crq])if(doc&&!documents.some(d=>same(d._id,doc._id)))documents.push(doc);}}}
 const ids=documents.map(d=>d._id),itemIds=documents.flatMap(d=>d.items.filter(i=>same(i.lotId,id)).map(i=>i._id));
 const transactions=await m.StockTransaction.find({sourceId:{$in:ids}});const attachments=await m.Attachment.find({ownerDocumentId:{$in:ids},status:'ATTACHED',accessCategory:'BUSINESS'}).select('-storageKey -checksum -uploadSessionId');
 const history=await m.AuditLog.find({subjectId:{$in:ids}}).select('-changes');const reservations=await m.StockReservation.find({'demandRef.documentId':{$in:ids}});
 const result={lot:serialize(lot),documents:documents.map(serialize),items:documents.flatMap(d=>d.items.filter(i=>same(i.lotId,id)).map(serialize)),movements:transactions.flatMap(t=>t.movements.filter(v=>itemIds.some(id=>same(id,v.sourceLineId))).map(v=>serialize(v))),reservations:reservations.map(serialize),evidence:attachments.map(serialize),history:history.map(serialize)};return ['OWNER','ACCOUNTANT'].includes(currentRole(user)?.code)?result:redactPrices(result);
}
export async function recordExternalReference(user,input){
 const root=await parent(user,input.documentId);const permission='external_reference:create';
 return command(user,'RECORD_EXTERNAL_REFERENCE',permission,input.documentId,input,async(id,actor,session)=>parent(actor,id,session),async(session,actor)=>{
 const doc=await parent(actor,root._id,session);checkVersion(doc,input.expectedVersion);await s.evidence(doc,[input.evidenceId],session);
 if(input.warehouseId)requireWarehouseAccess(actor,input.warehouseId);const historical=input.referenceKind==='HISTORICAL_DELIVERY';if(historical&&(!input.customerName||!input.warehouseId||input.status!=='VERIFIED'))throw validationError('Nguồn lịch sử cần khách, kho và xác minh');
 if(historical&&await m.CustomerRequest.exists({'header.externalReferenceId':{$in:doc.externalReferenceIds??[]}}).session(session))throw validationError('Đã có chuỗi WMS cạnh tranh');
 const external=new m.ExternalReference({sourceSystem:input.sourceSystem,referenceKind:input.referenceKind,referenceNo:input.referenceNo,referenceDate:input.referenceDate,sourceVersion:input.sourceVersion,correlationId:input.correlationId,status:input.status,customerName:input.customerName,warehouseId:input.warehouseId??doc.header.warehouseId,evidenceIds:[input.evidenceId],note:input.note,...(input.status==='VERIFIED'&&{verifiedBy:actor._id,verifiedAt:new Date()}),items:[]});
 for(const row of input.lines){const item=doc.items.id(row.lineId);if(!item)throw validationError('Dòng không thuộc chứng từ');const matched=await m.ExternalReference.find({referenceKind:input.referenceKind,'items.lineKey':String(item._id)}).session(session);const alreadyMatched=s.sum(matched.flatMap(r=>r.items).filter(i=>i.lineKey===String(item._id)),'eligibleQty');if(!historical&&exact(row.qtyBase).plus(alreadyMatched).gt(String(item.qtyBase)))throw validationError('Vượt lượng nguồn');const lot=await m.ProductBatch.findById(row.lotId??item.lotId).session(session);if(!lot||!same(lot.productId,item.productId))throw validationError('Lô sai sản phẩm');const factor=row.baseUnitsPerUnit??String(item.baseUnitsPerUnit);if(exact(row.returnedQty??'0').gt(row.qtyBase))throw validationError('Lượng đã trả vượt nguồn');
  external.items.push({_id:newId(),lineKey:String(item._id),productId:item.productId,eligibleQty:row.qtyBase,lotId:lot._id,enteredUnit:await s.returnUnitCode(row.enteredUnit??item.enteredUnit,item.productId,lot._id,session),baseUnitSnapshot:await s.returnUnitCode(item.baseUnitSnapshot,item.productId,lot._id,session),baseUnitsPerUnit:factor,previouslyReturnedQty:row.returnedQty??'0'});
 }await external.save({session});doc.externalReferenceIds.addToSet(external._id);return {document:await saveVersion(doc,input.expectedVersion,session),versionBefore:input.expectedVersion,resultRefs:[ref(external)]};
 });
}
export async function createHistoricalSource(user,input,stored){
 if(!stored)throw validationError('Historical verification requires an uploaded file');
 const payload={...input,evidenceChecksum:stored.checksum};
 return command(user,'VERIFY_HISTORICAL_DELIVERY','external_reference:create',null,payload,async(id,actor,session)=>{const reference=await m.ExternalReference.findById(id).session(session);if(!reference)throw notFoundError();requireWarehouseAccess(actor,reference.warehouseId);},async(session,actor)=>{
  requireWarehouseAccess(actor,input.warehouseId);
  if(await m.CustomerRequest.exists({'header.externalReferenceId':{$in:(await m.ExternalReference.find({sourceSystem:input.sourceSystem,referenceNo:input.referenceNo}).session(session)).map(r=>r._id)}}).session(session))throw validationError('An existing WMS order already represents this source');
  const external=new m.ExternalReference({sourceSystem:input.sourceSystem,referenceKind:'HISTORICAL_DELIVERY',referenceNo:input.referenceNo,referenceDate:input.referenceDate,correlationId:input.correlationId,customerName:input.customerName,customerPhone:input.customerPhone,warehouseId:input.warehouseId,note:input.note,status:'VERIFIED',verifiedBy:actor._id,verifiedAt:new Date(),items:[]});
  for(const [index,row] of input.lines.entries()){const batch=await m.ProductBatch.findOne({_id:row.lotId,identificationStatus:'VERIFIED'}).session(session),product=batch&&await m.Product.findById(batch.productId).session(session);if(!product||!same(batch.productId,row.productId)||(product.wholeBaseUnits&&(!exact(row.qtyBase).isInteger()||!exact(row.returnedQty??'0').isInteger()))||exact(row.returnedQty??'0').gt(row.qtyBase))throw validationError('Historical product, batch or quantity is invalid');
   external.items.push({_id:newId(),lineKey:row.lineKey??String(index+1),productId:product._id,lotId:batch._id,eligibleQty:row.qtyBase,enteredUnit:await s.returnUnitCode(row.enteredUnit,product._id,batch._id,session),baseUnitSnapshot:await s.returnUnitCode(product.baseUnit,product._id,batch._id,session),baseUnitsPerUnit:row.baseUnitsPerUnit,previouslyReturnedQty:row.returnedQty??'0'});
  }await attachStored(external,stored,actor,session);await external.save({session});return {document:external};
 });
}
