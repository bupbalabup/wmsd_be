import { saigonDateOnly } from '../../shared/utils/domain.js';

/** Audit change field that holds the whole request before and after one command. */
export const REPLENISHMENT_SNAPSHOT = 'snapshot';
const text = value => (value == null ? null : String(value));

/** Everything a user can enter or decide on one request. SKU, lot and warehouse names are added when it is read. */
export function replenishmentSnapshot(doc) {
  return {
    version: doc.version, status: doc.workflowStatus, warehouseId: text(doc.header.warehouseId),
    neededOn: doc.header.neededOn ? saigonDateOnly(doc.header.neededOn) : null,
    triggerReason: doc.header.triggerReason ?? null, note: doc.note ?? null,
    cancelReason: doc.cancelReason ?? null, closureReason: doc.closureReason ?? null,
    lines: doc.items.map(item => ({
      lineId: String(item._id), productId: String(item.productId), lotId: text(item.lotId),
      product: item.productNameSnapshot ?? null,
      enteredQty: text(item.enteredQty), enteredUnit: item.enteredUnit ?? null,
      quantity: text(item.qtyBase), unit: item.baseUnitSnapshot ?? null, approvedQty: text(item.approvedQtyBase),
      reason: item.details?.reasonNote ?? null, independentNeedReason: item.details?.independentNeedReason ?? null,
    })),
  };
}

export const replenishmentChange = (before, document) =>
  ({ field: REPLENISHMENT_SNAPSHOT, before, after: replenishmentSnapshot(document) });
