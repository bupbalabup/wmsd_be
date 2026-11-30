import { exact } from '../../models/model-utils.js';

export function purchaseReceiptAmount(poItem, qtyBase) {
  const quantity = exact(qtyBase);
  if (quantity.eq(exact(poItem.qtyBase))) return exact(poItem.lineAmount);
  return exact(poItem.unitPurchasePrice).mul(quantity).mul(exact(poItem.priceUnitsPerBase)).toDecimalPlaces(6);
}
