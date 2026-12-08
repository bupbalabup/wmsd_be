import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { requirePermission } from '../../shared/utils/access.js';
import { stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { stockQuantities } from '../../shared/utils/stock-availability-read.js';
import { availableStocks } from '../replenishments/replenishment.evaluation.js';
import { resolveDraftItem } from './sales-draft.service.js';

const byId = rows => new Map(rows.map(row => [String(row._id), row]));
const activeWarehouses = session => m.Warehouse.distinct('_id', { isActive: true }).session(session);

export async function sellableCandidates(productIds, session) {
  const warehouseIds = await activeWarehouses(session);
  const activeProducts = await m.Product.distinct('_id', { _id: { $in: productIds }, isActive: true }).session(session);
  if (!warehouseIds.length || !activeProducts.length) return [];

  // Keep the stock filters in sync with replenishment.evaluation.js availableStock.
  const locations = await m.WarehouseLocation.find({
    warehouseId: { $in: warehouseIds }, isActive: true, locationType: 'STORAGE', isPickable: true,
  }).select('warehouseId').session(session).lean();
  const locked = await stocktakeLockedLocations(locations.map(row => row._id), session);
  const points = await m.StockHoldingPoint.find({
    type: 'LOCATION', locationId: { $in: locations.map(row => row._id).filter(id => !locked.has(String(id))) },
  }).select('locationId').session(session).lean();
  if (!points.length) return [];
  const batches = await m.ProductBatch.find({
    productId: { $in: activeProducts }, identificationStatus: 'VERIFIED',
  }).select('productId createdAt').session(session).lean();
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: points.map(row => row._id) }, batchId: { $in: batches.map(row => row._id) },
    qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: { $gt: 0 },
  }).select('holdingPointId batchId quantityBase').session(session).lean();
  const stock = await stockQuantities(balances, session);
  const batchById = byId(batches), pointById = byId(points), locationById = byId(locations);
  const candidates = balances.flatMap(balance => {
    const { free } = stock.get(String(balance._id));
    if (!free.gt(0)) return [];
    const { locationId } = pointById.get(String(balance.holdingPointId));
    const { warehouseId } = locationById.get(String(locationId));
    const { productId } = batchById.get(String(balance.batchId));
    return [{ balance, locationId, warehouseId, productId: String(productId), free }];
  });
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
  const createdAt = row => +(batchById.get(String(row.balance.batchId)).createdAt ?? Infinity);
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
  const pairs = [...grouped.keys()].flatMap(productId => warehouseIds.map(warehouseId => ({ productId, warehouseId })));
  const byPair = await availableStocks(pairs);
  const stock = new Map();
  for (const { productId, warehouseId } of pairs) addProductStock(stock, productId, byPair.get(`${productId}:${warehouseId}`));
  return availability([...grouped.values()], stock);
}
