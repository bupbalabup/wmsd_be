import { addProductQuantity, assertNetDecrease } from '../../shared/utils/product-availability.js';
import { registerWarehouseWork } from '../../shared/utils/warehouse-work.js';
import { checkDestinationSpace } from './destination-capacity.js';
import { consumeDestinationReservations, reservationDto } from './destination-reservations.js';
import { putawayRows, putawayProgress, taskPostings, postedItemIds, putawayConfirmationSummary } from './putaway-progress.js';
import { rackContents } from '../../shared/utils/rack-contents.js';
import { databaseId } from '../../models/document-identity.js';
import { effectiveQuantities } from '../sales-orders/sales-read.service.js';
import { exact } from '../../models/model-utils.js';
import { freeQuantities, stockQuantities } from '../../shared/utils/stock-availability-read.js';
import {
  stocktakeLockedLocations,
  sourceContext,
  locationAt,
  guardLocations,
  freeQuantity,
  beginStock,
  balanceAt,
  moveStock,
  verifyCapacity,
  remainingReservation,
  INBOUND_LOCATION_TYPES,
} from '../../shared/utils/stock.js';
import mongoose from 'mongoose';
import { escapeRegex, movementList } from '../../shared/utils/movement-list.js';
import {
  optionFields,
  movementDetailFields,
  movementSummaryProjection,
  requirementFields,
  executionFields,
  differenceFields,
  approvalFields,
} from '../../shared/utils/movement-read-fields.js';
import {
  WarehouseTransferRequest,
  TransferDispatch,
  TransferReceipt,
  GoodsReceipt,
  StockTransaction,
  InternalTransferRequirement,
  TransferOrder,
  ApprovalHistory,
  SalesOrder,
  WarehouseIssueRequest,
  SupplyAllocation,
  Warehouse,
  WarehouseLocation,
  StockHoldingPoint,
  InventoryBalance,
  ProductBatch,
  Product,
  Uom,
  Conversion,
  StockDiscrepancy,
  User,
  Role,
  StockReservation,
  DefectReport,
} from '../../models/runtime.js';
import { requirePermission, requireWarehouseAccess, isOwner, hasPermission, canAccessWarehouse } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { dto } from '../../shared/utils/persistence.js';
import { notFoundError, validationError, forbiddenError } from '../../shared/utils/ApiError.js';
import { transferStockCheck } from './transfer-stock-check.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { pickPlans } from './transfer-pick-plan.js';
import { planPickAllocations } from './transfer-pick-allocation.js';
import { completeTransferIfReady, completionBlocker, putawayBlocker } from './transfer-completion.js';
import { command, checkVersion, saveVersion, newId, same, hash } from '../../shared/utils/document-command.js';
import { makeItem } from '../../shared/utils/document-items.js';
import { copyItem, sourceLink } from '../../shared/utils/document-copy.js';

export { proposeDifference, reviewDifference } from './transfer-differences.js';

async function transferWarehouseDisplay(documents) {
  if(!documents.length)return [];
  const warehouses=await Warehouse.find({_id:{$in:documents.flatMap(d=>[d.header.sourceWarehouseId,d.header.destinationWarehouseId])}}).select('_id code name').lean();
  const byId=new Map(warehouses.map(w=>[String(w._id),w]));
  const ref=id=>{const w=byId.get(String(id));return w?{id:String(w._id),code:w.code,name:w.name}:null;};
  return documents.map(d=>({...d,sourceWarehouse:ref(d.header.sourceWarehouseId),destinationWarehouse:ref(d.header.destinationWarehouseId)}));
}
async function scope(user) {
  const role=currentRole(user)?.code;
  if(isOwner(user)||role==='ACCOUNTANT')return {};
  if(role==='SALES'){
    const orders=await SalesOrder.find({createdBy:user._id}).distinct('_id');
    const requests=await WarehouseIssueRequest.find({'header.salesOrderId':{$in:orders}}).distinct('_id');
    const ids=await SupplyAllocation.find({'demandRef.documentId':{$in:[...orders,...requests]},'sourceRef.documentType':'warehouse_transfer_requests'}).distinct('sourceRef.documentId');
    return {_id:{$in:ids}};
  }
  return {$or:[{'header.sourceWarehouseId':{$in:user.warehouseIds||[]}},{'header.destinationWarehouseId':{$in:user.warehouseIds||[]}}]};
}
export async function listTransfers(user,query){
  requirePermission(user,'stock_transfer:read');
  const castQuery = { ...query, summaryProjection: { ...movementSummaryProjection, createdBy: 1, 'items.productNameSnapshot': 1 } };
  for (const field of ['sourceWarehouseId', 'destinationWarehouseId']) if (query[field]) castQuery[field] = databaseId(query[field]);
  const result = await movementList(WarehouseTransferRequest, await scope(user), castQuery, ['header.sourceWarehouseId', 'header.destinationWarehouseId'], 'COMPLETED');
  const approved = result.items.filter(row => row.workflowStatus === 'APPROVED').map(row => row._id);
  const [moving, received, startedIds] = await Promise.all([requestsInTransit(approved), requestsReceived(approved),
    TransferDispatch.distinct('header.requestId', { 'header.requestId': { $in: result.items.map(row => databaseId(row._id)) }, workflowStatus: { $ne: 'CANCELLED' } }),
  ]);
  const started = new Set(startedIds.map(String));
  const items = await transferWarehouseDisplay(result.items);
  return { ...result, items: items.map(row => ({ ...row, hasDispatch: started.has(String(row._id)), inTransit: moving.has(String(row._id)), received: received.has(String(row._id)) })) };
}
/** Approved requests with at least one posted transfer receipt (30/11/2026: shown as "Đã nhập kho" when nothing is still on the road). */
async function requestsReceived(requestIds) {
  if (!requestIds.length) return new Set();
  const dispatches = await TransferDispatch.find({ 'header.requestId': { $in: requestIds }, workflowStatus: 'POSTED' }).select('_id header.requestId').lean();
  if (!dispatches.length) return new Set();
  const receivedDispatches = new Set((await TransferReceipt.find({ 'header.dispatchId': { $in: dispatches.map(d => d._id) }, workflowStatus: 'POSTED' }).distinct('header.dispatchId')).map(String));
  return new Set(dispatches.filter(d => receivedDispatches.has(String(d._id))).map(d => String(d.header.requestId)));
}
/** Approved requests with goods still on the road: a posted dispatch line whose in-transit holding point holds stock (30/11/2026). */
async function requestsInTransit(requestIds) {
  if (!requestIds.length) return new Set();
  const dispatches = await TransferDispatch.find({ 'header.requestId': { $in: requestIds }, workflowStatus: 'POSTED' }).select('header.requestId items._id').lean();
  const requestByLine = new Map(dispatches.flatMap(d => d.items.map(item => [String(item._id), String(d.header.requestId)])));
  if (!requestByLine.size) return new Set();
  const points = await StockHoldingPoint.find({ dispatchLineId: { $in: [...requestByLine.keys()] }, type: 'IN_TRANSIT' }).select('dispatchLineId').lean();
  const stocked = new Set((await InventoryBalance.find({ holdingPointId: { $in: points.map(point => point._id) }, quantityBase: { $gt: 0 } }).distinct('holdingPointId')).map(String));
  return new Set(points.filter(point => stocked.has(String(point._id))).map(point => requestByLine.get(String(point.dispatchLineId))));
}
const dispatchWarehouseFields = ['header.sourceWarehouseId', 'header.destinationWarehouseId'];

export async function transferDispatchScope(user) {
  const requestScope = await scope(user);
  const requestIds = await WarehouseTransferRequest.find(requestScope).distinct('_id');
  return { 'header.requestId': { $in: requestIds } };
}

export async function listDispatches(user, query) {
  requirePermission(user, 'stock_transfer:read');
  const receivable = query.receivable === 'true';
  const sales = currentRole(user)?.code === 'SALES';
  if (receivable) requirePermission(user, 'stock_transfer:receive');
  const filter = await transferDispatchScope(user);
  if (receivable) {
    const requestIds = await WarehouseTransferRequest.find({
      _id: filter['header.requestId'],
      workflowStatus: 'APPROVED',
      ...(!isOwner(user) && { 'header.destinationWarehouseId': { $in: user.warehouseIds ?? [] } }),
    }).distinct('_id');
    const dispatchFilter = { 'header.requestId': { $in: requestIds }, workflowStatus: 'POSTED', 'header.dispatchedBy': { $ne: user._id } };
    const lineIds = await TransferDispatch.find(dispatchFilter).distinct('items._id');
    const points = await StockHoldingPoint.find({ dispatchLineId: { $in: lineIds }, type: 'IN_TRANSIT' }).select('dispatchLineId').lean();
    const balances = await InventoryBalance.find({ holdingPointId: { $in: points.map(point => point._id) },
      ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: { $gt: 0 } }).distinct('holdingPointId');
    const remainingPoints = new Set(balances.map(String));
    const remainingLines = points.filter(point => remainingPoints.has(String(point._id))).map(point => point.dispatchLineId);
    Object.assign(filter, dispatchFilter, { 'items._id': { $in: remainingLines } });
  }
  const castQuery = { ...query };
  for (const key of ['sourceWarehouseId', 'destinationWarehouseId']) if (query[key]) castQuery[key] = databaseId(query[key]);
  const result = await movementList(TransferDispatch, filter, castQuery, dispatchWarehouseFields, 'POSTED');
  return { ...result, items: sales ? result.items.map(row => ({
    _id: row._id, documentNo: row.documentNo, workflowStatus: row.workflowStatus,
  })) : await transferWarehouseDisplay(result.items) };
}

export async function getDispatch(user, id) {
  requirePermission(user, 'stock_transfer:read');
  if(currentRole(user)?.code === 'SALES')throw notFoundError();
  const dispatch = await TransferDispatch.findOne({_id:id}).select(movementDetailFields).lean();
  if(!dispatch)throw notFoundError();
  const request=await WarehouseTransferRequest.findOne({$and:[await scope(user),{_id:dispatch.header.requestId}]}).select('documentNo header.sourceWarehouseId header.destinationWarehouseId workflowStatus').lean();
  if(!request)throw notFoundError();
  const [transfer]=await transferWarehouseDisplay([dto(request)]);
  const canReceive = hasPermission(user, 'stock_transfer:receive') && dispatch.workflowStatus === 'POSTED'
    && transfer.workflowStatus === 'APPROVED' && String(dispatch.header.dispatchedBy) !== String(user._id)
    && (isOwner(user) || (user.warehouseIds ?? []).some(id => String(id) === String(transfer.header.destinationWarehouseId)));
  const value = dto(dispatch);
  let receivableLines=[];
  if(canReceive){
    const points=await StockHoldingPoint.find({dispatchLineId:{$in:dispatch.items.map(item=>item._id)}}).select('_id dispatchLineId').lean();
    const balances=points.length?await InventoryBalance.find({holdingPointId:{$in:points.map(point=>point._id)}}).select('holdingPointId quantityBase').lean():[];
    receivableLines=transitProgress([dispatch],points,balances)[0].lines;
  }
  // 30/11/2026: the dispatch detail page shows each line's lot code, carton size and source bin.
  const productIds = [...new Set(dispatch.items.map(item => item.productId).filter(Boolean).map(String))];
  const [batches, balances, products] = await Promise.all([
    ProductBatch.find({ _id: { $in: dispatch.items.map(item => item.lotId).filter(Boolean) } }).select('manufacturerLot piecesPerCarton').lean(),
    InventoryBalance.find({ _id: { $in: dispatch.items.map(item => item.details?.sourceBalanceId).filter(Boolean) } }).select('holdingPointId').lean(),
    productIds.length
      ? Product.find({ _id: { $in: productIds } }).select('wholeBaseUnits').lean()
      : [],
  ]);
  const points = await StockHoldingPoint.find({ _id: { $in: balances.map(row => row.holdingPointId) } }).select('locationId').lean();
  const locations = await WarehouseLocation.find({ _id: { $in: points.map(row => row.locationId) } }).select('code').lean();
  const locationOf = balanceId => {
    const balance = balances.find(row => String(row._id) === String(balanceId));
    const point = balance && points.find(row => String(row._id) === String(balance.holdingPointId));
    return point && locations.find(row => String(row._id) === String(point.locationId))?.code;
  };
  // 30/11/2026: a line merged at the handover was picked from several bins; they are read from the PICK TO lines linked to it.
  const pickLines = (await TransferOrder.find({ 'header.taskKind': 'PICK', 'items.sources.documentId': dispatch._id }).select('items.sources.documentId items.sources.itemId items.details.fromLocationId').lean())
    .flatMap(task => task.items ?? []);
  const pickBins = await WarehouseLocation.find({ _id: { $in: pickLines.map(row => row.details?.fromLocationId).filter(Boolean) } }).select('code').lean();
  const binsOf = item => [...new Set(pickLines.filter(row => row.sources?.some(link => String(link.documentId) === String(dispatch._id) && String(link.itemId) === String(item._id)))
    .map(row => pickBins.find(bin => String(bin._id) === String(row.details?.fromLocationId))?.code).filter(Boolean))];
  const wholeBaseUnitsByProduct = new Map(products.map(product => [String(product._id), product.wholeBaseUnits ?? true]));
  const items = value.items.map(item => {
    const batch = batches.find(row => String(row._id) === String(item.lotId));
    const bins = binsOf(item);
    return { ...item, wholeBaseUnits: wholeBaseUnitsByProduct.get(String(item.productId)),
      lotLabel: item.lotLabelSnapshot || batch?.manufacturerLot, piecesPerCarton: batch?.piecesPerCarton != null ? String(batch.piecesPerCarton) : undefined,
      sourceLocationCode: bins.length ? bins.join(', ') : locationOf(item.details?.sourceBalanceId) };
  });
  return { ...value, items, header: { ...value.header, destinationWarehouseId: transfer.header.destinationWarehouseId },
    transferRequest: { id: String(request._id), documentNo: request.documentNo },
    sourceWarehouse: transfer.sourceWarehouse, destinationWarehouse: transfer.destinationWarehouse,
    receivableLines };
}

function transitProgress(dispatches,points,balances){
  const pointsByLine=new Map(points.map(point=>[String(point.dispatchLineId),String(point._id)])),quantityByPoint=new Map();
  for(const balance of balances){const key=String(balance.holdingPointId);quantityByPoint.set(key,(quantityByPoint.get(key)??exact('0')).plus(String(balance.quantityBase)));}
  return dispatches.map(dispatch=>({dispatchId:String(dispatch._id),lines:dispatch.items.map(item=>{
    const remaining=quantityByPoint.get(pointsByLine.get(String(item._id)))??exact('0');
    return {lineId:String(item._id),piecesPerCarton:item.packagingSnapshot?.baseUnitsPerPackage,dispatchedQtyBase:String(item.qtyBase),remainingQtyBase:remaining.toFixed(),receivedQtyBase:dispatch.workflowStatus==='POSTED'?exact(item.qtyBase).minus(remaining).toFixed():'0'};
  })}));
}

export async function getTransfer(user,id){
  requirePermission(user,'stock_transfer:read');
  const sales = currentRole(user)?.code === 'SALES';
  const request=await WarehouseTransferRequest.findOne({$and:[await scope(user),{_id:id}]}).select(movementDetailFields + (sales ? '' : ' items.sourceLocations')).lean();if(!request)throw notFoundError();
  const [[display],dispatches]=await Promise.all([transferWarehouseDisplay([dto(request)]),TransferDispatch.find({'header.requestId':id}).select(movementDetailFields).lean()]);
  const receipts=await TransferReceipt.find({'header.dispatchId':{$in:dispatches.map(row=>row._id)}}).select(movementDetailFields).lean();
  if(sales)return {...display,dispatches:dispatches.map(row=>({id:String(row._id),workflowStatus:row.workflowStatus})),receipts:receipts.map(row=>({id:String(row._id),workflowStatus:row.workflowStatus}))};
  const [requirements,approvals,differences,points,effective]=await Promise.all([
    InternalTransferRequirement.find({'header.sourceDocumentId':{$in:[...dispatches,...receipts].map(row=>row._id)}}).select(requirementFields).lean(),
    ApprovalHistory.find({subjectType:'warehouse_transfer_requests',subjectId:id}).select(approvalFields).lean(),
    StockDiscrepancy.find({'header.sourceRef.documentId':{$in:dispatches.map(d=>d._id)}}).select(differenceFields).lean(),
    StockHoldingPoint.find({dispatchLineId:{$in:dispatches.flatMap(d=>d.items.map(i=>i._id))}}).select('_id dispatchLineId').lean(),
    effectiveQuantities(receipts.filter(r=>r.workflowStatus==='POSTED')),
  ]);
  const [tasks,transitBalances]=await Promise.all([
    TransferOrder.find({'header.requirementId':{$in:requirements.map(row=>row._id)}}).select(executionFields).lean(),
    InventoryBalance.find({holdingPointId:{$in:points.map(p=>p._id)}}).select('holdingPointId quantityBase').lean(),
  ]);
  const progress=transitProgress(dispatches,points,transitBalances);
  const plans=await pickPlans(tasks,dispatches);
  const lineProgress=request.items.map(item=>{const sent=dispatches.filter(d=>d.workflowStatus==='POSTED').flatMap(d=>d.items).filter(i=>String(i.details.requestLineId)===String(item._id));const sentIds=sent.map(i=>String(i._id));const received=receipts.filter(r=>r.workflowStatus==='POSTED').flatMap(r=>r.items).filter(i=>sentIds.includes(String(i.details.dispatchLineId)));const sum=rows=>rows.reduce((n,i)=>n.plus(effective.get(String(i._id))??String(i.qtyBase)),exact('0')).toFixed();return {lineId:String(item._id),dispatchedQtyBase:sent.reduce((n,i)=>n.plus(String(i.qtyBase)),exact('0')).toFixed(),receivedGoodQtyBase:sum(received.filter(i=>i.details.qualityCode==='GOOD')),receivedDamagedQtyBase:sum(received.filter(i=>i.details.qualityCode==='DAMAGED')),transitQtyBase:progress.flatMap(p=>p.lines).filter(l=>sentIds.includes(l.lineId)).reduce((n,l)=>n.plus(l.remainingQtyBase),exact('0')).toFixed(),unresolvedQtyBase:differences.filter(d=>d.workflowStatus==='OPEN').flatMap(d=>d.items).filter(i=>sentIds.includes(String(i.details.sourceLineId))).reduce((n,i)=>n.plus(String(i.qtyBase)),exact('0')).toFixed(),writtenOffQtyBase:differences.filter(d=>d.workflowStatus==='RESOLVED'&&d.header?.resolutionMode==='WRITE_OFF').flatMap(d=>d.items).filter(i=>sentIds.includes(String(i.details.sourceLineId))).reduce((n,i)=>n.plus(String(i.qtyBase)),exact('0')).toFixed()};});
  const stockCheck=['PENDING_APPROVAL','APPROVED','REVISION_REQUIRED'].includes(request.workflowStatus)?await transferStockCheck(request):undefined;
  return {...display,stockCheck,lineProgress,differences:differences.map(dto),progress,dispatches:dispatches.map(dto),receipts:receipts.map(dto),internalRequirements:requirements.map(dto),tasks:tasks.map(task=>({...dto(task),...(plans.has(String(task._id))&&{pickPlan:plans.get(String(task._id))})})),approvals:approvals.map(dto)};
}


const receivingBin = item => item.destinationLocationId ?? item.details?.receivingLocationId;

export async function listPutaways(user, { status, page, limit, q }) {
  requirePermission(user, 'stock_transfer:read');
  requirePermission(user, 'stock_transfer:receive');
  const warehouseScope = isOwner(user) ? {} : { 'header.warehouseId': { $in: user.warehouseIds ?? [] } };
  const filter = {
    'header.taskKind': 'PUTAWAY', 'header.requirementId': { $ne: null }, workflowStatus: status,
    ...warehouseScope,
  };
  if (q) {
    const code = { $regex: escapeRegex(q), $options: 'i' };
    const productIds = await Product.distinct('_id', { sku: code });
    const receiptIds = await GoodsReceipt.distinct('_id', {
      ...warehouseScope, documentKind: { $in: ['PURCHASE', 'TRANSFER'] },
      $or: [
        { documentNo: code },
        { items: { $elemMatch: { productId: { $in: productIds }, 'details.qualityCode': { $ne: 'DAMAGED' } } } },
      ],
    });
    const requirementIds = await InternalTransferRequirement.distinct('_id', {
      ...warehouseScope, 'header.taskKind': 'PUTAWAY', 'header.sourceDocumentId': { $in: receiptIds },
    });
    filter['header.requirementId'] = { $in: requirementIds };
  }
  const [tasks, total] = await Promise.all([
    TransferOrder.find(filter).select('documentNo workflowStatus header.requirementId header.warehouseId')
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    TransferOrder.countDocuments(filter),
  ]);
  const [requirements, warehouses] = await Promise.all([
    InternalTransferRequirement.find({ _id: { $in: tasks.map(t => t.header.requirementId) } }).select('documentNo header.sourceDocumentId').lean(),
    Warehouse.find({ _id: { $in: tasks.map(t => t.header.warehouseId) } }).select('name').lean(),
  ]);
  const receipts = await GoodsReceipt.find({ _id: { $in: requirements.map(r => r.header.sourceDocumentId) } })
    .select('documentNo documentKind header.warehouseId').lean();
  return { total, items: tasks.map(task => {
    const requirement = requirements.find(r => same(r._id, task.header.requirementId));
    const receipt = receipts.find(r => same(r._id, requirement?.header.sourceDocumentId) && same(r.header.warehouseId, task.header.warehouseId));
    return { id: String(task._id), documentNo: task.documentNo, status: task.workflowStatus,
      warehouse: warehouses.find(w => same(w._id, task.header.warehouseId))?.name,
      requirementNo: requirement?.documentNo, receiptNo: receipt?.documentNo, sourceKind: receipt?.documentKind };
  }) };
}

export async function getPutawayTask(user,id) {
  requirePermission(user,'stock_transfer:read');requirePermission(user,'stock_transfer:receive');
  const task=await TransferOrder.findById(id).select('_id documentNo workflowStatus version header.warehouseId header.taskKind header.requirementId items._id items.qtyBase items.details.toLocationId items.sources.documentId items.sources.itemId destinationReservations').lean();
  if(!task||task.header.taskKind!=='PUTAWAY'||!task.header.requirementId)throw notFoundError();
  requireWarehouseAccess(user,task.header.warehouseId);
  const requirement=await InternalTransferRequirement.findById(task.header.requirementId).select('_id header.sourceDocumentId header.taskKind header.warehouseId').lean();
  const receipt=requirement&&await GoodsReceipt.findById(requirement.header.sourceDocumentId).select('_id documentNo documentKind workflowStatus items.destinationLocationId header.dispatchId header.warehouseId items._id items.productId items.productNameSnapshot items.lotId items.lotLabelSnapshot items.qtyBase items.baseUnitSnapshot items.details.qualityCode items.details.receivingLocationId').lean();
  const purchase = receipt?.documentKind === 'PURCHASE';
  const dispatch=receipt?.documentKind === 'TRANSFER' && await TransferDispatch.findById(receipt.header.dispatchId).select('header.requestId').lean();
  const request=dispatch&&await WarehouseTransferRequest.findById(dispatch.header.requestId).select('workflowStatus header.destinationWarehouseId').lean();
  if(!receipt||(!purchase && (!request||String(request.header.destinationWarehouseId)!==String(task.header.warehouseId)))||String(receipt.header.warehouseId)!==String(task.header.warehouseId)||String(requirement.header.warehouseId)!==String(task.header.warehouseId))throw notFoundError();
  const locationIds=[...task.items.map(item=>item.details?.toLocationId),...receipt.items.map(receivingBin)].filter(Boolean);
  // 30/11/2026: every lot is loaded so the putaway dialog can show cartons (piecesPerCarton).
  const missingLots=receipt.items.filter(item=>item.lotId).map(item=>item.lotId);
  // 09/12/2026: confirmed and remaining quantities come from the task's own stock transactions.
  const postings=await taskPostings(task._id),posted=postedItemIds(postings);
  const progress=new Map(putawayProgress(task,receipt,postings).map(row=>[row.receiptLineId,row]));
  const [locations,warehouse,batches,products]=await Promise.all([
    locationIds.length?WarehouseLocation.find({_id:{$in:locationIds},warehouseId:task.header.warehouseId}).select('_id code name').lean():[],
    Warehouse.findById(task.header.warehouseId).select('code name').lean(),
    missingLots.length?ProductBatch.find({_id:{$in:missingLots}}).select('_id manufacturerLot piecesPerCarton').lean():[],
    Product.find({_id:{$in:receipt.items.map(row=>row.productId)}}).select('lengthMm widthMm heightMm baseUnit').lean(),
  ]);
  return {id:String(task._id),documentNo:task.documentNo,status:task.workflowStatus,version:task.version,warehouseId:String(task.header.warehouseId),warehouseLabel:warehouse?.name||warehouse?.code||null,sourceKind:receipt.documentKind,requestId:request ? String(request._id) : null,requestStatus:request?.workflowStatus ?? receipt.workflowStatus,receiptId:String(receipt._id),receiptNo:receipt.documentNo,destinationReservations:reservationDto(task),
    lines:putawayRows(receipt).map(item=>{
      const linked=task.items.filter(row=>row.sources?.some(link=>String(link.documentId)===String(receipt._id)&&String(link.itemId)===String(item._id)));
      const placedRows=linked.filter(row=>posted.has(String(row._id))),planned=linked.find(row=>!posted.has(String(row._id)));
      const state=progress.get(String(item._id));
      const target=locations.find(row=>String(row._id)===String(planned?.details.toLocationId));
      const source=locations.find(row=>String(row._id)===String(receivingBin(item)));
      const batch=batches.find(row=>String(row._id)===String(item.lotId));
      return {receiptLineId:String(item._id),productId:String(item.productId),lotId:item.lotId?String(item.lotId):null,receivingLocationId:receivingBin(item)?String(receivingBin(item)):null,productName:item.productNameSnapshot,lotLabel:item.lotLabelSnapshot||batch?.manufacturerLot||null,fromLocationLabel:source?.name||source?.code||null,qtyBase:String(item.qtyBase),baseUnit:item.baseUnitSnapshot,productDimensions:dto(products.find(row=>String(row._id)===String(item.productId)) ?? {}),piecesPerCarton:batch?.piecesPerCarton!=null?String(batch.piecesPerCarton):null,toLocationId:planned?.details.toLocationId?String(planned.details.toLocationId):null,toLocationLabel:target?.name||target?.code||null,
        requestedQtyBase:state.requestedQtyBase,confirmedQtyBase:state.previouslyConfirmedQtyBase,remainingQtyBase:state.remainingQtyBase,
        // 30/11/2026: every bin of a split putaway with its quantity. 09/12/2026: only bins really put away (posted).
        placements:placedRows.map(row=>{const bin=locations.find(loc=>String(loc._id)===String(row.details.toLocationId));return {locationId:String(row.details.toLocationId),locationLabel:bin?.name||bin?.code||null,qtyBase:String(row.qtyBase)};})};
    })};
}

// This is a selection aid only. Every BF04 write command rechecks the active
// warehouse, lot, balance, quality and source quantities inside its transaction.
// Active warehouse staff of one warehouse who may pick and hand over transfer goods.
export async function pickAssignees(user,warehouseId){
  requirePermission(user,'stock_transfer:dispatch');
  requireWarehouseAccess(user,warehouseId);
  const ownerRole = await Role.findOne({ code: 'OWNER', isActive: true }).select('_id').lean();
  const scope = [{ warehouseIds: warehouseId }];
  if (ownerRole) scope.push({ roleId: ownerRole._id });
  const users=await User.find({isActive:true,$or:scope}).select('_id fullName roleId').populate('roleId').lean(false);
  return users.filter(row=>hasPermission(row,'stock_transfer:dispatch')).map(row=>({id:String(row._id),fullName:row.fullName}));
}
export async function transferOptions(user, warehouseId, mode='stock') {
  requirePermission(user,'stock_transfer:read');
  const warehouses=await Warehouse.find({isActive:true}).select('_id code name isActive clearHeightMm').lean();
  // Destination catalogue is store-wide; operational data stays warehouse-scoped.
  if(currentRole(user)?.code==='SALES')return {warehouses:warehouses.map(dto),sourceWarehouseIds:[],locations:[],holdingPoints:[],balances:[],batches:[],products:[]};
  const sourceWarehouseIds=warehouses.filter(row=>isOwner(user)||(user.warehouseIds||[]).some(id=>String(id)===String(row._id))).map(row=>String(row._id));
  if(!warehouseId)return {warehouses:warehouses.map(dto),sourceWarehouseIds,locations:[],holdingPoints:[],balances:[],batches:[],products:[]};
  // Staff who may raise requests can look at any warehouse's stock so a destination can ask for goods it does not hold.
  if(!hasPermission(user,'stock_transfer:create'))requireWarehouseAccess(user,warehouseId);
  const locations=await WarehouseLocation.find({warehouseId,isActive:true}).select(optionFields.location).lean();
  const occupiedRacks = await rackContents(locations);
  if(mode==='locations'){const frozen=await stocktakeLockedLocations(locations.map(row=>row._id));return {warehouses:warehouses.map(dto),sourceWarehouseIds,locations:locations.map(row=>({...dto(row),clearHeightMm:String(warehouses.find(w=>String(w._id)===String(row.warehouseId))?.clearHeightMm ?? 0),rackOccupied:occupiedRacks.has(String(row._id)),occupiedBatchId:occupiedRacks.get(String(row._id))?.batchId,occupiedBatchIds:occupiedRacks.get(String(row._id))?.batchIds,occupiedProductIds:occupiedRacks.get(String(row._id))?.productIds,occupiedVolumeMm3:occupiedRacks.get(String(row._id))?.occupiedVolumeMm3,lockedByStocktake:frozen.has(String(row._id))})),holdingPoints:[],balances:[],batches:[],products:[],units:[],conversions:[]};}
  const holdingPoints=await StockHoldingPoint.find({locationId:{$in:locations.map(row=>row._id)}}).select(optionFields.point).lean();
  const balances=(await InventoryBalance.find({holdingPointId:{$in:holdingPoints.map(row=>row._id)},quantityBase:{$gt:0}}).select(optionFields.balance).lean());
  const [batches,products,units,available]=await Promise.all([
    ProductBatch.find({_id:{$in:balances.map(row=>row.batchId)},identificationStatus:'VERIFIED'}).select(optionFields.batch).lean(),
    Product.find({isActive:true}).select(optionFields.product + ' wholeBaseUnits').lean(),Uom.find({isActive:true}).select('code name isCarton areaMm2').lean(),freeQuantities(balances),
  ]);
  const conversions=await Conversion.find({productId:{$in:products.map(row=>row._id)},validFrom:{$lte:new Date()}}).select(optionFields.conversion).sort({validFrom:-1}).lean();
  const seenConversions=new Set();
  const currentConversions=conversions.filter(row=>{const key=JSON.stringify([String(row.productId),String(row.productBatchId||''),String(row.uomId)]);if(seenConversions.has(key))return false;seenConversions.add(key);return true;});
  const unitById=new Map(units.map(unit=>[String(unit._id),dto(unit)]));
  // Stocktake-locked locations (any role) stay listed but flagged, with nothing selectable.
  const frozen=await stocktakeLockedLocations(locations.map(row=>row._id)),frozenPoints=new Set(holdingPoints.filter(row=>frozen.has(String(row.locationId))).map(row=>String(row._id)));
  return {warehouses:warehouses.map(dto),sourceWarehouseIds,locations:locations.map(row=>({...dto(row),clearHeightMm:String(warehouses.find(w=>String(w._id)===String(row.warehouseId))?.clearHeightMm ?? 0),rackOccupied:occupiedRacks.has(String(row._id)),occupiedBatchId:occupiedRacks.get(String(row._id))?.batchId,occupiedBatchIds:occupiedRacks.get(String(row._id))?.batchIds,occupiedProductIds:occupiedRacks.get(String(row._id))?.productIds,occupiedVolumeMm3:occupiedRacks.get(String(row._id))?.occupiedVolumeMm3,lockedByStocktake:frozen.has(String(row._id))})),holdingPoints:holdingPoints.map(dto),balances:balances.map(b=>{const lockedByStocktake=frozenPoints.has(String(b.holdingPointId));return {...dto(b),lockedByStocktake,availableQtyBase:lockedByStocktake?'0':available.get(String(b._id)).toFixed()};}),batches:batches.map(dto),products:products.map(dto),units:units.map(dto),conversions:currentConversions.map(row=>({...dto(row),basePerUnit:exact(row.basePerUnit).toFixed(),uom:unitById.get(String(row.uomId))||null}))};
}

// A request may be raised by staff of either warehouse: the source (push) or the destination (asking for goods).
function requireRequestWarehouse(actor,sourceWarehouseId,destinationWarehouseId){
  if(!canAccessWarehouse(actor,sourceWarehouseId)&&!canAccessWarehouse(actor,destinationWarehouseId))requireWarehouseAccess(actor,sourceWarehouseId);
}
function addLot(map,lineId,lotId){
  if(!lotId)return;
  const key=String(lineId);
  if(!map.has(key))map.set(key,new Set());
  map.get(key).add(String(lotId));
}
async function find(Model,id,session) { const row=await Model.findById(id).session(session); if(!row)throw notFoundError(); return row; }
async function requestReplay(id,user,session) {
  const request=await find(WarehouseTransferRequest,id,session);
  if(!canAccessWarehouse(user,request.header.sourceWarehouseId)&&!canAccessWarehouse(user,request.header.destinationWarehouseId))throw forbiddenError();
  return request;
}
async function dispatchReplay(id,user,session) {
  const dispatch=await find(TransferDispatch,id,session),request=await find(WarehouseTransferRequest,dispatch.header.requestId,session);
  requireWarehouseAccess(user,request.header.sourceWarehouseId);return dispatch;
}
async function receiptReplay(id,user,session) {
  const receipt=await find(TransferReceipt,id,session);
  requireWarehouseAccess(user,receipt.header.warehouseId);return receipt;
}
async function taskReplay(id,user,session) {
  const task=await find(TransferOrder,id,session);
  requireWarehouseAccess(user,task.header.warehouseId);
  requirePermission(user,task.header.taskKind==='PICK'?'stock_transfer:dispatch':'stock_transfer:receive');
  return task;
}
const document=async(Model,prefix,user,header,session,items=[],status='OPEN')=>new Model({...await nextDocumentFields(Model,prefix,header.warehouseId||header.sourceWarehouseId,session),workflowStatus:status,version:1,createdBy:user._id,header,items});
export async function automaticPutaway(receipt,actor,session) {
  if(!putawayRows(receipt).length)return null;
  const existing=await InternalTransferRequirement.findOne({'header.sourceDocumentId':receipt._id}).session(session);
  if(existing)return {requirement:existing,task:await TransferOrder.findOne({'header.requirementId':existing._id}).session(session)};
  const requirement=await document(InternalTransferRequirement,'ITR',actor,{warehouseId:receipt.header.warehouseId,sourceDocumentId:receipt._id,sourceType:receipt.constructor.collection.name,taskKind:'PUTAWAY'},session);
  await registerWarehouseWork([actor._id], session);
  const task=await document(TransferOrder,'TO',actor,{warehouseId:receipt.header.warehouseId,taskKind:'PUTAWAY',assignedTo:actor._id,requirementId:requirement._id},session);
  // No physical target is invented: task lines are planned when the receiver selects destinations.
  requirement.sources=[sourceLink(receipt)];task.sources=[sourceLink(requirement)];
  await requirement.save({session});await task.save({session});return {requirement,task};
}
/**
 * 30/11/2026: a good receipt line goes to one bin (no qtyBase) or is split across bins (qtyBase on every row).
 * 09/12/2026 (partial putaway): destinations name only the lines confirmed by this request. A single row
 * without qtyBase takes the line's whole remaining quantity. A line's total may be lower than what remains,
 * never higher; `remaining` (receipt line id -> Decimal) comes from the ledger, not from the client.
 */
export function putawayParts(rows,destinations,remaining=new Map(rows.map(row=>[String(row._id),exact(String(row.qtyBase))]))){
  if(!destinations.length)throw validationError('Chọn vị trí đích cho ít nhất một dòng hàng tốt');
  if(destinations.some(row=>!rows.some(item=>same(item._id,row.receiptLineId))))throw validationError('Dòng cất hàng không khớp phiếu nhận');
  return rows.flatMap(row=>{
    const chosen=destinations.filter(value=>same(value.receiptLineId,row._id));
    if(!chosen.length)return [];
    const left=remaining.get(String(row._id))??exact('0'),label=row.productNameSnapshot||'Dòng hàng',unit=row.baseUnitSnapshot||'';
    if(!left.gt(0))throw validationError(`${label}: đã cất đủ, không còn lượng chờ cất`);
    if(chosen.length===1&&!chosen[0].qtyBase)return [{row,parts:[{locationId:chosen[0].locationId,qtyBase:left.toFixed()}]}];
    if(chosen.some(value=>!value.qtyBase))throw validationError('Nhập số lượng cho từng vị trí khi chia một dòng ra nhiều ô');
    const total=chosen.reduce((sum,value)=>sum.plus(value.qtyBase),exact('0'));
    if(total.gt(left))throw validationError(`${label}: số lượng cất ${total.toFixed()} vượt lượng còn chờ cất ${left.toFixed()} ${unit}`.trim());
    return [{row,parts:chosen.map(value=>({locationId:value.locationId,qtyBase:exact(value.qtyBase).toFixed()}))}];
  });
}
const receiptLineOfItem=(item,receipt)=>item.sources?.find(link=>same(link.documentId,receipt._id))?.itemId;
/**
 * Builds the task lines this confirmation posts and returns them. Lines that already moved stock stay as they
 * are. Lines without a movement are only an earlier plan: this request replaces them, except that a line's
 * one-bin plan keeps its item ID when the request puts the same quantity into one bin (stable item IDs).
 */
async function planPutaway(task,requirement,receipt,destinations,session,{remaining,posted}) {
  const rows=putawayRows(receipt);
  const posting = receipt.documentKind === 'PURCHASE'
    ? await StockTransaction.findById(receipt.stockTransactionId).select('movements').session(session) : null;
  const plan=putawayParts(rows,destinations,remaining);
  const planned=task.items.filter(item=>!posted.has(String(item._id)));
  const current=[],fresh=[];
  for(const entry of plan){
    const prior=planned.filter(item=>same(receiptLineOfItem(item,receipt),entry.row._id));
    if(entry.parts.length===1&&prior.length===1&&exact(String(prior[0].qtyBase)).eq(entry.parts[0].qtyBase)){
      const target=await locationAt(entry.parts[0].locationId,task.header.warehouseId,['STORAGE'],session);
      if(same(prior[0].details.fromLocationId,target._id))throw validationError('Vị trí nguồn hoặc đích không hợp lệ');
      prior[0].details.toLocationId=target._id;
      const mirror=requirement.items.find(row=>row.lineNo===prior[0].lineNo);
      if(mirror)mirror.details.toLocationId=target._id;
      current.push(prior[0]);
    } else fresh.push(entry);
  }
  for(const item of planned){
    if(current.includes(item))continue;
    requirement.items.find(row=>row.lineNo===item.lineNo)?.deleteOne();
    item.deleteOne();
  }
  let lineNo=Math.max(0,...task.items.map(row=>row.lineNo),...requirement.items.map(row=>row.lineNo));
  for(const {row,parts} of fresh){
    // 09/12/2026 (user decision): putaway takes good stock only from the staging (tập kết) area.
    const balanceId = posting?.movements.find(move => same(move.sourceLineId, row._id))?.toBalanceId ?? row.details?.destinationBalanceId;
    if (!balanceId) throw validationError('Thiếu giao dịch nhập của dòng hàng');
    const ctx=await sourceContext(balanceId,session);
    if(ctx.balance.qualityStatus!=='GOOD'||ctx.balance.ownerType!=='STORE'||!same(ctx.batch._id,row.lotId)||!same(ctx.product._id,row.productId)||!INBOUND_LOCATION_TYPES.includes(ctx.location?.locationType))throw validationError('Tồn cất hàng không khớp phiếu nhận hàng tốt');
    for(const part of parts){
      const target=await locationAt(part.locationId,task.header.warehouseId,['STORAGE'],session);
      if(!ctx.location||!same(ctx.location.warehouseId,task.header.warehouseId)||same(ctx.location._id,target._id))throw validationError('Vị trí nguồn hoặc đích không hợp lệ');
      if(ctx.product.wholeBaseUnits&&!exact(part.qtyBase).isInteger())throw validationError(`${row.productNameSnapshot||'Dòng hàng'}: số lượng phải là số nguyên ${row.baseUnitSnapshot||''}`.trim());
      lineNo+=1;
      const fields={lineNo,lineKind:'WAREHOUSE_TASK',sources:[sourceLink(receipt,row,part.qtyBase)],details:{sourceBalanceId:ctx.balance._id,sourceBalanceVersion:ctx.balance.version,fromLocationId:ctx.location._id,toLocationId:target._id,qualityCode:ctx.balance.qualityStatus}};
      requirement.items.push(copyItem(row,part.qtyBase,fields));task.items.push(copyItem(row,part.qtyBase,fields));
      current.push(task.items[task.items.length-1]);
    }
  }
  return current;
}
function isTransferSource(ctx, item, warehouseId) {
  return item && ctx.product.isActive && ctx.batch.identificationStatus === 'VERIFIED' &&
    same(ctx.product._id, item.productId) && (!item.lotId || same(ctx.batch._id, item.lotId)) &&
    ctx.balance.ownerType === 'STORE' && ctx.balance.qualityStatus === 'GOOD' &&
    ctx.location?.isActive && ctx.location.locationType === 'STORAGE' && same(ctx.location.warehouseId, warehouseId);
}

async function makeRequestItem(line, lineNo, warehouseId, session, previous) {
  const item = await makeItem(line, lineNo, session, { previous, includeLotLabel: !!line.lotId });
  const allocations = line.sourceLocations ?? previous?.sourceLocations;
  if (!allocations?.length) return item;
  if (!item.lotId) throw validationError('Chọn lô trước khi phân bổ vị trí nguồn');
  const total = allocations.reduce((sum, row) => sum.plus(String(row.qtyBase)), exact('0'));
  if (total.gt(item.qtyBase)) throw validationError('Tổng số lượng các ô vượt số lượng yêu cầu theo đơn vị gốc');

  const contexts = [];
  const locations = new Set();
  for (const row of allocations) {
    const ctx = await sourceContext(row.sourceBalanceId, session);
    if (!isTransferSource(ctx, item, warehouseId)) throw validationError('Vị trí nguồn không có tồn hợp lệ của sản phẩm và lô đã chọn');
    const locationId = String(ctx.location._id);
    if (locations.has(locationId)) throw validationError(`Vị trí ${ctx.location.code} đã được chọn`);
    locations.add(locationId);
    if (ctx.product.wholeBaseUnits && !exact(row.qtyBase).isInteger()) {
      throw validationError(`Vị trí ${ctx.location.code} yêu cầu số lượng nguyên theo đơn vị gốc`);
    }
    contexts.push({ ctx, qtyBase: String(row.qtyBase) });
  }
  const locked = await stocktakeLockedLocations([...locations], session);
  const quantities = await stockQuantities(contexts.map(({ ctx }) => ctx.balance), session);
  item.sourceLocations = contexts.map(({ ctx, qtyBase }) => {
    if (locked.has(String(ctx.location._id))) throw validationError(`Vị trí ${ctx.location.code} đang khóa kiểm kê`);
    const free = quantities.get(String(ctx.balance._id)).free;
    if (free.lt(qtyBase)) throw validationError(`Vị trí ${ctx.location.code} chỉ còn ${free.gt(0) ? free.toFixed() : '0'} ${item.baseUnitSnapshot} khả dụng`);
    return { sourceBalanceId: ctx.balance._id, locationId: ctx.location._id, locationCode: ctx.location.code, qtyBase };
  });
  return item;
}

export function createRequest(user,input) {
  return command(user,'CREATE_TRANSFER_REQUEST','stock_transfer:create',null,input,requestReplay,async(session,actor)=>{
    requireRequestWarehouse(actor,input.sourceWarehouseId,input.destinationWarehouseId);
    if(same(input.sourceWarehouseId,input.destinationWarehouseId)||await Warehouse.countDocuments({_id:{$in:[input.sourceWarehouseId,input.destinationWarehouseId]},isActive:true}).session(session)!==2)throw validationError('Chọn hai kho hoạt động khác nhau');
    const items=[];for(const [i,row]of input.lines.entries())items.push(await makeRequestItem(row,i+1,input.sourceWarehouseId,session));
    await registerWarehouseWork([actor._id], session);
    const request=await document(WarehouseTransferRequest,'TR',actor,{sourceWarehouseId:input.sourceWarehouseId,destinationWarehouseId:input.destinationWarehouseId,neededOn:input.neededOn,reason:input.reason,requestedBy:actor._id,requestedAt:new Date()},session,items,'PENDING_APPROVAL');
    await request.save({session});return{document:request};
  });
}
export function reviewRequest(user,id,input) {
  return command(user,'REVIEW_TRANSFER_REQUEST','stock_transfer:approve',id,input,requestReplay,async(session,actor)=>{
    const request=await requestReplay(id,actor,session);checkVersion(request,input.expectedVersion);
    if(request.workflowStatus!=='PENDING_APPROVAL'||same(request.createdBy,actor._id))throw validationError('Không thể duyệt yêu cầu hoặc tự duyệt');
    // Per-line approval: lines not listed keep the requested quantity; 0 drops the line from the transfer.
    const approvedByLine=new Map(request.items.map(item=>[String(item._id),exact(String(item.qtyBase))]));
    if(input.decision==='APPROVE'&&input.lines){
      for(const row of input.lines){
        const item=request.items.id(row.lineId);if(!item)throw validationError('Dòng duyệt không thuộc yêu cầu');
        const approved=exact(row.approvedQtyBase);
        if(approved.gt(String(item.qtyBase)))throw validationError(`${item.productNameSnapshot||'Dòng hàng'}: lượng duyệt vượt lượng yêu cầu`);
        approvedByLine.set(String(item._id),approved);
      }
    }
    if(input.decision==='APPROVE'){
      if(![...approvedByLine.values()].some(value=>value.gt(0)))throw validationError('Cần duyệt ít nhất một dòng có số lượng lớn hơn 0; nếu không hãy từ chối yêu cầu');
      // Stock is not reserved until dispatch, so confirm now that the approved quantity is still free at the source.
      const checks=new Map((await transferStockCheck(request,session)).map(row=>[row.lineId,row]));
      for(const item of request.items){
        const approved=approvedByLine.get(String(item._id)),free=exact(checks.get(String(item._id)).sourceFreeQtyBase);
        if(approved.gt(free))throw validationError(`${item.productNameSnapshot||'Dòng hàng'}${item.lotLabelSnapshot?` (lô ${item.lotLabelSnapshot})`:''}: chỉ còn ${free.toFixed()} ${item.baseUnitSnapshot} khả dụng tại kho nguồn, không đủ ${approved.toFixed()} để duyệt`);
      }
    }
    const reviewReason=input.reason??(input.lines?.length?'Duyệt, điều chỉnh số lượng một số dòng':'Duyệt');
    const approval=await new ApprovalHistory({decisionKey:hash({id,version:request.version,key:input.idempotencyKey}),
      subjectType:'warehouse_transfer_requests',subjectId:request._id,subjectRevision:request.version,decisionScope:'TRANSFER',
      reviewedContent:request.toObject(),decision:input.decision,reason:reviewReason,requestedBy:request.createdBy,decidedBy:actor._id,decidedAt:new Date(),recordedAt:new Date(),
      authoritySnapshot:{roleCode:currentRole(actor).code,permissionCode:'stock_transfer:approve',warehouseIds:actor.warehouseIds},
      itemDecisions:request.items.map(item=>{const approved=input.decision==='APPROVE'?approvedByLine.get(String(item._id)).toFixed():'0';return{itemId:item._id,approvedQtyBase:approved,outcome:input.decision==='APPROVE'&&exact(approved).eq(0)?'REJECT':input.decision};})}).save({session});
    for(const item of request.items){
      item.approvedQtyBase=input.decision==='APPROVE'?approvedByLine.get(String(item._id)).toFixed():'0';
      // A lowered approval must not leave planned bin quantities above what may be dispatched.
      let room=exact(item.approvedQtyBase);
      for(const entry of item.sourceLocations??[]){const keep=exact(String(entry.qtyBase)).gt(room)?room:exact(String(entry.qtyBase));entry.qtyBase=keep.toFixed();room=room.minus(keep);}
      if(item.sourceLocations?.length)item.sourceLocations=item.sourceLocations.filter(entry=>exact(String(entry.qtyBase)).gt(0));
    }
    await registerWarehouseWork([actor._id], session);
    request.workflowStatus=input.decision==='APPROVE'?'APPROVED':input.decision==='REVISE'?'REVISION_REQUIRED':'REJECTED';request.header.approvedRevision=request.version;
    request.header.approvedVersion=request.version+1;request.header.reviewedBy=actor._id;request.header.reviewedAt=new Date();
    request.header.approvalStatus=request.workflowStatus;if(input.decision==='REJECT')request.header.rejectionReason=input.reason;
    return{document:await saveVersion(request,input.expectedVersion,session),versionBefore:input.expectedVersion,decisionId:approval._id};
  });
}
export function createDispatch(user,id,input) {
  return command(user,'CREATE_TRANSFER_DISPATCH','stock_transfer:dispatch',id,input,dispatchReplay,async(session,actor)=>{
    const request=await find(WarehouseTransferRequest,id,session);requireWarehouseAccess(actor,request.header.sourceWarehouseId);checkVersion(request,input.expectedVersion);
    if(request.workflowStatus!=='APPROVED')throw validationError('Yêu cầu chưa được duyệt hoặc đã đóng');
    const existing=await TransferDispatch.find({'header.requestId':id,workflowStatus:{$ne:'CANCELLED'}}).session(session);
    const totals = new Map();
    const addTotal = (map, key, qtyBase) => {
      const total = (map.get(key) ?? exact('0')).plus(String(qtyBase));
      map.set(key, total);
      return total;
    };
    for (const item of existing.flatMap(row => row.items)) {
      addTotal(totals, String(item.details.requestLineId), item.qtyBase);
    }
    const sources = [];
    const decrease = new Map();
    for (const row of input.lines) {
      const origin = request.items.id(row.requestLineId);
      if (!origin) throw validationError('Dòng không thuộc TR');
      const ctx = await sourceContext(row.sourceBalanceId, session);
      if (!isTransferSource(ctx, origin, request.header.sourceWarehouseId)) throw validationError('Tồn không đủ điều kiện xuất');
      sources.push(ctx);
      if (ctx.location.isPickable) addProductQuantity(decrease, origin.productId, row.qtyBase);
    }
    await assertNetDecrease(decrease, session);
    await registerWarehouseWork([actor._id], session);
    const outbound=await document(TransferDispatch,'TD',actor,{requestId:request._id,dispatchedBy:actor._id,dispatchedAt:new Date(),approvedRevision:request.header.approvedRevision,sourceWarehouseId:request.header.sourceWarehouseId,destinationWarehouseId:request.header.destinationWarehouseId},session,[],'DRAFT');
    for(const [i,row]of input.lines.entries()){
      const origin=request.items.id(row.requestLineId);
      const ctx=sources[i];
      // Different lines may reserve from the same balance during this command.
      ctx.balance=await InventoryBalance.findById(ctx.balance._id).session(session);
      const total = addTotal(totals, String(origin._id), row.qtyBase);
      const approved = exact(origin.approvedQtyBase);
      if (total.gt(approved)) throw validationError('Tổng các đợt vượt lượng duyệt');
      if (origin.sourceLocations?.length) {
        if (ctx.product.wholeBaseUnits && !exact(row.qtyBase).isInteger()) throw validationError(`Vị trí ${ctx.location.code} yêu cầu số lượng nguyên theo đơn vị gốc`);
        // User decision 30/11/2026: planned bin quantities are a guide only. A bin may give more than planned (the picker
        // can change their mind on the floor) as long as the line stays within the approved total (checked above) and
        // the bin's free stock (checked below). No room is held back for other planned bins.
      }
      await locationAt(row.stagingLocationId,request.header.sourceWarehouseId,['STAGING'],session);
      await guardLocations([ctx.location._id,row.stagingLocationId],session);
      if(exact(row.qtyBase).gt(await freeQuantity(ctx.balance,session)))throw validationError('Không đủ tồn khả dụng để giữ cho phiếu xuất');
      const lock=await InventoryBalance.updateOne({_id:ctx.balance._id,version:ctx.balance.version},{$inc:{version:1}},{session});if(lock.matchedCount!==1)throw validationError('Tồn đã thay đổi');
      await new StockReservation({demandRef:{documentType:'warehouse_transfer_requests',documentId:request._id,itemId:origin._id},executionRef:{documentType:'transfer_dispatches',documentId:outbound._id},balanceId:ctx.balance._id,reservedQty:row.qtyBase,creationKey:hash({dispatch:String(outbound._id),line:i}),createdBy:actor._id}).save({session});
      outbound.items.push(copyItem(origin,row.qtyBase,{lineNo:i+1,lineKind:'TRANSFER_OUTBOUND',lotId:ctx.batch._id,
        ...(origin.sourceLocations?.length && { enteredUnit: origin.baseUnitSnapshot, baseUnitsPerUnit: '1', enteredQty: row.qtyBase }),
        sources:[sourceLink(request,origin,row.qtyBase)],details:{requestLineId:origin._id,sourceBalanceId:ctx.balance._id,stagingLocationId:row.stagingLocationId}}));
    }
    // A request line that has no fixed lot must not silently mix lots: tiles of different lots can differ in tone and size.
    const lotsByRequestLine=new Map();
    for(const item of existing.flatMap(row=>row.items))addLot(lotsByRequestLine,item.details.requestLineId,item.lotId);
    for(const item of outbound.items)addLot(lotsByRequestLine,item.details.requestLineId,item.lotId);
    const mixed=request.items.filter(origin=>!origin.lotId&&(lotsByRequestLine.get(String(origin._id))?.size??0)>1);
    if(mixed.length){
      if(!input.acceptMixedLots)throw validationError(`${mixed.map(origin=>origin.productNameSnapshot||'Dòng hàng').join(', ')} sẽ được xuất từ nhiều lô, có thể lệch tông màu hoặc kích thước. Chọn một lô duy nhất hoặc xác nhận chấp nhận trộn lô`);
      outbound.header.mixedLots=true;outbound.header.mixedLotAcceptedBy=actor._id;
    }
    outbound.sources=[sourceLink(request)];await outbound.save({session});
    // Contending dispatches must write the same request before consuming its allowance.
    await saveVersion(request,request.version,session);
    return{document:outbound};
  });
}
export function createRequirement(user,id,input) {
  return command(user,'CREATE_TRANSFER_REQUIREMENT','stock_transfer:read',id,input,taskReplay,async(session,actor)=>{
    let source=await TransferDispatch.findById(id).session(session),picking=Boolean(source);
    if(!source)source=await find(GoodsReceipt,id,session);
    const purchase=!picking&&source.documentKind==='PURCHASE';
    if(!picking&&!purchase&&source.documentKind!=='TRANSFER')throw notFoundError();
    const outbound=picking?source:purchase?null:await find(TransferDispatch,source.header.dispatchId,session);
    const request=outbound&&await find(WarehouseTransferRequest,outbound.header.requestId,session);
    requirePermission(actor,picking?'stock_transfer:dispatch':'stock_transfer:receive');
    const warehouseId=picking?request.header.sourceWarehouseId:source.header.warehouseId;requireWarehouseAccess(actor,warehouseId);
    if(!picking&&request&&!same(request.header.destinationWarehouseId,warehouseId))throw notFoundError();
    if(purchase&&(input.destinations||source.workflowStatus!=='POSTED'||!source.stockTransactionId||
      await StockTransaction.exists({reversedTransactionId:source.stockTransactionId}).session(session)))throw validationError('Phiếu nhập mua chưa đủ điều kiện lập phiếu cất');
    if(!picking&&!input.destinations){
      const existing=await InternalTransferRequirement.findOne({'header.sourceDocumentId':source._id}).session(session);
      if(existing){const task=await TransferOrder.findOne({'header.requirementId':existing._id}).session(session);if(!task)throw validationError('Yêu cầu nội bộ thiếu TO');return {document:task,versionBefore:task.version};}
      checkVersion(source,input.expectedVersion);
      if(source.workflowStatus!=='POSTED'||(request&&request.workflowStatus!=='APPROVED'))throw validationError('Nguồn chưa đủ điều kiện');
      if(request)await saveVersion(request,request.version,session);
      await saveVersion(source,source.version,session);
      const created=await automaticPutaway(source,actor,session);
      if(!created)throw validationError('Phiếu nhận toàn hàng lỗi không cần lệnh xếp hàng');
      return {document:created.task,resultRefs:[{documentType:'internal_transfer_requirements',documentId:created.requirement._id,revision:created.requirement.version}]};
    }
    checkVersion(source,input.expectedVersion);
    if(source.workflowStatus!==(picking?'DRAFT':'POSTED')||request.workflowStatus!=='APPROVED')throw validationError('Nguồn chưa đủ điều kiện');
    // Lock the source document before checking the one-to-one relationship. A
    // concurrent creator will retry against the new version and see the ITR.
    await saveVersion(source,source.version,session);
    if(await InternalTransferRequirement.exists({'header.sourceDocumentId':id}).session(session))throw validationError('Nguồn đã có yêu cầu nội bộ');
    const requirement=await document(InternalTransferRequirement,'ITR',actor,{warehouseId,sourceDocumentId:source._id,sourceType:source.constructor.collection.name,taskKind:picking?'PICK':'PUTAWAY'},session);
    let assignee=actor;
    if((input.assigneeId||input.pickerName)&&!picking)throw validationError('Chỉ chọn người thực hiện cho TO lấy hàng');
    if(picking&&input.assigneeId&&!same(input.assigneeId,actor._id)){
      assignee=await User.findById(input.assigneeId).populate('roleId').session(session);
      if(!assignee||!assignee.isActive||!canAccessWarehouse(assignee,warehouseId)||!hasPermission(assignee,'stock_transfer:dispatch'))throw validationError('Người thực hiện không thuộc kho nguồn hoặc không có quyền xuất kho');
    }else if(picking&&!input.assigneeId&&currentRole(actor)?.code!=='WAREHOUSE'){
      // Created by someone who is not warehouse staff (e.g. the owner): default to the warehouse keeper when there is exactly one.
      const staff=(await User.find({isActive:true,warehouseIds:warehouseId}).populate('roleId').session(session))
        .filter(row=>currentRole(row)?.code==='WAREHOUSE'&&hasPermission(row,'stock_transfer:dispatch'));
      if(staff.length===1)assignee=staff[0];
    }
    await registerWarehouseWork([actor._id, assignee._id], session);
    const task=await document(TransferOrder,'TO',actor,{warehouseId,taskKind:picking?'PICK':'PUTAWAY',assignedTo:assignee._id,requirementId:requirement._id,...(picking&&input.pickerName&&{pickerName:input.pickerName})},session);
    const rows=source.items.filter(item=>picking||item.details.qualityCode!=='DAMAGED');
    const destinations=input.destinations??[];
    if(!picking&&(destinations.length!==rows.length||new Set(destinations.map(row=>row.receiptLineId)).size!==rows.length))throw validationError('Chọn đích cho tất cả dòng hàng tốt');
    if(!rows.length)throw validationError('Phiếu nhận toàn hàng lỗi không cần lệnh xếp hàng');
    const ownedReservations=picking?await StockReservation.find({'executionRef.documentType':'transfer_dispatches','executionRef.documentId':source._id}).session(session):[];
    const decrease = new Map();
    const pickingSources = new Map();
    if (picking) {
      const held = new Map();
      for (const reservation of ownedReservations) addProductQuantity(held, reservation.balanceId, remainingReservation(reservation));
      for (const row of rows) {
        const ctx = await sourceContext(row.details.sourceBalanceId, session);
        pickingSources.set(String(row._id), ctx);
        const key = String(ctx.balance._id);
        const quantity = exact(row.qtyBase);
        const existing = held.get(key) ?? exact(0);
        const uncovered = quantity.minus(existing);
        held.set(key, uncovered.lt(0) ? uncovered.negated() : exact(0));
        if (ctx.location?.isPickable && uncovered.gt(0)) addProductQuantity(decrease, row.productId, uncovered);
      }
      await assertNetDecrease(decrease, session);
    }
    const totals=new Map();
    for(const [i,row]of rows.entries()){
      const ctx=picking ? pickingSources.get(String(row._id)) : await sourceContext(row.details.destinationBalanceId,session);
      const destinationId=picking?row.details.stagingLocationId:destinations.find(value=>same(value.receiptLineId,row._id))?.locationId;
      const to=await locationAt(destinationId,warehouseId,[picking?'STAGING':'STORAGE'],session);
      if(!ctx.location||!same(ctx.location.warehouseId,warehouseId)||same(ctx.location._id,to._id))throw validationError('Vị trí nguồn hoặc đích không hợp lệ');
      const total=(totals.get(String(ctx.balance._id))??exact('0')).plus(String(row.qtyBase));totals.set(String(ctx.balance._id),total);
      if(total.gt((await freeQuantity(ctx.balance,session)).plus(ownedReservations.filter(r=>same(r.balanceId,ctx.balance._id)).reduce((n,r)=>n.plus(remainingReservation(r)),exact('0')))))throw validationError('Không đủ tồn để lập lệnh');
      const fields={lineNo:i+1,lineKind:'WAREHOUSE_TASK',sources:[sourceLink(source,row,row.qtyBase)],details:{sourceBalanceId:ctx.balance._id,sourceBalanceVersion:ctx.balance.version,fromLocationId:ctx.location._id,toLocationId:to._id,qualityCode:ctx.balance.qualityStatus,ownerType:ctx.balance.ownerType,ownerId:ctx.balance.ownerId}};
      requirement.items.push(copyItem(row,row.qtyBase,fields));task.items.push(copyItem(row,row.qtyBase,fields));
    }
    await guardLocations(task.items.flatMap(row=>[row.details.fromLocationId,row.details.toLocationId]),session);
    requirement.sources=[sourceLink(source)];task.sources=[sourceLink(requirement)];
    if(!rows.length){requirement.workflowStatus='COMPLETED';task.workflowStatus='CONFIRMED';}
    await requirement.save({session});await task.save({session});
    for(const reservation of ownedReservations){reservation.executionRef={documentType:'transfer_orders',documentId:task._id};reservation.updatedBy=actor._id;await saveVersion(reservation,reservation.version,session);}
    return{document:task,resultRefs:[{documentType:'internal_transfer_requirements',documentId:requirement._id,revision:requirement.version}]};
  });
}
// Storekeeper moves part of a request line between bins (ô) while handing goods over: task, requirement and dispatch lines and the
// stock reservations follow the real split. Each bin must stay within its free stock; a lower total than planned is a short pick.
async function reallocatePick({task,requirement,outbound,source,request,input,actor,session}){
  const originOf=item=>outbound.items.id(item.sources.find(link=>same(link.documentId,source._id))?.itemId);
  const groups=new Map(), templates=new Map();
  for(const item of task.items){
    const origin=originOf(item);if(!origin)throw validationError('Dòng lấy hàng không khớp phiếu xuất');
    const key=String(origin.details.requestLineId),group=groups.get(key)??{planned:exact('0'),rows:[]};
    if(!templates.has(key))templates.set(key,{sample:item,sampleOrigin:origin});
    group.planned=group.planned.plus(String(item.qtyBase));group.rows.push({balanceId:String(item.details.sourceBalanceId),qty:String(item.qtyBase)});groups.set(key,group);
  }
  const {changes,short}=planPickAllocations(groups,input.allocations.map(row=>({...row,requestLineId:String(row.requestLineId),sourceBalanceId:String(row.sourceBalanceId)})));
  if(short&&!input.shortReason)throw validationError('Nhập lý do lấy thiếu');
  const decrease = new Map();
  const sources = new Map();
  for (const change of changes) {
    const demand = request.items.id(change.requestLineId);
    if (!demand) throw validationError('Dòng không thuộc TR');
    const ctx = await sourceContext(change.balanceId, session);
    if (change.next.gt(change.current) && !isTransferSource(ctx, demand, request.header.sourceWarehouseId)) {
      throw validationError('Tồn không đủ điều kiện xuất');
    }
    sources.set(change.balanceId, ctx);
  }
  const locked = await stocktakeLockedLocations([...sources.values()].map(ctx => ctx.location?._id), session);
  for (const change of changes) {
    const ctx = sources.get(change.balanceId);
    if (ctx.location?.isPickable && !locked.has(String(ctx.location._id))) {
      addProductQuantity(decrease, ctx.product._id, change.next.minus(change.current));
    }
  }
  await assertNetDecrease(decrease, session);
  const setQty=(row,qty)=>{if(!row)return;row.qtyBase=qty.toFixed();const entered=qty.div(String(row.baseUnitsPerUnit));row.enteredQty=(entered.decimalPlaces()>6?entered.toDecimalPlaces(6):entered).toFixed();};
  const mirrorOf=item=>requirement.items.find(row=>row.lineNo===item.lineNo&&same(row.details.sourceBalanceId,item.details.sourceBalanceId));
  const itemFor=change=>task.items.find(row=>String(row.details.sourceBalanceId)===change.balanceId&&String(originOf(row).details.requestLineId)===change.requestLineId);
  // Release first so stock freed from one bin never has to be re-held within the same call.
  for(const change of [...changes.filter(row=>row.next.lt(row.current)),...changes.filter(row=>row.next.gt(row.current))]){
    const item=itemFor(change);
    if(change.next.lt(change.current)){
      let release=change.current.minus(change.next);
      const held=await StockReservation.find({'executionRef.documentType':'transfer_orders','executionRef.documentId':task._id,'demandRef.itemId':change.requestLineId,balanceId:change.balanceId}).session(session);
      for(const reservation of held){
        const room=remainingReservation(reservation),part=room.lt(release)?room:release;
        if(part.lte(0))continue;
        reservation.releasedQty=exact(String(reservation.releasedQty)).plus(part).toFixed();reservation.updatedBy=actor._id;
        await saveVersion(reservation,reservation.version,session);release=release.minus(part);
      }
      const origin=originOf(item),mirror=mirrorOf(item);
      if(change.next.eq(0)){origin.deleteOne();mirror?.deleteOne();item.deleteOne();}else{setQty(origin,change.next);setQty(mirror,change.next);setQty(item,change.next);}
      continue;
    }
    // Increase or new bin: the bin must be a valid storage source for this request line and have enough free stock.
    const delta=change.next.minus(change.current),demand=request.items.id(change.requestLineId);
    const ctx=sources.get(change.balanceId);
    ctx.balance=await InventoryBalance.findById(ctx.balance._id).session(session);
    if(ctx.product.wholeBaseUnits&&!change.next.isInteger())throw validationError(`Vị trí ${ctx.location.code} yêu cầu số lượng nguyên theo đơn vị gốc`);
    await guardLocations([ctx.location._id],session);
    if(delta.gt(await freeQuantity(ctx.balance,session,task._id)))throw validationError(`Ô ${ctx.location.code} không đủ tồn khả dụng`);
    const lock=await InventoryBalance.updateOne({_id:ctx.balance._id,version:ctx.balance.version},{$inc:{version:1}},{session});if(lock.matchedCount!==1)throw validationError('Tồn đã thay đổi');
    await new StockReservation({demandRef:{documentType:'warehouse_transfer_requests',documentId:request._id,itemId:demand._id},executionRef:{documentType:'transfer_orders',documentId:task._id},balanceId:ctx.balance._id,reservedQty:delta.toFixed(),creationKey:hash({task:String(task._id),balance:change.balanceId,line:change.requestLineId,key:input.idempotencyKey}),createdBy:actor._id}).save({session});
    if(item){setQty(originOf(item),change.next);setQty(mirrorOf(item),change.next);setQty(item,change.next);continue;}
    const {sample,sampleOrigin}=templates.get(change.requestLineId);
    const lineNo=Math.max(0,...outbound.items.map(row=>row.lineNo))+1;
    outbound.items.push(copyItem(sampleOrigin,change.next.toFixed(),{lineNo,lineKind:'TRANSFER_OUTBOUND',lotId:ctx.batch._id,
      sources:[sourceLink(request,demand,change.next.toFixed())],details:{requestLineId:demand._id,sourceBalanceId:ctx.balance._id,stagingLocationId:sampleOrigin.details.stagingLocationId}}));
    const created=outbound.items[outbound.items.length-1];
    const fields={lineNo,lineKind:'WAREHOUSE_TASK',sources:[sourceLink(source,created,created.qtyBase)],details:{sourceBalanceId:ctx.balance._id,sourceBalanceVersion:ctx.balance.version+1,fromLocationId:ctx.location._id,toLocationId:sample.details.toLocationId,qualityCode:ctx.balance.qualityStatus,ownerType:ctx.balance.ownerType,ownerId:ctx.balance.ownerId}};
    requirement.items.push(copyItem(created,created.qtyBase,fields));task.items.push(copyItem(created,created.qtyBase,fields));
  }
  if(!task.items.length)throw validationError('Cần lấy ít nhất một dòng; nếu không hãy hủy phiếu xuất');
  if(short)outbound.header.shortPickReason=input.shortReason;
}
/**
 * 30/11/2026 (user decision): at the handover, dispatch lines with the same request line and lot become one line before any stock moves,
 * so the handover, the in-transit stock, the receipt and the putaway all carry one line. The first line (lowest lineNo) keeps its ID;
 * its sourceBalanceId stays that of its first bin, and the per-bin picks remain on the TO and ITR lines, now linked to the kept line.
 */
export function mergeDispatchLines(outbound,task,requirement,request){
  const groups=new Map();
  for(const item of [...outbound.items].sort((x,y)=>x.lineNo-y.lineNo)){
    const key=String(item.details?.requestLineId)+':'+String(item.lotId??'');
    groups.set(key,[...(groups.get(key)??[]),item]);
  }
  for(const rows of groups.values()){
    if(rows.length<2)continue;
    const [kept,...merged]=rows,ids=new Set(merged.map(row=>String(row._id)));
    const total=rows.reduce((sum,row)=>sum.plus(String(row.qtyBase)),exact('0'));
    kept.qtyBase=total.toFixed();
    const entered=total.div(String(kept.baseUnitsPerUnit));kept.enteredQty=(entered.decimalPlaces()>6?entered.toDecimalPlaces(6):entered).toFixed();
    const demand=request.items.id(kept.details.requestLineId);
    kept.sources=[sourceLink(request,demand??{_id:kept.details.requestLineId},total.toFixed())];
    for(const row of [...task.items,...requirement.items])for(const link of row.sources??[])
      if(same(link.documentId,outbound._id)&&ids.has(String(link.itemId)))link.itemId=kept._id;
    for(const row of merged)row.deleteOne();
  }
}
/**
 * Confirms a PICK task, or one putaway of a PUTAWAY task. 09/12/2026: a PUTAWAY task may be confirmed several
 * times (OPEN -> PARTIAL -> CONFIRMED). Each request posts only its own lines; what remains is read from the
 * task's stock transactions. The response adds `putaway` quantities (same numbers on an idempotent replay).
 */
export async function confirmTask(user,id,input) {
  const result=await confirmTaskCommand(user,id,input);
  // Read after commit: a failure here must not turn a committed confirmation into an error response.
  const putaway=await putawayConfirmationSummary(result).catch(()=>undefined);
  return putaway?{...result,putaway}:result;
}
function confirmTaskCommand(user,id,input) {
  return command(user,'CONFIRM_TRANSFER_TASK','stock_transfer:read',id,input,taskReplay,async(session,actor)=>{
    const task=await taskReplay(id,actor,session);checkVersion(task,input.expectedVersion);
    const confirmable=task.workflowStatus==='OPEN'||(task.header.taskKind==='PUTAWAY'&&task.workflowStatus==='PARTIAL');
    if(!confirmable||!task.header.requirementId)throw validationError('Lệnh không còn mở hoặc không thuộc BF04');
    const requirement=await find(InternalTransferRequirement,task.header.requirementId,session),picking=task.header.taskKind==='PICK';
    if(picking&&input.destinations)throw validationError('Đích cất hàng chỉ dùng cho TO PUTAWAY');
    requirePermission(actor,picking?'stock_transfer:dispatch':'stock_transfer:receive');
    const source=await find(picking?TransferDispatch:GoodsReceipt,requirement.header.sourceDocumentId,session);
    const purchase = !picking && source.documentKind === 'PURCHASE';
    if (!picking && ((!purchase && source.documentKind !== 'TRANSFER') || !same(source.header.warehouseId, task.header.warehouseId))) throw notFoundError();
    const outbound=picking?source:purchase?null:await find(TransferDispatch,source.header.dispatchId,session);
    const request=outbound && await find(WarehouseTransferRequest,outbound.header.requestId,session);
    if((request && request.workflowStatus!=='APPROVED')||source.workflowStatus!==(picking?'DRAFT':'POSTED')||requirement.workflowStatus!=='OPEN')throw validationError('Nguồn không còn hiệu lực');
    if(picking&&!same(outbound.createdBy,actor._id)&&!same(task.header.assignedTo,actor._id))throw forbiddenError('Chỉ người lập phiếu xuất hoặc người được giao lấy hàng được xác nhận');
    if(!picking&&(input.pickedLines||input.allocations||input.shortReason))throw validationError('Lấy thiếu chỉ dùng cho TO lấy hàng');
    if(picking&&input.allocations&&input.pickedLines)throw validationError('Không gửi đồng thời lượng lấy theo dòng và theo ô');
    if (request) await saveVersion(request,request.version,session);
    // 09/12/2026: lines this request moves. PICK moves every task line; PUTAWAY only the lines of this putaway.
    let moving=task.items,remaining=null;
    if(!picking){
      const postings=await taskPostings(task._id,session),posted=postedItemIds(postings);
      remaining=new Map(putawayProgress(task,source,postings).map(row=>[row.receiptLineId,exact(row.remainingQtyBase)]));
      if(!input.destinations?.length)throw validationError('Chọn vị trí đích cho ít nhất một dòng hàng tốt');
      moving=await planPutaway(task,requirement,source,input.destinations,session,{remaining,posted});
    }
    if(picking&&input.allocations?.length)await reallocatePick({task,requirement,outbound,source,request,input,actor,session});
    const locations=(picking?task.items:moving).flatMap(item=>[item.details.fromLocationId,item.details.toLocationId]);await guardLocations(locations,session);
    if(picking&&!input.recipientName?.trim())throw validationError('Cần tên người nhận bàn giao');
    if(picking&&input.pickedLines?.length){
      // Short pick: release the unpicked part of each reservation and shrink the task, requirement and dispatch lines to what was really picked.
      if(!input.shortReason)throw validationError('Nhập lý do lấy thiếu');
      const picked=new Map(input.pickedLines.map(row=>[row.taskLineId,exact(row.pickedQtyBase)]));
      for(const key of picked.keys())if(!task.items.id(key))throw validationError('Dòng lấy hàng không thuộc TO');
      for(const item of [...task.items]){
        const pickedQty=picked.get(String(item._id));if(!pickedQty)continue;
        const planned=exact(String(item.qtyBase));
        if(pickedQty.gt(planned))throw validationError('Lượng lấy vượt lượng trong TO');
        if(pickedQty.eq(planned))continue;
        let release=planned.minus(pickedQty);
        const held=await StockReservation.find({'executionRef.documentType':'transfer_orders','executionRef.documentId':task._id,balanceId:item.details.sourceBalanceId}).session(session);
        for(const reservation of held){
          const room=remainingReservation(reservation),part=room.lt(release)?room:release;
          if(part.lte(0))continue;
          reservation.releasedQty=exact(String(reservation.releasedQty)).plus(part).toFixed();reservation.updatedBy=actor._id;
          await saveVersion(reservation,reservation.version,session);release=release.minus(part);
        }
        const origin=outbound.items.id(item.sources.find(link=>same(link.documentId,source._id))?.itemId);
        const mirror=requirement.items.find(row=>row.lineNo===item.lineNo&&same(row.details.sourceBalanceId,item.details.sourceBalanceId));
        const shrink=(row)=>{
          if(!row)return;
          if(pickedQty.eq(0)){row.deleteOne();return;}
          row.qtyBase=pickedQty.toFixed();
          const entered=pickedQty.div(String(row.baseUnitsPerUnit));row.enteredQty=(entered.decimalPlaces()>6?entered.toDecimalPlaces(6):entered).toFixed();
        };
        shrink(origin);shrink(mirror);shrink(item);
      }
      if(!task.items.length)throw validationError('Cần lấy ít nhất một dòng; nếu không hãy hủy phiếu xuất');
      outbound.header.shortPickReason=input.shortReason;
    }
    // 30/11/2026: goods of one request line and lot picked from several bins meet at the staging area as one line; the bins stay on the TO lines.
    if (picking) {
      mergeDispatchLines(outbound,task,requirement,request);
      await checkDestinationSpace(request.header.destinationWarehouseId, outbound.items, session);
    }
    if(picking){const reservations=await StockReservation.find({'executionRef.documentType':'transfer_orders','executionRef.documentId':task._id}).session(session);for(const r of reservations){r.consumedQty=exact(r.consumedQty).plus(remainingReservation(r)).toFixed();r.updatedBy=actor._id;await saveVersion(r,r.version,session);}}
    const posting=beginStock(picking?outbound:task,actor,picking?'TRANSFER_DISPATCH':purchase?'PURCHASE_PUTAWAY':'TRANSFER_PUTAWAY',input);
    for(const item of picking?task.items:moving){
      const ctx=await sourceContext(item.details.sourceBalanceId,session),origin=source.items.id(item.sources.find(link=>same(link.documentId,source._id))?.itemId);
      if(!origin||!same(ctx.batch._id,item.lotId)||ctx.balance.qualityStatus!==item.details.qualityCode||!ctx.product.isActive)throw validationError('Nguồn không khớp lệnh');
      await locationAt(item.details.toLocationId,task.header.warehouseId,[picking?'STAGING':'STORAGE'],session);
      const destination=await balanceAt({type:'LOCATION',locationId:item.details.toLocationId},ctx.balance,ctx.balance.qualityStatus,session);
      await moveStock(ctx.balance._id,destination._id,item.qtyBase,picking?origin._id:item._id,posting,actor,session,{
        excludeTaskId:id, allowOpening:picking,
        measuredLoad: input.destinations?.find(row => same(row.receiptLineId, origin._id) && same(row.locationId, item.details.toLocationId))?.measuredLoad,
      });
      if(picking){
        const transit=await balanceAt({type:'IN_TRANSIT',dispatchLineId:origin._id},ctx.balance,ctx.balance.qualityStatus,session);
        await moveStock(destination._id,transit._id,item.qtyBase,origin._id,posting,actor,session,{excludeTaskId:id,allowOpening:true});
      }
    }
    await verifyCapacity(locations,session, picking ? undefined : moving.map(item => item.details.toLocationId), picking ? undefined : {accepted: input.acceptedRackFit});await posting.save({session});
    if(picking){outbound.handovers ??= [];outbound.handovers.push({...await nextDocumentFields(TransferDispatch,'HO',outbound.header.sourceWarehouseId,session),workflowStatus:'CONFIRMED',version:1,createdBy:actor._id,header:{relatedDocumentId:outbound._id,recipientName:input.recipientName,vehiclePlate:input.vehiclePlate,driverName:input.driverName,driverPhone:input.driverPhone,note:input.note,handedOverAt:new Date(),confirmedBy:actor._id},items:outbound.items.map((i,index)=>copyItem(i,i.qtyBase,{lineNo:index+1,sources:[sourceLink(outbound,i,i.qtyBase)]}))});outbound.workflowStatus='POSTED';outbound.header.dispatchedBy=actor._id;outbound.header.dispatchedAt=new Date();outbound.stockTransactionId=posting._id;await saveVersion(outbound,outbound.version,session);
      let draftReceipt = await TransferReceipt.findOne({ 'header.dispatchId': outbound._id, workflowStatus: 'DRAFT' }).session(session);
      if (!draftReceipt) {
        draftReceipt = await document(
          TransferReceipt,
          'MWTR',
          actor,
          {
            dispatchId: outbound._id,
            warehouseId: request.header.destinationWarehouseId,
            receivedBy: actor._id,
            receivedAt: new Date(),
          },
          session,
          outbound.items.map((origin, index) =>
            copyItem(origin, origin.qtyBase, {
              lineNo: index + 1,
              lineKind: 'TRANSFER_RECEIPT',
              sources: [sourceLink(outbound, origin, origin.qtyBase)],
              details: { dispatchLineId: origin._id, qualityCode: 'GOOD' },
            }),
          ),
          'DRAFT',
        );
        draftReceipt.sources = [sourceLink(outbound)];
        await draftReceipt.save({ session });
      }
    }
    // 09/12/2026: a putaway completes the TO only when no receipt line has a quantity left; otherwise PARTIAL
    // (the ITR stays OPEN). task.stockTransactionId names the latest posting; each operation record keeps its own.
    let complete=true;
    if(!picking){
      const moved=new Map();
      for(const item of moving){const line=String(receiptLineOfItem(item,source));moved.set(line,(moved.get(line)??exact('0')).plus(String(item.qtyBase)));}
      complete=[...remaining].every(([line,left])=>left.minus(moved.get(line)??exact('0')).lte(0));
    }
    // 09/12/2026 (Phase 5E): what was put away consumes the TO's destination reservations; a finished TO releases the rest.
    if(!picking)consumeDestinationReservations(task,moving.map(item=>({receiptLineId:receiptLineOfItem(item,source),locationId:item.details.toLocationId,qtyBase:item.qtyBase})),{complete});
    if(complete)requirement.workflowStatus='COMPLETED';
    await saveVersion(requirement,requirement.version,session);
    task.workflowStatus=complete?'CONFIRMED':'PARTIAL';task.stockTransactionId=posting._id;
    if(complete){task.header.confirmedBy=actor._id;task.header.confirmedAt=new Date();}
    const saved=await saveVersion(task,input.expectedVersion,session);
    if(!picking && request && complete)await completeTransferIfReady(request,actor,session);
    return{document:saved,versionBefore:input.expectedVersion,stockTransactionId:posting._id};
  });
}
export function receiveTransfer(user,id,input) {
  return command(user,'RECEIVE_TRANSFER','stock_transfer:receive',id,input,receiptReplay,async(session,actor)=>{
    const outbound=await find(TransferDispatch,id,session);checkVersion(outbound,input.expectedVersion);
    const request=await find(WarehouseTransferRequest,outbound.header.requestId,session);requireWarehouseAccess(actor,request.header.destinationWarehouseId);
    if(outbound.workflowStatus!=='POSTED'||request.workflowStatus!=='APPROVED')throw validationError('Nguồn chưa thực xuất hoặc đã đóng');
    if(same(outbound.header.dispatchedBy,actor._id))throw forbiddenError('Người nhận phải khác người xuất');
    await saveVersion(request,request.version,session);
    await guardLocations(input.lines.map(row=>row.locationId),session);
    const now = new Date();
    const existingDraft = await TransferReceipt.findOne({ 'header.dispatchId': outbound._id, workflowStatus: 'DRAFT' }).session(session);
    const receipt = existingDraft ?? await document(
      TransferReceipt,
      'MWTR',
      actor,
      {
        dispatchId: outbound._id,
        warehouseId: request.header.destinationWarehouseId,
        receivedBy: actor._id,
        receivedAt: now,
      },
      session,
      [],
      'POSTED',
    );
    if (existingDraft) {
      receipt.workflowStatus = 'POSTED';
      receipt.postedBy = actor._id;
      receipt.postedAt = now;
      receipt.occurredAt = now;
      receipt.header.receivedBy = actor._id;
      receipt.header.receivedAt = now;
      receipt.header.damageReportIds = [];
      receipt.items = [];
    } else {
      receipt.postedBy = actor._id;
      receipt.postedAt = now;
    }
    const posting=beginStock(receipt,actor,'TRANSFER_RECEIPT',input);
    for(const [i,row]of input.lines.entries()){
      const origin=outbound.items.id(row.dispatchLineId);if(!origin)throw validationError('Dòng không thuộc phiếu xuất');
      await locationAt(row.locationId,request.header.destinationWarehouseId,row.qualityCode==='DAMAGED'?['QUARANTINE']:INBOUND_LOCATION_TYPES,session);
      const point=await StockHoldingPoint.findOne({type:'IN_TRANSIT',dispatchLineId:origin._id}).session(session);
      const transit=point&&await InventoryBalance.findOne({holdingPointId:point._id,batchId:origin.lotId,ownerType:'STORE',qualityStatus:'GOOD'}).session(session);
      if(!transit)throw validationError('Không có hàng đang chuyển');
      const destination=await balanceAt({type:'LOCATION',locationId:row.locationId},transit,row.qualityCode,session);
      const item=copyItem(origin,row.qtyBase,{lineNo:i+1,lineKind:'TRANSFER_RECEIPT',sources:[sourceLink(outbound,origin,row.qtyBase)],details:{dispatchLineId:origin._id,qualityCode:row.qualityCode,destinationBalanceId:destination._id,receivingLocationId:row.locationId}});
      receipt.items.push(item);await moveStock(transit._id,destination._id,row.qtyBase,item._id,posting,actor,session);
      if(row.qualityCode==='DAMAGED'){
        const reportItem = copyItem(item,row.qtyBase,{lineNo:1,lineKind:'STANDARD',balanceId:destination._id,ownerType:'STORE',sources:[sourceLink(receipt,item,row.qtyBase)]});
        const report=await document(DefectReport,'DEF',actor,{warehouseId:receipt.header.warehouseId,discoveredAt:new Date(),reason:row.damageReason,reportedBy:actor._id},session,[reportItem]);
        report.holds.push({
          _id: newId(), defectReportLineId: reportItem._id, recordedBy: actor._id, recordedAt: new Date(),
          reason: row.damageReason, evidenceIds: [], allocations: [{ balanceId: destination._id, quantityBase: row.qtyBase }],
          events: [], status: 'ACTIVE', version: 1,
        });
        report.sources=[sourceLink(receipt)];await report.save({session});receipt.header.damageReportIds.push(report._id);
      }
    }
    await verifyCapacity(input.lines.map(row=>row.locationId),session);await posting.save({session});
    receipt.stockTransactionId=posting._id;receipt.sources=[sourceLink(outbound)];await receipt.save({session});
    const putaway=await automaticPutaway(receipt,actor,session);
    await saveVersion(outbound,outbound.version,session);
    const remainingItems = [];
    for (const origin of outbound.items) {
      const point = await StockHoldingPoint.findOne({ type: 'IN_TRANSIT', dispatchLineId: origin._id }).session(session);
      const transit = point && await InventoryBalance.findOne({
        holdingPointId: point._id,
        batchId: origin.lotId,
        ownerType: 'STORE',
        qualityStatus: 'GOOD',
      }).session(session);
      if (transit && exact(transit.quantityBase).gt(0)) {
        remainingItems.push(
          copyItem(origin, String(transit.quantityBase), {
            lineNo: remainingItems.length + 1,
            lineKind: 'TRANSFER_RECEIPT',
            sources: [sourceLink(outbound, origin, String(transit.quantityBase))],
            details: { dispatchLineId: origin._id, qualityCode: 'GOOD' },
          }),
        );
      }
    }
    if (remainingItems.length) {
      const nextDraft = await document(
        TransferReceipt,
        'MWTR',
        actor,
        {
          dispatchId: outbound._id,
          warehouseId: request.header.destinationWarehouseId,
          receivedBy: actor._id,
          receivedAt: now,
        },
        session,
        remainingItems,
        'DRAFT',
      );
      nextDraft.sources = [sourceLink(outbound)];
      await nextDraft.save({ session });
    }
    await completeTransferIfReady(request,actor,session);
    return{document:receipt,stockTransactionId:posting._id,...(putaway&&{resultRefs:[{documentType:'transfer_orders',documentId:putaway.task._id,revision:putaway.task.version}]})};
  });
}
export function closeRequest(user,id,input) {
  return command(user,'CLOSE_TRANSFER_REQUEST','stock_transfer:receive',id,input,requestReplay,async(session,actor)=>{
    const request=await find(WarehouseTransferRequest,id,session);checkVersion(request,input.expectedVersion);requireWarehouseAccess(actor,request.header.destinationWarehouseId);
    if(request.workflowStatus!=='APPROVED')throw validationError('Yêu cầu không còn mở');
    const blocker=await completionBlocker(request,session);if(blocker)throw validationError(blocker);
    request.workflowStatus='COMPLETED';request.header.closedBy=actor._id;request.header.closedAt=new Date();
    return{document:await saveVersion(request,input.expectedVersion,session),versionBefore:input.expectedVersion};
  });
}

export function closePartialRequest(user,id,input) {
  return command(user,'CLOSE_TRANSFER_REQUEST_PARTIAL','stock_transfer:read',id,input,requestReplay,async(session,actor)=>{
    const request=await find(WarehouseTransferRequest,id,session);checkVersion(request,input.expectedVersion);
    // Stopping the remaining quantity is allowed for the receiving warehouse, the shipping warehouse, or the owner.
    const byDestination=hasPermission(actor,'stock_transfer:receive')&&canAccessWarehouse(actor,request.header.destinationWarehouseId);
    const bySource=hasPermission(actor,'stock_transfer:dispatch')&&canAccessWarehouse(actor,request.header.sourceWarehouseId);
    if(!byDestination&&!bySource&&!isOwner(actor))throw forbiddenError('Chỉ kho nhận, kho xuất hoặc chủ cửa hàng được dừng phần còn lại');
    if(request.workflowStatus!=='APPROVED')throw validationError('Yêu cầu không còn mở');
    const dispatches=await TransferDispatch.find({'header.requestId':id,workflowStatus:{$ne:'CANCELLED'}}).session(session);
    if(!dispatches.length||dispatches.some(row=>row.workflowStatus!=='POSTED'))throw validationError('Còn phiếu xuất chưa hoàn tất');
    const points=await StockHoldingPoint.find({dispatchLineId:{$in:dispatches.flatMap(row=>row.items.map(item=>item._id))}}).session(session);
    if(await InventoryBalance.exists({holdingPointId:{$in:points.map(row=>row._id)},quantityBase:{$gt:0}}).session(session))throw validationError('Còn hàng đang chuyển hoặc chênh lệch chưa giải quyết');
    if(await StockDiscrepancy.exists({'header.sourceRef.documentId':{$in:dispatches.map(d=>d._id)},workflowStatus:'OPEN'}).session(session))throw validationError('Còn hồ sơ chênh lệch chưa giải quyết');
    const receipts=await TransferReceipt.find({'header.dispatchId':{$in:dispatches.map(row=>row._id)},workflowStatus:'POSTED'}).session(session);
    if(!receipts.length&&!await StockDiscrepancy.exists({'header.sourceRef.documentId':{$in:dispatches.map(d=>d._id)},'header.resolutionMode':'WRITE_OFF'}).session(session))throw validationError('Chưa nhận hàng tại kho đích');
    const pendingPutaway=await putawayBlocker(receipts,session,dispatches.map(row=>row._id));if(pendingPutaway)throw validationError(pendingPutaway);
    const shipped=request.items.map(item=>{const dispatched=dispatches.flatMap(row=>row.items).filter(row=>same(row.details.requestLineId,item._id)).reduce((sum,row)=>sum.plus(String(row.qtyBase)),exact('0'));return {itemId:item._id,approvedQtyBase:String(item.approvedQtyBase),dispatchedQtyBase:dispatched.toFixed(),shortfallQtyBase:exact(String(item.approvedQtyBase)).minus(dispatched).toFixed()};});
    if(!shipped.some(row=>exact(row.shortfallQtyBase).gt(0)))throw validationError('Đơn đã đủ lượng duyệt; hệ thống tự hoàn tất khi các TO và kiểm nhận đã xong');
    request.workflowStatus='COMPLETED';request.header.closedBy=actor._id;request.header.closedAt=new Date();request.header.closureMode='PARTIAL';request.header.closureReason=input.reason;
    return{document:await saveVersion(request,input.expectedVersion,session),versionBefore:input.expectedVersion,shipped};
  });
}

export function cancelRequest(user,id,input) {
  return command(user,'CANCEL_TRANSFER_REQUEST',isOwner(user)?'stock_transfer:approve':'stock_transfer:update',id,input,requestReplay,async(session,actor)=>{
    const request=await find(WarehouseTransferRequest,id,session);checkVersion(request,input.expectedVersion);requireRequestWarehouse(actor,request.header.sourceWarehouseId,request.header.destinationWarehouseId);
    if(!isOwner(actor) && !same(request.createdBy,actor._id))throw forbiddenError('Chỉ chủ cửa hàng hoặc người lập yêu cầu mới được hủy');
    if(!['PENDING_APPROVAL','REVISION_REQUIRED','APPROVED'].includes(request.workflowStatus))throw validationError('Đơn không còn ở trạng thái có thể hủy');
    const dispatches=await TransferDispatch.find({'header.requestId':id,workflowStatus:{$ne:'CANCELLED'}}).session(session);
    if(dispatches.length)throw validationError('Đơn đã phát sinh phiếu xuất; hãy hủy phiếu xuất nháp hoặc dùng dừng chuyển tiếp');
    request.workflowStatus='CANCELLED';request.cancelledBy=actor._id;request.cancelledAt=new Date();request.cancelReason=input.reason;request.header.approvalStatus='CANCELLED';
    return{document:await saveVersion(request,input.expectedVersion,session),versionBefore:input.expectedVersion};
  });
}

export function updateRequest(user,id,input) {
 return command(user,'UPDATE_TRANSFER_REQUEST',isOwner(user)?'stock_transfer:approve':'stock_transfer:update',id,input,requestReplay,async(session,actor)=>{
  const request=await requestReplay(id,actor,session);checkVersion(request,input.expectedVersion);requireRequestWarehouse(actor,request.header.sourceWarehouseId,request.header.destinationWarehouseId);
  const owner = isOwner(actor);
  if (!owner && !same(request.createdBy,actor._id)) throw forbiddenError('Chỉ chủ cửa hàng hoặc người lập được sửa yêu cầu');
  if (!['REVISION_REQUIRED','PENDING_APPROVAL'].includes(request.workflowStatus) && !(owner && request.workflowStatus === 'APPROVED')) throw validationError('Trạng thái đơn không cho phép chỉnh sửa');
  if(!same(request.header.sourceWarehouseId,input.sourceWarehouseId)||!same(request.header.destinationWarehouseId,input.destinationWarehouseId))throw validationError('Giữ nguyên kho của yêu cầu; cần kho khác thì lập đơn mới');
  if(await TransferDispatch.exists({'header.requestId':id,workflowStatus:{$ne:'CANCELLED'}}).session(session))throw validationError('Đã phát sinh phiếu xuất');
  const items=[];for(const [i,line]of input.lines.entries()){const previous=request.items.find(p=>same(p.productId,line.productId)&&String(p.lotId??'')===String(line.lotId??''));items.push(await makeRequestItem(line,i+1,request.header.sourceWarehouseId,session,previous));}
  request.header.approvedVersion=undefined;request.header.approvedRevision=undefined;request.header.reviewedBy=undefined;request.header.reviewedAt=undefined;request.header.rejectionReason=undefined;
  request.items=items;request.header.reason=input.reason;request.header.neededOn=input.neededOn;request.workflowStatus='PENDING_APPROVAL';request.header.approvalStatus='PENDING_APPROVAL';
  return {document:await saveVersion(request,input.expectedVersion,session),versionBefore:input.expectedVersion};
 });
}

// User decision 30/11/2026: while a transfer dispatch is still a draft its quantities can be changed from its detail page.
// Same actor rule as cancelling (the creator, source warehouse); an open pick task and its requirement follow the new
// quantities, and the stock reservations are released and taken again for the new amounts in the same transaction.
export function updateDraftDispatch(user,id,input){
 return command(user,'UPDATE_TRANSFER_DISPATCH','stock_transfer:dispatch',id,input,dispatchReplay,async(session,actor)=>{
  const dispatch=await dispatchReplay(id,actor,session);checkVersion(dispatch,input.expectedVersion);
  if(dispatch.workflowStatus!=='DRAFT'||!same(dispatch.createdBy,actor._id))throw validationError('Chỉ người lập được sửa phiếu xuất nháp chưa bàn giao');
  const request=await find(WarehouseTransferRequest,dispatch.header.requestId,session);
  if(request.workflowStatus!=='APPROVED')throw validationError('Yêu cầu chưa được duyệt hoặc đã đóng');
  const requirements=await InternalTransferRequirement.find({'header.sourceDocumentId':id,workflowStatus:{$ne:'CANCELLED'}}).session(session);
  const tasks=await TransferOrder.find({'header.requirementId':{$in:requirements.map(r=>r._id)},workflowStatus:{$ne:'CANCELLED'}}).session(session);
  if(tasks.some(t=>t.workflowStatus!=='OPEN'))throw validationError('Nhiệm vụ lấy hàng đã thực hiện, không sửa được số lượng');
  const wanted=new Map(input.lines.map(row=>[String(row.lineId),exact(row.qtyBase)]));
  if(wanted.size!==dispatch.items.length||dispatch.items.some(item=>!wanted.has(String(item._id))))throw validationError('Nhập số lượng cho đúng các dòng của phiếu');
  if(![...wanted.values()].some(qty=>qty.gt(0)))throw validationError('Phiếu cần ít nhất một dòng lớn hơn 0; nếu không xuất nữa hãy hủy phiếu');
  // Approved cap per request line across every other non-cancelled dispatch.
  const others=await TransferDispatch.find({'header.requestId':request._id,_id:{$ne:dispatch._id},workflowStatus:{$ne:'CANCELLED'}}).session(session);
  const used=new Map();
  const add=(key,qty)=>used.set(key,(used.get(key)??exact('0')).plus(String(qty)));
  for(const item of others.flatMap(row=>row.items))add(String(item.details.requestLineId),item.qtyBase);
  for(const item of dispatch.items)add(String(item.details.requestLineId),wanted.get(String(item._id)));
  for(const origin of request.items)if((used.get(String(origin._id))??exact('0')).gt(exact(origin.approvedQtyBase??'0')))throw validationError(`${origin.productNameSnapshot||'Dòng hàng'} vượt lượng được duyệt`);
  // Release what this dispatch (or its pick task) holds, then reserve the new amounts against free stock.
  const holders=[{'executionRef.documentType':'transfer_dispatches','executionRef.documentId':id},{'executionRef.documentType':'transfer_orders','executionRef.documentId':{$in:tasks.map(t=>t._id)}}];
  const reservations=await StockReservation.find({$or:holders}).session(session);
  const sources = new Map();
  const oldByBalance = new Map();
  const pendingByBalance = new Map();
  const nextByBalance = new Map();
  for (const reservation of reservations) addProductQuantity(oldByBalance, reservation.balanceId, remainingReservation(reservation));
  for (const row of tasks.flatMap(task => task.items)) addProductQuantity(pendingByBalance, row.details.sourceBalanceId, row.qtyBase);
  for (const item of dispatch.items) {
    const balanceId = String(item.details.sourceBalanceId);
    addProductQuantity(nextByBalance, balanceId, wanted.get(String(item._id)));
  }
  for (const id of new Set([...nextByBalance.keys(), ...oldByBalance.keys(), ...pendingByBalance.keys()])) {
    sources.set(id, await sourceContext(id, session));
  }
  const locked = await stocktakeLockedLocations([...sources.values()].map(ctx => ctx.location?._id), session);
  const decrease = new Map();
  for (const [balanceId, ctx] of sources) {
    if (!ctx.location?.isPickable || !ctx.location.isActive || locked.has(String(ctx.location._id))) continue;
    const pending = pendingByBalance.get(balanceId) ?? exact(0);
    const old = oldByBalance.get(balanceId) ?? exact(0);
    const next = nextByBalance.get(balanceId) ?? exact(0);
    addProductQuantity(decrease, ctx.product._id, next.minus(pending.gt(old) ? pending : old));
  }
  await assertNetDecrease(decrease, session);
  await guardLocations([...nextByBalance].filter(([, quantity]) => quantity.gt(0))
    .map(([balanceId]) => sources.get(balanceId).location?._id), session);
  for(const reservation of reservations){reservation.releasedQty=exact(reservation.releasedQty).plus(remainingReservation(reservation)).toFixed();reservation.updatedBy=actor._id;await saveVersion(reservation,reservation.version,session);}
  const task=tasks[0],requirement=requirements[0];
  const setQty=(row,qty)=>{row.qtyBase=qty.toFixed();const entered=qty.div(String(row.baseUnitsPerUnit||'1'));row.enteredQty=(entered.decimalPlaces()>6?entered.toDecimalPlaces(6):entered).toFixed();};
  const mirrors=(doc,item)=>doc?doc.items.filter(row=>row.sources?.some(link=>same(link.documentId,dispatch._id)&&same(link.itemId,item._id))):[];
  for(const [i,item] of dispatch.items.entries()){
   const qty=wanted.get(String(item._id));
   if(qty.isZero())continue;
   const ctx=sources.get(String(item.details.sourceBalanceId));
   if (!isTransferSource(ctx, request.items.id(item.details.requestLineId), request.header.sourceWarehouseId)) {
     throw validationError('Tồn không đủ điều kiện xuất');
   }
   if(ctx.product.wholeBaseUnits&&!qty.isInteger())throw validationError(`Vị trí ${ctx.location.code} yêu cầu số lượng nguyên theo đơn vị gốc`);
   if(qty.gt(await freeQuantity(ctx.balance,session,task?._id)))throw validationError(`Ô ${ctx.location.code} không đủ tồn khả dụng cho số lượng mới`);
   await new StockReservation({demandRef:{documentType:'warehouse_transfer_requests',documentId:request._id,itemId:item.details.requestLineId},
     executionRef:task?{documentType:'transfer_orders',documentId:task._id}:{documentType:'transfer_dispatches',documentId:dispatch._id},
     balanceId:ctx.balance._id,reservedQty:qty.toFixed(),creationKey:hash({dispatch:String(dispatch._id),line:i,edit:input.idempotencyKey}),createdBy:actor._id}).save({session});
  }
  for(const balanceId of new Set([...reservations.map(r=>String(r.balanceId)),...nextByBalance.keys()]))await InventoryBalance.updateOne({_id:balanceId},{$inc:{version:1}},{session});
  // Apply the quantities to the dispatch and its open pick task / requirement; a line set to 0 leaves all three.
  for(const item of [...dispatch.items]){
   const qty=wanted.get(String(item._id));
   for(const doc of [task,requirement])for(const row of mirrors(doc,item)){if(qty.isZero())doc.items.pull(row._id);else setQty(row,qty);}
   if(qty.isZero())dispatch.items.pull(item._id);else setQty(item,qty);
  }
  for(const doc of [task,requirement].filter(Boolean)){doc.updatedBy=actor._id;await saveVersion(doc,doc.version,session);}
  dispatch.updatedBy=actor._id;await saveVersion(request,request.version,session);
  return {document:await saveVersion(dispatch,input.expectedVersion,session),versionBefore:input.expectedVersion,
    auditChanges:dispatch.items.map(item=>({field:'qtyBase:'+String(item._id),after:item.qtyBase}))};
 });
}
export function cancelDraftDispatch(user,id,input){
 return command(user,'CANCEL_TRANSFER_DISPATCH','stock_transfer:dispatch',id,input,dispatchReplay,async(session,actor)=>{
  const dispatch=await dispatchReplay(id,actor,session);checkVersion(dispatch,input.expectedVersion);
  if(dispatch.workflowStatus!=='DRAFT'||!same(dispatch.createdBy,actor._id))throw validationError('Chỉ người lập được hủy phiếu xuất nháp chưa bàn giao');
  const requirements=await InternalTransferRequirement.find({'header.sourceDocumentId':id}).session(session);
  const tasks=await TransferOrder.find({'header.requirementId':{$in:requirements.map(r=>r._id)}}).session(session);
  if(tasks.some(t=>t.workflowStatus!=='OPEN'))throw validationError('Nhiệm vụ không còn mở');
  const reservations=await StockReservation.find({$or:[{'executionRef.documentType':'transfer_dispatches','executionRef.documentId':id},{'executionRef.documentType':'transfer_orders','executionRef.documentId':{$in:tasks.map(t=>t._id)}}]}).session(session);
  for(const reservation of reservations){reservation.releasedQty=exact(reservation.releasedQty).plus(remainingReservation(reservation)).toFixed();reservation.updatedBy=actor._id;await saveVersion(reservation,reservation.version,session);await InventoryBalance.updateOne({_id:reservation.balanceId},{$inc:{version:1}},{session});}
  for(const doc of [...tasks,...requirements,dispatch]){doc.workflowStatus='CANCELLED';doc.cancelledBy=actor._id;doc.cancelledAt=new Date();doc.cancelReason=input.reason;await saveVersion(doc,doc.version,session);}
  const request=await find(WarehouseTransferRequest,dispatch.header.requestId,session);await saveVersion(request,request.version,session);
  return {document:dispatch,versionBefore:input.expectedVersion,reason:input.reason};
 });
}
