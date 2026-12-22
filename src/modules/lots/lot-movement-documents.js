import { databaseId } from '../../models/document-identity.js';
import { models } from '../../models/runtime.js';
import { canAccessWarehouse, hasPermission, isOwner } from '../../shared/utils/access.js';
import { RECEIPT_KINDS } from '../goods-receipts/goods-receipt.service.js';

const receiptPermissions = new Map(RECEIPT_KINDS.map(({ kind, permission }) => [kind, permission]));
const receiptAliases = new Map([
  ['purchase_receipts', 'PURCHASE'],
  ['customer_return_receipts', 'CUSTOMER_RETURN'],
  ['failed_delivery_receipts', 'FAILED_DELIVERY'],
]);
const readPermissions = new Map(Object.entries({
  opening_stocks: 'opening_stock:read',
  stocktakes: 'stocktake:read',
  stock_adjustments: 'stock_adjustment:read',
  transfer_orders: 'stock_transfer:read',
  sales_goods_issues: 'goods_issue:read',
  delivery_orders: 'delivery_order:read',
  custody_receipts: 'goods_receipt_inspection:read',
  custody_releases: 'goods_receipt_inspection:read',
  supplier_return_issues: 'supplier_return:read',
  stock_reversals: 'goods_receipt_inspection:read',
  // Historical records of the removed defect workflow stay readable as stock movements.
  stock_quality_changes: 'stock_movement:read',
  stock_scrap_records: 'stock_movement:read',
}));

const sourceKey = (id) => `${typeof id}:${id}`;
const objectIdText = /^[a-f\d]{24}$/i;

export async function lotMovementDocuments(user, rows, { includeReason = false, includeLine = false } = {}) {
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
      'header.requestId': 1, 'header.warehouseIds': 1, 'header.taskKind': 1,
      ...(includeLine && {
        'items._id': 1, 'items.lotId': 1, 'items.qtyBase': 1, 'items.baseUnitSnapshot': 1,
        'items.enteredUnit': 1, 'items.baseUnitsPerUnit': 1, 'items.packagingState': 1,
        'items.packagingSnapshot.packageUnit': 1, 'items.packagingSnapshot.baseUnitsPerPackage': 1,
        'items.cartonQtyBase': 1, 'items.details.cartonQtyBase': 1, 'items.details.packagingState': 1,
      }),
      ...(includeReason && { 'header.reason': 1, note: 1 }) } }).toArray();

    const owner = isOwner(user);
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
        if (type === 'stock_reversals') {
          const warehouseIds = header?.warehouseIds;
          inScope = Array.isArray(warehouseIds) && warehouseIds.length > 0 && warehouseIds.every(canAccess);
        } else inScope = canAccess(header?.warehouseId);
      }
      if (inScope) readable.set(key, {
        id: String(doc._id), documentNo: doc.documentNo, documentKind: doc.documentKind ?? type,
        ...(includeLine && { lines: new Map((doc.items ?? []).map(item => [String(item._id), item])) }),
        ...(includeReason && { reason: header?.reason ?? doc.note ?? null }),
      });
    }
    return [sourceType, readable];
  })));
  return ({ sourceType, sourceId, movements }) => {
    const entry = documents.get(sourceType)?.get(sourceKey(sourceId)) ?? null;
    if (!includeLine || !entry) return entry;
    const { lines, ...document } = entry;
    return { document, line: lines.get(String(movements.sourceLineId)) };
  };
}
