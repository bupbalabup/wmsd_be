import { requirePermission, requireWarehouseAccess, isOwner, hasPermission } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { ApiError, notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { dto } from '../../shared/utils/persistence.js';
import {
  GoodsArrival,
  GoodsInspection,
  GoodsReceipt,
  PurchaseOrder,
  FailedDelivery,
  InternalTransferRequirement,
  TransferOrder,
  Warehouse,
  Supplier,
  StockTransaction,
  InventoryBalance,
  StockHoldingPoint,
  PurchaseReceipt,
  CustomerReturnReceipt,
  FailedDeliveryReceipt,
  OtherGoodsReceipt,
  CustomerReturn,
  SalesGoodsIssue,
  CustomerRequest,
  User,
} from '../../models/runtime.js';
import { databaseId } from '../../models/document-identity.js';
import { exact } from '../../models/model-utils.js';
import { escapeRegex } from '../../shared/utils/movement-list.js';
import { findProductIdsBySkuOrName, skuOrNamePattern } from '../../shared/utils/product-search.js';
import {
  addFallbackPiecesPerCarton,
  enrichLineItems,
} from '../../shared/utils/document-items.js';
import { getDocument } from '../po-receiving/purchase-read.service.js';
import { purchaseOrderRef } from '../../shared/utils/purchase-core.js';

const definitions = [
  ['purchase', 'PURCHASE', PurchaseReceipt, 'goods_receipt_inspection:read'],
  ['customer-return', 'CUSTOMER_RETURN', CustomerReturnReceipt, 'customer_return:read'],
  ['failed-delivery', 'FAILED_DELIVERY', FailedDeliveryReceipt, 'failed_delivery:read'],
  ['other', 'OTHER', OtherGoodsReceipt, 'goods_receipt_other:read'],
];

export const RECEIPT_KINDS = definitions.map(([path, kind, , permission]) => ({ path, kind, permission }));
const definitionByPath = new Map(definitions.map(entry => [entry[0], entry]));

// Chuyển phiếu nhập sang DTO và gắn thêm object capabilities (quyền bật/tắt nút thao tác) riêng cho loại OTHER.
const response = (receipt, user) => {
  const value = dto(receipt);
  if (receipt.documentKind === 'OTHER') {
    const owner = currentRole(user)?.code === 'OWNER';
    value.capabilities = {
      edit: hasPermission(user, 'goods_receipt_other:create') && receipt.workflowStatus === 'DRAFT',
      submit: hasPermission(user, 'goods_receipt_other:create') && receipt.workflowStatus === 'DRAFT',
      cancel: hasPermission(user, 'goods_receipt_other:create') && receipt.workflowStatus === 'DRAFT',
      approve: owner && String(receipt.createdBy) !== String(user._id) && hasPermission(user, 'goods_receipt_other:approve') && receipt.workflowStatus === 'PENDING_APPROVAL',
      post: hasPermission(user, 'goods_receipt_other:post') && receipt.workflowStatus === 'APPROVED' && receipt.approvedVersion === receipt.version,
      reverse: hasPermission(user, 'goods_receipt_other:reverse') && receipt.workflowStatus === 'POSTED',
      putaway: hasPermission(user, 'stock_transfer:read') && hasPermission(user, 'stock_transfer:receive') && receipt.workflowStatus === 'POSTED' && (receipt.items ?? []).some(item => item.qualityCode === 'GOOD'),
    };
  }
  return value;
};

export async function authorizeReceiptRead(user, receipt) {
  const definition = definitions.find(([, kind]) => kind === receipt?.documentKind);
  if (!definition) throw notFoundError();
  requirePermission(user, definition[3]);
  if (receipt.documentKind === 'PURCHASE' && currentRole(user)?.code === 'ACCOUNTANT') return;
  requireWarehouseAccess(user, receipt.header.warehouseId);
  if (receipt.documentKind === 'CUSTOMER_RETURN' && currentRole(user)?.code === 'SALES'
    && !await CustomerReturn.exists({ _id: receipt.header.returnId, createdBy: user._id })) throw notFoundError();
  if (receipt.documentKind === 'FAILED_DELIVERY' && receipt.header.goodsIssueId && currentRole(user)?.code === 'SALES') {
    const issue = await SalesGoodsIssue.findById(receipt.header.goodsIssueId);
    if (!issue || !await CustomerRequest.exists({ _id: issue.header.customerRequestId, createdBy: user._id })) throw notFoundError();
  }
}

// Kiểm tra quyền đọc theo loại phiếu và ghép thông tin hiển thị (tên kho, người lập/ghi sổ, trạng thái lệnh cất hàng và chất lượng từ sổ kho).
async function scopedDetail(user, receipt) {
  await authorizeReceiptRead(user, receipt);
  const value = response(receipt, user);
  const warehouse = await Warehouse.findById(receipt.header.warehouseId).select('name').lean();
  value.header.warehouseName = warehouse?.name;
  if (receipt.documentKind === 'OTHER') {
    const actorIds = [receipt.createdBy, receipt.postedBy].filter(Boolean);
    if (actorIds.length) {
      const users = await User.find({ _id: { $in: actorIds } }).select('fullName name').lean();
      const nameOf = (id) => {
        const found = users.find((u) => String(u._id) === String(id));
        return found?.fullName || found?.name || undefined;
      };
      if (receipt.createdBy) value.header.createdByName = nameOf(receipt.createdBy);
      if (receipt.postedBy) value.header.postedByName = nameOf(receipt.postedBy);
    }
    if (receipt.postedAt) value.header.postedAt = receipt.postedAt.toISOString();
  }
  if (['CUSTOMER_RETURN', 'OTHER'].includes(receipt.documentKind) && receipt.workflowStatus === 'POSTED' && hasPermission(user, 'stock_transfer:read') && hasPermission(user, 'stock_transfer:receive')) {
    const requirement = await InternalTransferRequirement.findOne({
      'header.sourceDocumentId': receipt._id, 'header.taskKind': 'PUTAWAY', 'header.warehouseId': receipt.header.warehouseId,
    }).select('_id').lean();
    const task = requirement && await TransferOrder.findOne({
      'header.requirementId': requirement._id, 'header.taskKind': 'PUTAWAY', workflowStatus: { $ne: 'CANCELLED' },
    }).select('_id workflowStatus').lean();
    if (task) {
      value.putawayTaskId = String(task._id);
      value.putawayStatus = task.workflowStatus;
    }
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

// Tìm phiếu nhập theo Model và id (sau khi check quyền đọc chung), rồi chuyển cho scopedDetail kiểm tra phạm vi và bổ sung dữ liệu.
async function receiptDetail(user, Model, id, permission) {
  requirePermission(user, permission);
  const query = Model.findById(id);
  const receipt = await query;
  if (!receipt) throw notFoundError();
  return scopedDetail(user, receipt);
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
    const orders = await CustomerRequest.find({ createdBy: user._id }).select('_id').lean();
    const issues = await SalesGoodsIssue.find({ 'header.customerRequestId': { $in: orders.map(row => row._id) } }).select('_id').lean();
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
  header: 1,
  'items.qtyBase': 1, 'items.baseUnitSnapshot': 1,
  'items.packagingSnapshot': 1, 'items.cartonQtyBase': 1,
};
const receiptListSort = { createdAt: -1, _id: -1 };
const purchaseDraftStatuses = ['DRAFT', 'CANCELLED'];

// Trả biểu thức MongoDB Aggregation lấy ID chứng từ nguồn từ header, nếu thiếu thì lùi về phần tử khớp trong mảng sources[].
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

// Trả stage $lookup nối GoodsArrival cùng kho để lấy thông tin chuyến giao và NCC trong truy vấn danh sách/tìm kiếm phiếu nhập.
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

async function receiptSearch(q, kinds) {
  const number = new RegExp(escapeRegex(q), 'i');
  const fields = [
    { documentNo: number },
    { 'items.productId': { $in: await findProductIdsBySkuOrName(q) } },
    { 'items.productNameSnapshot': skuOrNamePattern(q) },
  ];
  // Resolve each reference by its document number, including older ObjectId links.
  const references = [
    ['PURCHASE', PurchaseOrder, 'purchaseOrderId'],
    ['CUSTOMER_RETURN', CustomerReturn, 'returnId'],
    ['FAILED_DELIVERY', SalesGoodsIssue, 'goodsIssueId'],
    ['FAILED_DELIVERY', FailedDelivery, 'failedDeliveryId'],
  ];
  for (const [kind, model, field] of references) {
    if (!kinds.has(kind)) continue;
    const ids = await model.find({ documentNo: number }).distinct('_id');
    if (!ids.length) continue;
    fields.push({ [`header.${field}`]: { $in: ids } });
    if (kind === 'PURCHASE') fields.push({ 'listArrival.purchaseOrderId': { $in: ids } });
  }
  return { number, fields };
}

function receiptPipeline({ filter, purchaseScope, purchaseOrderId, search }) {
  if (!purchaseScope) return [{ $match: filter }, { $project: receiptListFields }];
  const status = filter.workflowStatus;
  const deliveryFields = { 'header.deliveryReference': 1, 'header.deliveredBy': 1,
    purchaseOrderId: documentLink('$header.purchaseOrderId', 'purchase_orders') };
  const pipeline = [{ $match: filter }];
  if (search) {
    const purchaseArrivalId = { $cond: [{ $eq: ['$documentKind', 'PURCHASE'] }, '$header.arrivalId', null] };
    pipeline.push(
      { $match: { $or: [{ documentKind: 'PURCHASE' }, ...search.fields] } },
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
          ...(search && deliveryFields),
          ...(purchaseOrderId && { purchaseOrderId: documentLink('$header.purchaseOrderId', 'purchase_orders') }),
        }),
        { $unwind: '$listArrival' },
        ...(purchaseOrderId ? [{ $match: { 'listArrival.purchaseOrderId': purchaseOrderId } }] : []),
        { $project: {
          ...receiptListFields,
          documentKind: { $literal: 'PURCHASE' },
          draftSource: { $literal: 'INSPECTION' },
          header: { warehouseId: '$header.warehouseId', supplierId: '$listArrival.header.supplierId' },
          ...(search && { listArrival: 1, 'items.productId': 1, 'items.productNameSnapshot': 1 }),
        } },
      ],
    } });
  }
  if (search) {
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
        ...search.fields,
        { 'listArrival.header.deliveryReference': search.number },
        { delivererName: search.number },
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
    && (!purchaseOrderId || value === 'PURCHASE'));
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
      const orders = await CustomerRequest.find({ createdBy: user._id }).distinct('_id');
      const issues = await SalesGoodsIssue.find({ 'header.customerRequestId': { $in: orders } }).distinct('_id');
      scope.$or = [{ 'header.goodsIssueId': { $exists: false } }, { 'header.goodsIssueId': { $in: issues } }];
    }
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
  const search = q && await receiptSearch(q, new Set(clauses.map(clause => clause.documentKind)));
  const filter = {
    $or: clauses,
    ...productFilter,
    ...(status && { workflowStatus: status }),
    ...(!usePurchaseDrafts && search && { $and: [{ $or: search.fields }] }),
    ...((from || to) && { createdAt: { ...(from && { $gte: new Date(from) }), ...(to && { $lte: new Date(to) }) } }),
  };
  return { role, filter, purchaseScope: usePurchaseDrafts, purchaseOrderId: purchaseOrderRefId, search };
}

function addDisplayTotal(map, unit, amount) {
  if (!amount.gt(0)) return;
  map.set(unit, (map.get(unit) ?? exact('0')).plus(amount));
}

function receiptListItem({ items: rowItems, header, ...receipt }, role, warehouseName, supplierName) {
  const items = rowItems ?? [];
  const totals = new Map();
  const cartonTotals = new Map();
  const baseTotals = new Map();
  let total = exact('0');
  for (const row of items) {
    const unit = row.baseUnitSnapshot || null;
    const quantity = String(row.qtyBase);
    const qty = exact(quantity);
    totals.set(unit, (totals.get(unit) ?? exact('0')).plus(quantity));
    total = total.plus(quantity);

    const pkgUnit = row.packagingSnapshot?.packageUnit?.trim() || null;
    const perPkg = row.packagingSnapshot?.baseUnitsPerPackage != null
      ? exact(String(row.packagingSnapshot.baseUnitsPerPackage))
      : null;
    const hasCarton = Boolean(pkgUnit && perPkg?.gt(0) && unit !== 'Mét vuông' && pkgUnit !== unit);
    if (receipt.documentKind === 'CUSTOMER_RETURN' && row.cartonQtyBase != null) {
      const sealed = exact(String(row.cartonQtyBase));
      if (hasCarton && sealed.gt(0) && sealed.lte(qty) && sealed.mod(perPkg).isZero()) {
        addDisplayTotal(cartonTotals, pkgUnit, sealed.div(perPkg));
        addDisplayTotal(baseTotals, unit, qty.minus(sealed));
      } else if (qty.isZero()) {
        baseTotals.set(unit, baseTotals.get(unit) ?? exact('0'));
      } else {
        addDisplayTotal(baseTotals, unit, qty);
      }
    } else if (hasCarton) {
      const whole = qty.divToInt(perPkg);
      const loose = qty.minus(whole.mul(perPkg));
      addDisplayTotal(cartonTotals, pkgUnit, whole);
      addDisplayTotal(baseTotals, unit, loose);
      if (whole.isZero() && loose.isZero()) {
        baseTotals.set(unit, baseTotals.get(unit) ?? exact('0'));
      }
    } else {
      baseTotals.set(unit, (baseTotals.get(unit) ?? exact('0')).plus(qty));
    }
  }
  const totalsByDisplayUnit = [
    ...[...cartonTotals].map(([unit, quantity]) => ({ unit, quantity: quantity.toFixed() })),
    ...[...baseTotals].map(([unit, quantity]) => ({ unit, quantity: quantity.toFixed() })),
  ];
  return dto({
    ...receipt,
    header: { ...header, warehouseName, supplierName },
    lineCount: items.length,
    totalQtyBase: total.toFixed(),
    totalsByBaseUnit: [...totals].map(([unit, quantity]) => ({ unit, quantity: quantity.toFixed() })),
    totalsByDisplayUnit,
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
