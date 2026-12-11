import { databaseId } from '../../models/document-identity.js';
import { models, WarehouseTransferRequest } from '../../models/runtime.js';
import { canAccessWarehouse, hasPermission, isOwner } from '../../shared/utils/access.js';
import { RECEIPT_KINDS } from '../goods-receipts/goods-receipt.service.js';

const receiptPermissions = new Map(RECEIPT_KINDS.map(({ kind, permission }) => [kind, permission]));
const receiptAliases = new Map([
  ['purchase_receipts', 'PURCHASE'],
  ['customer_return_receipts', 'CUSTOMER_RETURN'],
  ['failed_delivery_receipts', 'FAILED_DELIVERY'],
  ['transfer_receipts', 'TRANSFER'],
]);
const readPermissions = new Map(Object.entries({
  opening_stocks: 'opening_stock:read',
  stocktakes: 'stocktake:read',
  stock_adjustments: 'stock_adjustment:read',
  transfer_orders: 'stock_transfer:read',
  transfer_dispatches: 'stock_transfer:read',
  warehouse_transfer_requests: 'stock_transfer:read',
  sales_goods_issues: 'goods_issue:read',
  delivery_orders: 'delivery_order:read',
  custody_receipts: 'goods_receipt_inspection:read',
  custody_releases: 'goods_receipt_inspection:read',
  supplier_return_issues: 'supplier_return:read',
  stock_reversals: 'goods_receipt_inspection:read',
  stock_discrepancies: 'stock_transfer:read',
  stock_quality_changes: 'defect:read',
  stock_scrap_records: 'defect:read',
}));

const sourceKey = (id) => `${typeof id}:${id}`;
const objectIdText = /^[a-f\d]{24}$/i;
const transferWarehouses = (header) => [header?.sourceWarehouseId, header?.destinationWarehouseId];

export async function lotMovementDocuments(user, rows) {
  const groups = new Map();
  for (const { sourceType, sourceId } of rows) {
    if (sourceId == null) continue;
    if (!groups.has(sourceType)) groups.set(sourceType, new Map());
    groups.get(sourceType).set(sourceKey(sourceId), sourceId);
  }

  const documents = new Map(await Promise.all([...groups].map(async ([sourceType, ids]) => {
    const readable = new Map();
    const receiptKind = receiptAliases.get(sourceType);
    const type = receiptKind ? 'goods_receipts' : sourceType;
    const permission = readPermissions.get(type);
    if (type !== 'goods_receipts' && !permission) return [sourceType, readable];
    if (permission && type !== 'transfer_orders' && !hasPermission(user, permission)) return [sourceType, readable];

    const sourceIds = [...ids.values()];
    const codes = sourceIds.filter((id) => typeof id === 'string');
    const objectIds = codes.filter((id) => objectIdText.test(id)).map(databaseId);
    const matches = await models.get(type).collection.find({
      ...(receiptKind && { documentKind: receiptKind }),
      $or: [{ _id: { $in: [...sourceIds, ...objectIds] } }, { documentNo: { $in: codes } }],
    }, { projection: { documentNo: 1, documentKind: 1, 'header.warehouseId': 1,
      'header.sourceWarehouseId': 1, 'header.destinationWarehouseId': 1,
      'header.requestId': 1, 'header.warehouseIds': 1, 'header.taskKind': 1 } }).toArray();

    const owner = isOwner(user);
    const dispatchRequestIds = type === 'transfer_dispatches' && !owner
      ? matches.map((doc) => doc.header?.requestId).filter(Boolean) : [];
    const requests = dispatchRequestIds.length ? await WarehouseTransferRequest.collection.find(
      { _id: { $in: dispatchRequestIds } },
      { projection: { 'header.sourceWarehouseId': 1, 'header.destinationWarehouseId': 1 } },
    ).toArray() : [];
    const requestsById = new Map(requests.map((doc) => [sourceKey(doc._id), doc.header]));
    const byId = new Map(matches.map((doc) => [sourceKey(doc._id), doc]));
    const byCode = new Map();
    for (const doc of matches) {
      // Receipt codes can repeat across receipt kinds. An ambiguous legacy link is unresolved.
      byCode.set(doc.documentNo, byCode.has(doc.documentNo) ? null : doc);
    }
    for (const [key, id] of ids) {
      const doc = byId.get(key) ?? (typeof id === 'string' && objectIdText.test(id) ? byId.get(sourceKey(databaseId(id))) : null)
        ?? byCode.get(id);
      if (!doc?.documentNo) continue;

      let required = permission;
      if (type === 'goods_receipts') required = receiptPermissions.get(doc.documentKind);
      if (type === 'transfer_orders' && doc.header?.taskKind === 'RELOCATE') required = 'stock_relocation:read';
      if (!required || !hasPermission(user, required)) continue;

      const header = doc.header;
      let inScope = owner;
      if (!owner) {
        const canAccess = (warehouseId) => Boolean(warehouseId) && canAccessWarehouse(user, warehouseId);
        if (type === 'warehouse_transfer_requests') inScope = transferWarehouses(header).some(canAccess);
        else if (type === 'transfer_dispatches') inScope = transferWarehouses(requestsById.get(sourceKey(header?.requestId))).some(canAccess);
        else if (type === 'stock_reversals') {
          const warehouseIds = header?.warehouseIds;
          inScope = Array.isArray(warehouseIds) && warehouseIds.length > 0 && warehouseIds.every(canAccess);
        } else inScope = canAccess(header?.warehouseId);
      }
      if (inScope) readable.set(key, { id: String(doc._id), documentNo: doc.documentNo, documentKind: doc.documentKind ?? type });
    }
    return [sourceType, readable];
  })));
  return ({ sourceType, sourceId }) => documents.get(sourceType)?.get(sourceKey(sourceId)) ?? null;
}
