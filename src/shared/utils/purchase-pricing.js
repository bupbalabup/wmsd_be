import { exact } from '../../models/model-utils.js';

export function purchaseReceiptAmount(poItem, qtyBase) {
  const quantity = exact(qtyBase);
  if (poItem.lineAmount != null && poItem.qtyBase != null && quantity.eq(exact(poItem.qtyBase))) {
    return exact(poItem.lineAmount);
  }
  if (poItem.priceUnitsPerBase != null) {
    return exact(poItem.unitPurchasePrice).mul(quantity).mul(exact(poItem.priceUnitsPerBase)).toDecimalPlaces(6);
  }
  const factor = poItem.baseUnitsPerUnit != null ? exact(poItem.baseUnitsPerUnit) : exact('1');
  return exact(poItem.unitPurchasePrice).mul(quantity.div(factor)).toDecimalPlaces(6);
}
