import { exact } from '../../models/model-utils.js';
import { requirePermission } from '../../shared/utils/access.js';
import { notFoundError } from '../../shared/utils/ApiError.js';
import { productAvailability } from '../../shared/utils/product-availability.js';
import { transaction } from '../../shared/utils/persistence.js';
import { authorizeDraftReplay, resolveDraftItem } from './sales-draft.service.js';

export function salesAvailabilityLine({ productId, qtyBase, enteredQty }, carton) {
  const base = exact(qtyBase);
  return { productId: String(productId), orderedBase: base, displayQtyBase: base, displayEnteredQty: exact(enteredQty), carton };
}

export function availability(lines, stockByProduct) {
  return lines.map(({ productId, orderedBase, displayQtyBase, displayEnteredQty, carton }) => {
    const { onHand, staging, storage, projected, otherUse, committed, incoming, available: availableBase, incomingDocs, lotsByWarehouse } = stockByProduct.get(productId);
    const maxSingleLot = [...lotsByWarehouse.values()].flatMap(lots => [...lots.values()])
      .reduce((max, qty) => qty.gt(max) ? qty : max, exact(0));
    const physicalSupply = projected.minus(incoming);
    const incomingNeeded = orderedBase.minus(physicalSupply.gt(0) ? physicalSupply : 0);
    const shortageBase = orderedBase.gt(availableBase) ? orderedBase.minus(availableBase) : exact('0');
    const shortageInUnit = shortageBase.times(displayEnteredQty).div(displayQtyBase);
    return {
      productId,
      orderedBase: orderedBase.toFixed(),
      stagingBase: staging.toFixed(),
      storageBase: storage.toFixed(),
      projectedBase: projected.toFixed(),
      replenishmentShortageBase: orderedBase.gt(projected) ? orderedBase.minus(projected).toFixed() : '0',
      onHandBase: onHand.toFixed(),
      otherUseBase: otherUse.toFixed(),
      committedBase: committed.toFixed(),
      incomingBase: incoming.toFixed(),
      availableBase: availableBase.toFixed(),
      incomingDocs,
      maxSingleLotBase: maxSingleLot.toFixed(),
      incomingNeededBase: incomingNeeded.gt(0) ? incomingNeeded.toFixed() : '0',
      shortageBase: shortageBase.toFixed(),
      shortageInEnteredUnit: (carton ? shortageInUnit.ceil() : shortageInUnit.toDecimalPlaces(6)).toFixed(),
    };
  });
}

export async function checkSalesAvailability(user, input) {
  requirePermission(user, 'sales_order:create');
  return transaction(async session => {
    if (input.excludeOrderId) {
      const order = await authorizeDraftReplay(input.excludeOrderId, user, session);
      if (order.header.flow !== 'SIMPLE') throw notFoundError();
    }
    const grouped = new Map();
    for (const [index, line] of input.lines.entries()) {
      const { item, carton } = await resolveDraftItem(line, index + 1, session);
      const current = salesAvailabilityLine(item, carton);
      const previous = grouped.get(current.productId);
      if (!previous) grouped.set(current.productId, current);
      else previous.orderedBase = previous.orderedBase.plus(current.orderedBase);
    }
    return availability([...grouped.values()], await productAvailability([...grouped.keys()], session, input));
  });
}
