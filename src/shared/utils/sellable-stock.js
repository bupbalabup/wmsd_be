import { InventoryBalance, ProductBatch, StockHoldingPoint, WarehouseLocation } from '../../models/runtime.js';
import { stocktakeLockedLocations } from './stock.js';
import { stockQuantities } from './stock-availability-read.js';

export async function sellableBalances({ productIds, warehouseIds, lotId }, session) {
  if (!productIds.length || !warehouseIds.length) return [];

  const locationQuery = WarehouseLocation.find({
    warehouseId: { $in: warehouseIds }, isActive: true, locationType: 'STORAGE', isPickable: true,
  }).select('warehouseId').session(session).lean();
  const batchQuery = ProductBatch.find({
    productId: { $in: productIds }, identificationStatus: 'VERIFIED', ...(lotId && { _id: lotId }),
  }).select('productId createdAt').session(session).lean();
  const [locations, batches] = session
    ? [await locationQuery, await batchQuery]
    : await Promise.all([locationQuery, batchQuery]);
  if (!locations.length || !batches.length) return [];

  const locationIds = locations.map(location => location._id);
  const pointQuery = StockHoldingPoint.find({
    type: 'LOCATION', locationId: { $in: locationIds },
  }).select('locationId').session(session).lean();
  const [locked, points] = session
    ? [await stocktakeLockedLocations(locationIds, session), await pointQuery]
    : await Promise.all([stocktakeLockedLocations(locationIds), pointQuery]);
  const eligiblePoints = points.filter(point => !locked.has(String(point.locationId)));
  if (!eligiblePoints.length) return [];

  const balances = await InventoryBalance.find({
    holdingPointId: { $in: eligiblePoints.map(point => point._id) },
    batchId: { $in: batches.map(batch => batch._id) },
    qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: { $gt: 0 },
  }).select('holdingPointId batchId quantityBase').session(session).lean();
  const stock = await stockQuantities(balances, session);
  const batchById = new Map(batches.map(batch => [String(batch._id), batch]));
  const pointById = new Map(eligiblePoints.map(point => [String(point._id), point]));
  const locationById = new Map(locations.map(location => [String(location._id), location]));
  return balances.flatMap(balance => {
    const { free } = stock.get(String(balance._id));
    if (!free.gt(0)) return [];
    const batch = batchById.get(String(balance.batchId));
    const { locationId } = pointById.get(String(balance.holdingPointId));
    const { warehouseId } = locationById.get(String(locationId));
    return [{ balance, batch, locationId, warehouseId, productId: String(batch.productId), free }];
  });
}
