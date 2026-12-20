import { Product, ProductBatch, StockTransaction, Warehouse, WarehouseLocation } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';

/** Field name of the audit change that holds the whole order before and after one command. */
export const SNAPSHOT_FIELD = 'snapshot';

/**
 * 11/12/2026 (user request "lịch sử phải hiển thị chi tiết những gì thay đổi, phải xem được snapshot trước và sau"):
 * what one relocation order looks like at this moment, as the audit keeps it. Names, lot and location codes are
 * copied in, so a removed line or a renamed location still reads as it was. movedQtyBase counts the RELOCATE
 * postings already saved in this session.
 */
export async function relocationSnapshot(document, session) {
  if (!document) return null;
  const items = document.items ?? [];
  const [postings, batches, products, locations, warehouse] = await Promise.all([
    StockTransaction.find({ sourceType: 'transfer_orders', sourceId: document._id, operation: 'RELOCATE' })
      .select('movements.sourceLineId movements.quantityBase').session(session ?? null).lean(),
    ProductBatch.find({ _id: { $in: items.map(item => item.lotId).filter(Boolean) } }).select('_id manufacturerLot piecesPerCarton').session(session ?? null).lean(),
    Product.find({ _id: { $in: items.map(item => item.productId) } }).select('_id sku name').session(session ?? null).lean(),
    WarehouseLocation.find({ _id: { $in: items.flatMap(item => [item.details?.fromLocationId, item.details?.toLocationId]).filter(Boolean) } })
      .select('_id code name').session(session ?? null).lean(),
    document.header?.warehouseId ? Warehouse.findById(document.header.warehouseId).select('code name').session(session ?? null).lean() : null,
  ]);
  const find = (rows, id) => rows.find(row => String(row._id) === String(id));
  const nameOf = row => (row?.name || row?.code) ?? null;
  const moved = item => postings.flatMap(row => row.movements ?? []).filter(row => String(row.sourceLineId) === String(item._id))
    .reduce((sum, row) => sum.plus(String(row.quantityBase)), exact(0)).toFixed();
  return {
    version: document.version ?? null,
    status: document.workflowStatus ?? null,
    reason: document.header?.reason ?? null,
    cancelReason: document.cancelReason ?? null,
    warehouseCode: warehouse?.code ?? null,
    warehouseName: warehouse?.name ?? null,
    lines: items.map(item => {
      const batch = find(batches, item.lotId), product = find(products, item.productId);
      return {
        lineId: String(item._id),
        // 11/12/2026: a changed destination makes a new line id; the history pairs the two by source balance.
        sourceBalanceId: item.details?.sourceBalanceId ? String(item.details.sourceBalanceId) : null,
        sku: product?.sku ?? null,
        productName: item.productNameSnapshot ?? product?.name ?? null,
        lotLabel: item.lotLabelSnapshot ?? batch?.manufacturerLot ?? null,
        fromLocationCode: find(locations, item.details?.fromLocationId)?.code ?? null,
        toLocationCode: find(locations, item.details?.toLocationId)?.code ?? null,
        // 20/12/2026: screens show location names only.
        fromLocationName: nameOf(find(locations, item.details?.fromLocationId)),
        toLocationName: nameOf(find(locations, item.details?.toLocationId)),
        qtyBase: String(item.qtyBase),
        enteredQty: item.enteredQty != null ? String(item.enteredQty) : null,
        enteredUnit: item.enteredUnit ?? null,
        qualityCode: item.details?.qualityCode ?? null,
        ownerType: item.details?.ownerType ?? null,
        baseUnit: item.baseUnitSnapshot ?? null,
        piecesPerCarton: batch?.piecesPerCarton != null ? String(batch.piecesPerCarton) : null,
        packagingState: item.details?.packagingState ?? null,
        movedQtyBase: moved(item),
      };
    }),
  };
}

/** The audit change for one command: the whole order before and after (null before a create). */
export const snapshotChange = (before, after) => [{ field: SNAPSHOT_FIELD, before, after }];
