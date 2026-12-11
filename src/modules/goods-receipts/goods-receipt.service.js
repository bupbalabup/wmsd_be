import { requirePermission, requireWarehouseAccess, isOwner, hasPermission } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { ApiError, notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { dto } from '../../shared/utils/persistence.js';
import {
  GoodsArrival,
  GoodsInspection,
  GoodsReceipt,
  Warehouse,
  Supplier,
  TransferDispatch,
  StockTransaction,
  InventoryBalance,
  StockHoldingPoint,
  PurchaseReceipt,
  CustomerReturnReceipt,
  FailedDeliveryReceipt,
  TransferReceipt,
  OtherGoodsReceipt,
  CustomerReturn,
  WarehouseTransferRequest,
  SalesGoodsIssue,
  SalesOrder,
} from '../../models/runtime.js';
import { databaseId } from '../../models/document-identity.js';
import { exact } from '../../models/model-utils.js';
import { escapeRegex } from '../../shared/utils/movement-list.js';
import { findProductIdsBySkuOrName } from '../../shared/utils/product-search.js';
import {
  addFallbackPiecesPerCarton,
  enrichLineItems,
} from '../../shared/utils/document-items.js';
import { getDocument } from '../po-receiving/purchase-read.service.js';
import { purchaseOrderRef } from '../../shared/utils/purchase-core.js';
import { transferDispatchScope } from '../transfers/transfer.service.js';

const definitions = [
  ['purchase', 'PURCHASE', PurchaseReceipt, 'goods_receipt_inspection:read'],
  ['customer-return', 'CUSTOMER_RETURN', CustomerReturnReceipt, 'customer_return:read'],
  ['failed-delivery', 'FAILED_DELIVERY', FailedDeliveryReceipt, 'failed_delivery:read'],
  ['transfer', 'TRANSFER', TransferReceipt, 'stock_transfer:read'],
  ['other', 'OTHER', OtherGoodsReceipt, 'goods_receipt_other:read'],
];

export const RECEIPT_KINDS = definitions.map(([path, kind, , permission]) => ({ path, kind, permission }));
const definitionByPath = new Map(definitions.map(entry => [entry[0], entry]));

const salesReceiptFields = 'documentNo documentKind workflowStatus version createdAt';
const isSummaryOnly = (kind, role) => kind === 'TRANSFER' && role === 'SALES';
const salesTransferReceipt = ({ _id, documentNo, documentKind, workflowStatus, version, createdAt }, transferRequestId) =>
  dto({ _id, documentNo, documentKind, workflowStatus, version, createdAt, header: transferRequestId ? { transferRequestId } : {} });
const salesTransferFilter = async user => ({
  'header.dispatchId': { $in: await TransferDispatch.find(await transferDispatchScope(user)).distinct('_id') },
});

const response = (receipt, user) => {
  const value = dto(receipt);
  if (receipt.documentKind === 'OTHER') {
    const owner = currentRole(user)?.code === 'OWNER';
    value.capabilities = {
      edit: hasPermission(user, 'goods_receipt_other:create') && receipt.workflowStatus === 'DRAFT',
      submit: hasPermission(user, 'goods_receipt_other:create') && receipt.workflowStatus === 'DRAFT',
      cancel: hasPermission(user, 'goods_receipt_other:create') && receipt.workflowStatus === 'DRAFT',
      approve: owner && hasPermission(user, 'goods_receipt_other:approve') && receipt.workflowStatus === 'PENDING_APPROVAL',
      post: hasPermission(user, 'goods_receipt_other:post') && receipt.workflowStatus === 'APPROVED' && receipt.approvedVersion === receipt.version,
      reverse: hasPermission(user, 'goods_receipt_other:reverse') && receipt.workflowStatus === 'POSTED',
    };
  }
  return value;
};

async function scopedDetail(user, receipt) {
  requireWarehouseAccess(user, receipt.header.warehouseId);
  if (isSummaryOnly(receipt.documentKind, currentRole(user)?.code)) {
    if (!receipt.header.dispatchId) throw notFoundError();
    const dispatch = await TransferDispatch.findOne({ _id: receipt.header.dispatchId, ...await transferDispatchScope(user) })
      .select('header.requestId').lean();
    if (!dispatch) throw notFoundError();
    return salesTransferReceipt(receipt, String(dispatch.header.requestId));
  }
  if (receipt.documentKind === 'CUSTOMER_RETURN' && currentRole(user)?.code === 'SALES'
    && !await CustomerReturn.exists({ _id: receipt.header.returnId, createdBy: user._id })) throw notFoundError();
  if (receipt.documentKind === 'FAILED_DELIVERY' && receipt.header.goodsIssueId && currentRole(user)?.code === 'SALES') {
    const issue = await SalesGoodsIssue.findById(receipt.header.goodsIssueId);
    if (!issue || !await SalesOrder.exists({ _id: issue.header.salesOrderId, createdBy: user._id })) throw notFoundError();
  }
  const value = response(receipt, user);
  const warehouse = await Warehouse.findById(receipt.header.warehouseId).select('name').lean();
  value.header.warehouseName = warehouse?.name;
  if (receipt.documentKind === 'TRANSFER') {
    const dispatch = await TransferDispatch.findById(receipt.header.dispatchId).select('header.requestId').lean();
    if (dispatch) value.header.transferRequestId = String(dispatch.header.requestId);
  }
  if (['CUSTOMER_RETURN', 'FAILED_DELIVERY'].includes(receipt.documentKind) && receipt.stockTransactionId) {
    const posting = await StockTransaction.findById(receipt.stockTransactionId).select('movements').lean();
    const moves = posting?.movements.filter(row => row.toBalanceId) ?? [];
    const balances = await InventoryBalance.find({ _id: { $in: moves.map(row => row.toBalanceId) } }).select('holdingPointId qualityStatus').lean();
    const points = await StockHoldingPoint.find({ _id: { $in: balances.map(row => row.holdingPointId) } }).select('locationId').lean();
    for (const item of value.items) {
      const movement = moves.find(row => String(row.sourceLineId) === item._id);
      const balance = balances.find(row => movement && String(row._id) === String(movement.toBalanceId));
      const point = points.find(row => balance && String(row._id) === String(balance.holdingPointId));
      if (point?.locationId) item.destinationLocationId = String(point.locationId);
      if (balance) item.qualityCode = balance.qualityStatus;
    }
  }
  await enrichLineItems(value.items);
  await addFallbackPiecesPerCarton(value.items, receipt.header?.warehouseId);
  return value;
}

async function receiptDetail(user, Model, id, permission) {
  requirePermission(user, permission);
  const query = Model.findById(id);
  if (Model === TransferReceipt && currentRole(user)?.code === 'SALES') {
    query.select(`${salesReceiptFields} header.warehouseId header.dispatchId`).lean();
  }
  const receipt = await query;
  if (!receipt) throw notFoundError();
  return scopedDetail(user, receipt);
}

export async function listTransferReceipts(user, { page, limit, warehouseId, status }) {
  const [, , Model, permission] = definitionByPath.get('transfer');
  requirePermission(user, permission);
  if (warehouseId) requireWarehouseAccess(user, warehouseId);
  const sales = currentRole(user)?.code === 'SALES';
  const filter = { 'header.warehouseId': warehouseId ?? { $in: user.warehouseIds ?? [] }, ...(status && { workflowStatus: status }) };
  if (isOwner(user) && !warehouseId) delete filter['header.warehouseId'];
  if (sales) Object.assign(filter, await salesTransferFilter(user));
  const list = Model.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit);
  const [rows, total] = await Promise.all([
    sales ? list.select(salesReceiptFields).lean() : list,
    Model.countDocuments(filter),
  ]);
  if (sales) return { items: rows.map(row => salesTransferReceipt(row)), total, page, limit };
  const dispatches = await TransferDispatch.find({ _id: { $in: rows.map(row => row.header.dispatchId).filter(Boolean) } }).select('_id header.requestId').lean();
  const requests = await WarehouseTransferRequest.find({ _id: { $in: dispatches.map(row => row.header.requestId).filter(Boolean) } }).select('_id documentNo header').lean();
  const dispatchById = new Map(dispatches.map(row => [String(row._id), row]));
  const requestById = new Map(requests.map(row => [String(row._id), row]));
  const items = rows.map(row => {
    const dispatch = dispatchById.get(String(row.header.dispatchId));
    const request = dispatch && requestById.get(String(dispatch.header.requestId));
    return {
      ...response(row, user),
      transferId: request ? String(request._id) : undefined,
      transferDocumentNo: request?.documentNo,
      dispatchId: String(row.header.dispatchId),
    };
  });
  return { items, total, page, limit };
}

export async function listReceiptsByKind(user, path, { page, limit, warehouseId, status }) {
  const definition = definitionByPath.get(path);
  if (!definition) throw notFoundError();
  const [, , Model, permission] = definition;
  requirePermission(user, permission);
  if (warehouseId) requireWarehouseAccess(user, warehouseId);
  const filter = { 'header.warehouseId': warehouseId ?? { $in: user.warehouseIds ?? [] }, ...(status && { workflowStatus: status }) };
  if (isOwner(user) && !warehouseId) delete filter['header.warehouseId'];
  if (path === 'customer-return' && currentRole(user)?.code === 'SALES') {
    const sources = await CustomerReturn.find({ createdBy: user._id }).select('_id');
    filter['header.returnId'] = { $in: sources.map(row => row._id) };
  }
  if (path === 'failed-delivery' && currentRole(user)?.code === 'SALES') {
    const orders = await SalesOrder.find({ createdBy: user._id }).select('_id').lean();
    const issues = await SalesGoodsIssue.find({ 'header.salesOrderId': { $in: orders.map(row => row._id) } }).select('_id').lean();
    filter.$or = [{ 'header.goodsIssueId': { $exists: false } }, { 'header.goodsIssueId': { $in: issues.map(row => row._id) } }];
  }
  const [rows, total] = await Promise.all([
    Model.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
    Model.countDocuments(filter),
  ]);
  return { items: rows.map(row => response(row, user)), total, page, limit };
}

export async function getReceiptByKind(user, path, id) {
  const definition = definitionByPath.get(path);
  if (!definition) throw notFoundError();
  return receiptDetail(user, definition[2], id, definition[3]);
}

const receiptListFields = {
  documentKind: 1, documentNo: 1, workflowStatus: 1, createdAt: 1, occurredAt: 1,
  header: 1, 'items.qtyBase': 1, 'items.baseUnitSnapshot': 1,
};
const receiptListSort = { createdAt: -1, _id: -1 };
const purchaseDraftStatuses = ['DRAFT', 'CANCELLED'];

const documentLink = (headerField, collection) => ({
  $ifNull: [headerField, { $arrayElemAt: [
    { $map: {
      input: { $filter: {
        input: { $ifNull: ['$sources', []] },
        cond: { $eq: ['$$this.subjectCollection', collection] },
      } },
      in: '$$this.documentId',
    } },
    0,
  ] }],
});

const arrivalLookup = (arrivalId, projection) => ({
  $lookup: {
    from: GoodsArrival.collection.name,
    let: { arrivalId, warehouseId: '$header.warehouseId' },
    pipeline: [
      { $match: { 'header.warehouseId': { $ne: null }, $expr: { $and: [
        { $eq: ['$_id', '$$arrivalId'] },
        { $eq: ['$header.warehouseId', '$$warehouseId'] },
      ] } } },
      { $project: projection },
    ],
    as: 'listArrival',
  },
});

function receiptPipeline({ filter, purchaseScope, purchaseOrderId, q }) {
  if (!purchaseScope) return [{ $match: filter }, { $project: receiptListFields }];
  const status = filter.workflowStatus;
  const deliveryFields = { 'header.deliveryReference': 1, 'header.deliveredBy': 1 };
  const search = q && { $regex: escapeRegex(q), $options: 'i' };
  const pipeline = [{ $match: filter }];
  if (q) {
    const purchaseArrivalId = { $cond: [{ $eq: ['$documentKind', 'PURCHASE'] }, '$header.arrivalId', null] };
    pipeline.push(
      // Non-purchase receipts only match documentNo. Discard misses before the arrival join.
      { $match: { $or: [{ documentKind: 'PURCHASE' }, { documentNo: search }] } },
      arrivalLookup(purchaseArrivalId, deliveryFields),
      { $unwind: { path: '$listArrival', preserveNullAndEmptyArrays: true } },
    );
  }
  if (!status || purchaseDraftStatuses.includes(status)) {
    const inspectionFilter = GoodsInspection.find({
      ...purchaseScope,
      ...(filter.createdAt && { createdAt: filter.createdAt }),
      workflowStatus: status ?? { $in: purchaseDraftStatuses },
    }).cast();
    pipeline.push({ $unionWith: {
      coll: GoodsInspection.collection.name,
      pipeline: [
        { $match: inspectionFilter },
        arrivalLookup(documentLink('$header.arrivalId', GoodsArrival.collection.name), {
          'header.supplierId': 1,
          ...(q && deliveryFields),
          ...(purchaseOrderId && { purchaseOrderId: documentLink('$header.purchaseOrderId', 'purchase_orders') }),
        }),
        { $unwind: '$listArrival' },
        ...(purchaseOrderId ? [{ $match: { 'listArrival.purchaseOrderId': purchaseOrderId } }] : []),
        { $project: {
          ...receiptListFields,
          documentKind: { $literal: 'PURCHASE' },
          draftSource: { $literal: 'INSPECTION' },
          header: { warehouseId: '$header.warehouseId', supplierId: '$listArrival.header.supplierId' },
          ...(q && { listArrival: 1 }),
        } },
      ],
    } });
  }
  if (q) {
    pipeline.push(
      { $set: { delivererName: { $let: {
        vars: { deliveredBy: { $trim: { input: { $ifNull: ['$listArrival.header.deliveredBy', ''] } } } },
        in: { $let: {
          // Receiving stores the name with an optional phone suffix.
          vars: { contact: { $regexFind: { input: '$$deliveredBy', regex: /^(?:(.+?) - )?(\+?[\d(). -]+)$/ } } },
          in: { $cond: ['$$contact', { $arrayElemAt: ['$$contact.captures', 0] }, '$$deliveredBy'] },
        } },
      } } } },
      { $match: { $or: [
        { documentNo: search },
        { 'listArrival.header.deliveryReference': search },
        { delivererName: search },
      ] } },
    );
  }
  pipeline.push({ $project: { ...receiptListFields, draftSource: 1 } });
  return pipeline;
}

async function listWithPurchaseDrafts(scope, { page, limit }) {
  const pipeline = receiptPipeline(scope);
  pipeline.push({ $facet: {
    rows: [{ $sort: receiptListSort }, { $skip: (page - 1) * limit }, { $limit: limit }],
    count: [{ $count: 'total' }],
  } });
  // Both collections must be read at the same point in time as receipt posting.
  const [result] = await GoodsReceipt.aggregate(pipeline).readConcern('snapshot');
  return [result.rows, result.count[0]?.total ?? 0];
}

async function receiptReadScope(user, query) {
  const { kind, status, warehouseId, purchaseOrderId, q, skuOrName, from, to, includePurchaseDrafts } = query;
  const role = currentRole(user)?.code;
  const allowed = definitions.filter(([, , , permission]) => hasPermission(user, permission));
  if (!allowed.length) requirePermission(user, definitions[0][3]);

  // The discriminator base lacks the variant header schema. Cast header IDs
  // explicitly here, as well as the historical PO document identity.
  const visible = allowed.filter(([, value]) => (!kind || value === kind)
    && (!purchaseOrderId || value === 'PURCHASE')
    && (!skuOrName || !isSummaryOnly(value, role)));
  if (!visible.length) return null;
  const purchaseOrderRefId = purchaseOrderId && databaseId(await purchaseOrderRef(purchaseOrderId));
  const clauses = [];
  let purchaseScope;
  for (const [, value] of visible) {
    const global = isOwner(user) || (value === 'PURCHASE' && role === 'ACCOUNTANT');
    if (warehouseId && !global && !(user.warehouseIds ?? []).some(id => String(id) === warehouseId)) continue;
    const scope = warehouseId ? { 'header.warehouseId': databaseId(warehouseId) }
      : global ? {} : { 'header.warehouseId': { $in: (user.warehouseIds ?? []).map(id => databaseId(String(id))) } };
    if (value === 'CUSTOMER_RETURN' && role === 'SALES') {
      scope['header.returnId'] = { $in: await CustomerReturn.find({ createdBy: user._id }).distinct('_id') };
    }
    if (value === 'FAILED_DELIVERY' && role === 'SALES') {
      const orders = await SalesOrder.find({ createdBy: user._id }).distinct('_id');
      const issues = await SalesGoodsIssue.find({ 'header.salesOrderId': { $in: orders } }).distinct('_id');
      scope.$or = [{ 'header.goodsIssueId': { $exists: false } }, { 'header.goodsIssueId': { $in: issues } }];
    }
    if (isSummaryOnly(value, role)) Object.assign(scope, await salesTransferFilter(user));
    if (value === 'PURCHASE') purchaseScope = scope;
    clauses.push({ documentKind: value, ...scope, ...(purchaseOrderId && { 'header.purchaseOrderId': purchaseOrderRefId }) });
  }
  if (!clauses.length) return null;

  const productFilter = {};
  if (skuOrName) {
    const productIds = await findProductIdsBySkuOrName(skuOrName);
    if (!productIds.length) return null;
    productFilter['items.productId'] = { $in: productIds };
  }
  const usePurchaseDrafts = includePurchaseDrafts && purchaseScope
    ? { ...purchaseScope, ...productFilter }
    : undefined;
  const filter = {
    $or: clauses,
    ...productFilter,
    ...(status && { workflowStatus: status }),
    ...(!usePurchaseDrafts && q && { documentNo: { $regex: escapeRegex(q), $options: 'i' } }),
    ...((from || to) && { createdAt: { ...(from && { $gte: new Date(from) }), ...(to && { $lte: new Date(to) }) } }),
  };
  return { role, filter, purchaseScope: usePurchaseDrafts, purchaseOrderId: purchaseOrderRefId, q };
}

function receiptListItem({ items: rowItems, header, ...receipt }, role, warehouseName, supplierName) {
  if (isSummaryOnly(receipt.documentKind, role)) return salesTransferReceipt(receipt);
  const items = rowItems ?? [];
  const totals = new Map();
  let total = exact('0');
  for (const row of items) {
    const unit = row.baseUnitSnapshot || null;
    const quantity = String(row.qtyBase);
    totals.set(unit, (totals.get(unit) ?? exact('0')).plus(quantity));
    total = total.plus(quantity);
  }
  return dto({
    ...receipt,
    header: { ...header, warehouseName, supplierName },
    lineCount: items.length,
    totalQtyBase: total.toFixed(),
    totalsByBaseUnit: [...totals].map(([unit, quantity]) => ({ unit, quantity: quantity.toFixed() })),
  });
}

export async function listGoodsReceipts(user, query) {
  const { page, limit } = query;
  const scope = await receiptReadScope(user, query);
  if (!scope) return { items: [], total: 0, page, limit };
  const { role, filter } = scope;
  const [rows, total] = scope.purchaseScope
    ? await listWithPurchaseDrafts(scope, query)
    : await Promise.all([
      GoodsReceipt.find(filter).setOptions({ strictQuery: false }).sort(receiptListSort)
        .skip((page - 1) * limit).limit(limit).select(receiptListFields).lean(),
      GoodsReceipt.countDocuments(filter).setOptions({ strictQuery: false }),
    ]);
  const [warehouses, suppliers] = await Promise.all([
    Warehouse.find({ _id: { $in: rows.map(row => row.header?.warehouseId).filter(Boolean) } }).select('name').lean(),
    Supplier.find({ _id: { $in: rows.map(row => row.header?.supplierId).filter(Boolean) } }).select('name').lean(),
  ]);
  const items = rows.map(row => receiptListItem(
    row, role,
    warehouses.find(warehouse => String(warehouse._id) === String(row.header?.warehouseId))?.name,
    suppliers.find(supplier => String(supplier._id) === String(row.header?.supplierId))?.name,
  ));
  return { items, total, page, limit };
}

const exportLimit = 100_000;

export async function exportGoodsReceipts(user, query) {
  const scope = await receiptReadScope(user, query);
  if (!scope) return { items: [], total: 0 };

  // One cursor pins the read time across batches, including names and the PKN → PNM transition.
  const pipeline = receiptPipeline(scope);
  pipeline.push(
    { $sort: receiptListSort },
    { $limit: exportLimit + 1 },
    { $lookup: { from: Warehouse.collection.name, localField: 'header.warehouseId', foreignField: '_id', as: 'warehouses' } },
    { $lookup: { from: Supplier.collection.name, localField: 'header.supplierId', foreignField: '_id', as: 'suppliers' } },
    { $project: { ...receiptListFields, draftSource: 1, 'warehouses.name': 1, 'suppliers.name': 1 } },
  );
  const items = [];
  try {
    const cursor = GoodsReceipt.collection.aggregate(pipeline, {
      readConcern: { level: 'snapshot' }, allowDiskUse: true, batchSize: 500,
    });
    for await (const { warehouses, suppliers, ...row } of cursor) {
      if (items.length === exportLimit) {
        throw validationError('Kết quả vượt 100.000 phiếu. Hãy thu hẹp bộ lọc.');
      }
      items.push(receiptListItem(row, scope.role, warehouses[0]?.name, suppliers[0]?.name));
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const unavailable = new ApiError(503, 'Không đọc được đầy đủ phiếu nhập kho. Hãy thu hẹp bộ lọc hoặc thử lại.');
    unavailable.cause = error;
    throw unavailable;
  }
  return { items, total: items.length };
}

export async function getGoodsReceipt(user, id) {
  const sales = currentRole(user)?.code === 'SALES';
  const lookup = GoodsReceipt.findById(id);
  if (sales) lookup.select('documentKind');
  const receipt = await lookup.lean();
  const definition = definitions.find(([, kind]) => kind === receipt?.documentKind);
  if (!definition) throw notFoundError();
  if (sales && receipt.documentKind !== 'PURCHASE') return receiptDetail(user, definition[2], id, definition[3]);
  requirePermission(user, definition[3]);
  if (receipt.documentKind === 'PURCHASE') return getDocument(user, id, 'GR_PURCHASE');
  return scopedDetail(user, receipt);
}
