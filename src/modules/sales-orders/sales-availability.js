import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { requirePermission } from '../../shared/utils/access.js';
import { sellableBalances } from '../../shared/utils/sellable-stock.js';
import { resolveDraftItem } from './sales-draft.service.js';

const byId = rows => new Map(rows.map(row => [String(row._id), row]));
const activeWarehouses = session => m.Warehouse.distinct('_id', { isActive: true }).session(session);

export async function sellableCandidates(productIds, session) {
  const warehouseIds = await activeWarehouses(session);
  const activeProducts = await m.Product.distinct('_id', { _id: { $in: productIds }, isActive: true }).session(session);
  const candidates = await sellableBalances({ productIds: activeProducts, warehouseIds }, session);
  if (!candidates.length) return candidates;

  // A lot's first receipt may be recorded on an emptied receiving or former storage balance.
  const batchIds = [...new Set(candidates.map(row => String(row.balance.batchId)))];
  const history = await m.InventoryBalance.find({ batchId: { $in: batchIds } }).select('batchId').session(session).lean();
  const historyById = byId(history);
  const movementFilter = { 'movements.toBalanceId': { $in: history.map(row => row._id) } };
  const entries = await m.StockTransaction.aggregate([
    { $match: movementFilter },
    { $unwind: '$movements' },
    { $match: movementFilter },
    { $group: {
      _id: '$movements.toBalanceId',
      firstEntry: { $min: '$occurredAt' },
      firstReceipt: { $min: { $cond: [{ $eq: [{ $ifNull: ['$movements.fromBalanceId', null] }, null] }, '$occurredAt', null] } },
    } },
  ]).session(session);
  const entryById = byId(entries);
  const receivedByBatch = new Map();
  for (const { _id, firstReceipt } of entries) {
    if (!firstReceipt) continue;
    const batchId = String(historyById.get(String(_id)).batchId);
    receivedByBatch.set(batchId, Math.min(receivedByBatch.get(batchId) ?? Infinity, +firstReceipt));
  }
  const lotAge = row => receivedByBatch.get(String(row.balance.batchId)) ?? Infinity;
  const createdAt = row => +(row.batch.createdAt ?? Infinity);
  const balanceAge = row => +(entryById.get(String(row.balance._id))?.firstEntry ?? Infinity);
  return candidates.sort((a, b) =>
    lotAge(a) - lotAge(b) ||
      (lotAge(a) === Infinity && createdAt(a) - createdAt(b)) ||
      balanceAge(a) - balanceAge(b) ||
      String(a.warehouseId).localeCompare(String(b.warehouseId)) ||
      String(a.balance._id).localeCompare(String(b.balance._id)),
  );
}

export function salesAvailabilityLine({ productId, qtyBase, enteredQty }, carton) {
  const base = exact(qtyBase);
  return { productId: String(productId), orderedBase: base, displayQtyBase: base, displayEnteredQty: exact(enteredQty), carton };
}

export function availability(lines, stockByProduct) {
  return lines.map(({ productId, orderedBase, displayQtyBase, displayEnteredQty, carton }) => {
    const availableBase = stockByProduct.get(productId) ?? exact('0');
    const shortageBase = orderedBase.gt(availableBase) ? orderedBase.minus(availableBase) : exact('0');
    const shortageInUnit = shortageBase.times(displayEnteredQty).div(displayQtyBase);
    return {
      productId,
      orderedBase: orderedBase.toFixed(),
      availableBase: availableBase.toFixed(),
      shortageBase: shortageBase.toFixed(),
      shortageInEnteredUnit: (carton ? shortageInUnit.ceil() : shortageInUnit.toDecimalPlaces(6)).toFixed(),
    };
  });
}

export function addProductStock(stock, productId, qtyBase) {
  stock.set(productId, (stock.get(productId) ?? exact('0')).plus(qtyBase));
  return stock;
}

export async function checkSalesAvailability(user, input) {
  requirePermission(user, 'sales_order:create');
  const grouped = new Map();
  for (const [index, line] of input.lines.entries()) {
    const { item, carton } = await resolveDraftItem(line, index + 1);
    const current = salesAvailabilityLine(item, carton);
    const previous = grouped.get(current.productId);
    if (!previous) grouped.set(current.productId, current);
    else {
      // Duplicate preview rows use the first row's unit for the combined shortage.
      previous.orderedBase = previous.orderedBase.plus(current.orderedBase);
    }
  }
  const warehouseIds = await activeWarehouses();
  const balances = await sellableBalances({ productIds: [...grouped.keys()], warehouseIds });
  const stock = new Map();
  for (const { productId, free } of balances) addProductStock(stock, productId, free);
  return availability([...grouped.values()], stock);
}
