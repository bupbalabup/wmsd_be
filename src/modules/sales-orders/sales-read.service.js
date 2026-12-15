import { SalesOrder, WarehouseIssueRequest, DeliveryOrder, SalesGoodsIssue, FailedDeliveryReceipt,
  StockReservation, StockTransaction, DeliverySchedule, Warehouse, WarehouseLocation, TransferOrder,
  InventoryBalance, StockHoldingPoint, Product, ProductBatch, ReplenishmentRequest } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { currentSalesReplenishmentFilter } from '../../models/replenishment-request.model.js';
import { canAccessWarehouse, requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { dto, transaction, page } from '../../shared/utils/persistence.js';
import { same } from '../../shared/utils/document-command.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { effectiveQuantities } from '../../shared/utils/stock-ledger-read.js';
import { remainingReservation } from '../../shared/utils/stock.js';
import { productAvailability } from '../../shared/utils/product-availability.js';
import { SIMPLE_COMMITTED_STATUSES, lineQuantities, salesGoodsIssues } from './sales-commitments.js';
import { canReadReplenishment } from '../replenishments/replenishment.access.js';
import { canCancel, salesIssueAvailability } from '../goods-issues/direct-sales.service.js';

export { effectiveQuantities };

export function redactPrices(value) {
  if(Array.isArray(value))return value.map(redactPrices);
  if(!value||typeof value!=='object')return value;
  const priceFields=new Set(['unitSellingPrice','unitPurchasePrice','lineAmount','orderAmount','totalAmount','salePriceSnapshot','unitReturnPrice','saleUnitPrice','saleBaseUnitsPerUnit','saleCurrencyCode','saleUnit']);
  return Object.fromEntries(Object.entries(value).filter(([key])=>!priceFields.has(key)).map(([key,child])=>[key,redactPrices(child)]));
}
const hasNamedSalesScope = user => ['OWNER', 'ACCOUNTANT', 'SALES', 'ADMIN'].includes(currentRole(user)?.code);
const hasCustomSalesScope = user => !hasNamedSalesScope(user) && currentRole(user)?.code !== 'WAREHOUSE';
const assignedRequests = user => ({ 'header.requestedWarehouseId': { $in: user.warehouseIds || [] } });

export function inSimpleSalesOrderScope(user, order) {
  return same(order.createdBy, user._id) || (hasNamedSalesScope(user) && currentRole(user)?.code !== 'SALES');
}

function hideInternalReferences(value) {
  if (Array.isArray(value)) return value.map(hideInternalReferences);
  if (!value || typeof value !== 'object') return value;
  const privateFields = ['evidenceIds', 'externalReferenceIds', 'externalReferenceId', 'externalLineId', 'paymentConfirmations'];
  return Object.fromEntries(Object.entries(value).filter(([key]) => !privateFields.includes(key))
    .map(([key, child]) => [key, hideInternalReferences(child)]));
}

function scopedSalesDto(user, result) {
  if (hasNamedSalesScope(user)) return result;
  const redacted = redactPrices(result);
  return hasCustomSalesScope(user) ? hideInternalReferences(redacted) : redacted;
}

export async function orderSource(user,id,session,{ replay = false } = {}) {
  const order=await SalesOrder.findById(id).session(session);
  if (!order) throw notFoundError();
  if (order.header.flow === 'SIMPLE') {
    if (!inSimpleSalesOrderScope(user, order)) throw notFoundError();
    return order;
  }
  if (currentRole(user)?.code === 'SALES' && !same(order.createdBy, user._id)) throw notFoundError();
  // A custom-role creator can recover their own command receipt before a WIR exists.
  if (replay && hasCustomSalesScope(user)) {
    if (!same(order.createdBy, user._id)) throw notFoundError();
  } else if (!hasNamedSalesScope(user) &&
    !await WarehouseIssueRequest.exists({ 'header.salesOrderId': id, ...assignedRequests(user) }).session(session) &&
    !await SalesGoodsIssue.exists({ 'header.salesOrderId': id, 'header.warehouseId': { $in: user.warehouseIds || [] } }).session(session) &&
    !await DeliverySchedule.exists({ salesOrderId: id, 'deliveries.warehouseId': { $in: user.warehouseIds || [] } }).session(session)) {
    throw notFoundError();
  }
  return order;
}
async function outbound(user,id,session){
  const document=await DeliveryOrder.findById(id).session(session);if(!document)throw notFoundError();
  if(!hasNamedSalesScope(user))requireWarehouseAccess(user,document.header.warehouseId);
  const request=await WarehouseIssueRequest.findOne({
    _id: document.header.issueRequestId,
    ...(hasCustomSalesScope(user) && assignedRequests(user)),
  }).session(session);
  if(!request)throw notFoundError();const order=await orderSource(user,request.header.salesOrderId,session);
  const ids=document.items.map(item=>item._id);
  const issues=await SalesGoodsIssue.find({'items.details.outboundDeliveryLineId':{$in:ids},'header.warehouseId':document.header.warehouseId}).session(session);
  const issueIds=issues.flatMap(row=>row.items.map(item=>item._id));
  const returns=await FailedDeliveryReceipt.find({'items.details.salesIssueLineId':{$in:issueIds},workflowStatus:'POSTED','header.warehouseId':document.header.warehouseId}).session(session);
  const issued=await effectiveQuantities(issues.filter(row=>row.workflowStatus==='POSTED'),session);
  const returned=await effectiveQuantities(returns,session);
  const confirmations=(order.deliveryConfirmations||[]).filter(row=>row.workflowStatus==='CONFIRMED');
  const items=document.items.map(item=>{
    const parent=request.items.id(item.details.issueRequestLineId);
    if(!parent||!order.items.id(parent.details.salesOrderLineId)||!same(item.productId,parent.productId))throw validationError('Dòng giao không khớp chuỗi nguồn');
    const issueItems=issues.flatMap(row=>row.items).filter(row=>same(row.details.outboundDeliveryLineId,item._id));
    const issueSet=new Set(issueItems.map(row=>String(row._id)));
    const gross=issueItems.reduce((sum,row)=>sum.plus(issued.get(String(row._id))??'0'),exact('0'));
    const back=returns.flatMap(row=>row.items).filter(row=>issueSet.has(String(row.details.salesIssueLineId))).reduce((sum,row)=>sum.plus(returned.get(String(row._id))??'0'),exact('0'));
    const accepted=confirmations.flatMap(row=>row.items).filter(row=>issueSet.has(String(row.details.salesIssueLineId))).reduce((sum,row)=>sum.plus(String(row.qtyBase)),exact('0'));
    return {...dto(item),grossIssuedQtyBase:gross.toFixed(),returnedFailedDeliveryQtyBase:back.toFixed(),netIssuedQtyBase:gross.minus(back).toFixed(),deliveredQtyBase:accepted.toFixed()};
  });
  const reservations=await StockReservation.find({'executionRef.itemId':{$in:[...ids,...issueIds]}}).session(session).lean();
  const fifo=await StockTransaction.aggregate([{ $unwind: '$movements' },{$match:{'movements.toBalanceId':{$in:reservations.map(r=>r.balanceId)}}},{$group:{_id:'$movements.toBalanceId',firstReceivedAt:{$min:'$occurredAt'}}}]).session(session);
  reservations.sort((a,b)=>(+(fifo.find(r=>same(r._id,a.balanceId))?.firstReceivedAt || 8640000000000000))-(+(fifo.find(r=>same(r._id,b.balanceId))?.firstReceivedAt || 8640000000000000)));
  const tasks=await TransferOrder.find({'items.sources.itemId':{$in:[...ids,...issueIds]},'header.warehouseId':document.header.warehouseId}).session(session).lean();
  const result={...dto(document),items,salesOrder:{id:String(order._id),documentNo:order.documentNo},issueRequest:{id:String(request._id),documentNo:request.documentNo},
    deliveryConfirmations: confirmations.map(c=>({...dto(c),items:c.items.filter(i=>issueIds.some(id=>same(id,i.details.salesIssueLineId))).map(dto)})).filter(c=>c.items.length),goodsIssues:issues.map(dto),failedDeliveryReceipts:returns.map(dto),reservations:reservations.map(r=>({...dto(r),firstReceivedAt:fifo.find(f=>same(f._id,r.balanceId))?.firstReceivedAt?.toISOString() || null})),tasks:tasks.map(dto)};
  return scopedSalesDto(user, result);
}
export async function getOutboundDelivery(user,id){requirePermission(user,'outbound_delivery:read');return transaction(session=>outbound(user,id,session));}
export async function listOutboundDeliveries(user,query){
  requirePermission(user,'outbound_delivery:read');
  const orders=await SalesOrder.find({...((currentRole(user)?.code==='SALES')&&{createdBy:user._id}),...(query.salesOrderId&&{_id:query.salesOrderId})}).distinct('_id');
  const requests=await WarehouseIssueRequest.find({'header.salesOrderId':{$in:orders},
    ...(query.issueRequestId&&{_id:query.issueRequestId}), ...(hasCustomSalesScope(user) && assignedRequests(user))}).distinct('_id');
  const filter={'header.issueRequestId':{$in:requests}};
  if(!hasNamedSalesScope(user))filter['header.warehouseId']={$in:user.warehouseIds||[]};
  if(query.warehouseId){if(!hasNamedSalesScope(user))requireWarehouseAccess(user,query.warehouseId);filter['header.warehouseId']=query.warehouseId;}
  if(query.status)filter.workflowStatus=query.status;if(query.q)filter.documentNo=new RegExp(escapeRegex(query.q),'i');
  if(query.from||query.to)filter.createdAt={...(query.from&&{$gte:new Date(query.from)}),...(query.to&&{$lte:new Date(query.to)})};
  return scopedSalesDto(user, await page(DeliveryOrder,filter,query));
}
async function simpleSalesDetail(user, order, session) {
  const { currencyCode: _currency, ...result } = redactPrices(dto(order));
  const holds = new Map(result.items.map(item => [item._id, []]));
  const reservations = await StockReservation.find({
    'demandRef.documentType': 'sales_orders', 'demandRef.documentId': order._id,
  }).session(session).lean();
  // Relocations copy demandRef, so every live fragment appears once in this query.
  const active = reservations.flatMap(row => {
    const qty = remainingReservation(row);
    return qty.gt(0) && holds.has(String(row.demandRef.itemId)) ? [{ row, qty }] : [];
  });
  if (active.length) {
    const lookup = async (Model, ids, fields) => {
      const rows = await Model.find({ _id: { $in: ids } }).select(fields).session(session).lean();
      return new Map(rows.map(row => [String(row._id), row]));
    };
    const balances = await lookup(InventoryBalance, active.map(({ row }) => row.balanceId), 'holdingPointId batchId');
    const points = await lookup(StockHoldingPoint, [...balances.values()].map(row => row.holdingPointId), 'locationId');
    const locations = await lookup(WarehouseLocation, [...points.values()].flatMap(row => row.locationId ?? []), 'code warehouseId');
    const warehouses = await lookup(Warehouse, [...locations.values()].map(row => row.warehouseId), 'code');
    const batches = await lookup(ProductBatch, [...balances.values()].map(row => row.batchId), 'manufacturerLot');
    for (const { row, qty } of active) {
      const balance = balances.get(String(row.balanceId));
      const point = points.get(String(balance?.holdingPointId));
      const location = locations.get(String(point?.locationId));
      holds.get(String(row.demandRef.itemId)).push({
        warehouseCode: warehouses.get(String(location?.warehouseId))?.code ?? null,
        locationCode: location?.code ?? null,
        lotCode: batches.get(String(balance?.batchId))?.manufacturerLot ?? null,
        qtyBase: qty.toFixed(),
      });
    }
  }
  const products = await Product.find({ _id: { $in: result.items.map(item => item.productId) } })
    .select('sku').session(session).lean();
  const productSkus = new Map(products.map(product => [String(product._id), product.sku]));
  result.items = result.items.map(item => ({
    ...item,
    productSkuSnapshot: productSkus.get(item.productId),
    holds: holds.get(item._id),
  }));
  const issues = await salesGoodsIssues(order, session).select('documentNo workflowStatus postedAt version header.warehouseId items').sort({ createdAt: -1, _id: -1 }).lean();
  result.goodsIssues = issues.filter(issue => ['OWNER', 'ACCOUNTANT'].includes(currentRole(user)?.code) || canAccessWarehouse(user, issue.header.warehouseId))
    .map(issue => ({
      id: String(issue._id), documentNo: issue.documentNo, workflowStatus: issue.workflowStatus,
      postedAt: issue.postedAt ?? null, version: issue.version, canCancel: canCancel(user, issue),
    }));
  const committed = SIMPLE_COMMITTED_STATUSES.includes(order.workflowStatus);
  if (committed || order.workflowStatus === 'COMPLETED') {
    const quantities = await lineQuantities(order, session, { issues });
    const stock = committed ? await productAvailability(order.items.map(item => item.productId), session, { excludeOrderId: order._id }) : null;
    const { pickable, lots, warehouseError } = committed ? await salesIssueAvailability(user, order, session) : {};
    if (warehouseError) result.goodsIssueWarehouseError = warehouseError;
    result.lineProgress = order.items.map(item => {
      const lineId = String(item._id), productId = String(item.productId);
      const line = quantities.get(lineId);
      const remaining = line.outstandingQtyBase.gt(0) ? line.outstandingQtyBase : exact(0);
      const progress = { lineId, productId, remainingQtyBase: remaining.toFixed(),
        orderedQtyBase: line.orderedQtyBase.toFixed(), issuedQtyBase: line.issuedQtyBase.toFixed(), pickingQtyBase: line.pickingQtyBase.toFixed(),
        closedShortQtyBase: line.closedShortQtyBase.toFixed(), outstandingQtyBase: line.outstandingQtyBase.toFixed(),
        orderableQtyBase: line.orderableQtyBase.toFixed(), draftLotCount: line.draftLotCount };
      if (!committed) return progress;
      const { available } = stock.get(productId);
      const shortage = remaining.minus(available);
      return { ...progress, availableQtyBase: available.toFixed(), shortageQtyBase: remaining.gt(0) && shortage.gt(0) ? shortage.toFixed() : '0',
        ...(pickable && { pickableQtyBase: pickable.get(lineId).toFixed(), pickLots: lots.get(lineId) }) };
    });
  }
  const replenishment = await ReplenishmentRequest.findOne(currentSalesReplenishmentFilter(order._id))
    .select('documentNo workflowStatus header.warehouseId createdBy').session(session).lean();
  result.hasReplenishment = Boolean(replenishment);
  if (replenishment && canReadReplenishment(user, replenishment)) {
    result.replenishment = {
      id: String(replenishment._id),
      documentNo: replenishment.documentNo,
      workflowStatus: replenishment.workflowStatus,
    };
  }
  return hasCustomSalesScope(user) ? hideInternalReferences(result) : result;
}

export async function getSalesOrder(user, id) {
  requirePermission(user, 'sales_order:read');
  return transaction(async session => {
    const order = await SalesOrder.findOne({ _id: id, 'header.flow': 'SIMPLE' }).session(session);
    if (!order || !inSimpleSalesOrderScope(user, order)) throw notFoundError();
    return simpleSalesDetail(user, order, session);
  });
}
