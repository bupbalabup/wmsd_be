import { StockHoldingPoint, InventoryBalance, ProductBatch } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { rackLoadSize } from '../../models/capacity.js';

export async function rackContents(locations) {
  const ids = locations.filter(row => row.locationType === "STORAGE").map(row => row._id);
  const contents = new Map();
  if (!ids.length) return contents;
  const points = await StockHoldingPoint.find({ locationId: { $in: ids } }).select('locationId').lean();
  const balances = await InventoryBalance.find({ holdingPointId: { $in: points.map(row => row._id) },
    quantityBase: { $gt: 0 } }).select('holdingPointId batchId quantityBase measuredLoad packagingPortions.sealedPackCount').lean();
  const batches = await ProductBatch.find({ _id: { $in: balances.map(row => row.batchId) } }).lean();
  const locationsByPoint = new Map(points.map(row => [String(row._id), String(row.locationId)]));
  const rackIds = new Set(locations.filter(row => row.rack).map(row => String(row._id)));
  const byId = new Map(batches.map(row => [String(row._id), row]));
  for (const balance of balances) {
    const key = locationsByPoint.get(String(balance.holdingPointId));
    if (!rackIds.has(key)) { contents.set(key, null); continue; }
    const batch = byId.get(String(balance.batchId));
    const previous = contents.get(key);
    const quantity = exact(balance.quantityBase).plus(previous?.quantityBase ?? 0);
    const cartons = (balance.packagingPortions ?? []).reduce((sum,p) => sum + (p.sealedPackCount ?? 0), previous?.cartons ?? 0);
    const size = rackLoadSize(batch, quantity, balance.measuredLoad);
    contents.set(key, { balanceIds:[...(previous?.balanceIds??[]),String(balance._id)], cartonsPerLayer:batch.stacking?.cartonsPerLayer, lot:batch.manufacturerLot, cartons, quantityBase:quantity.toFixed(),
      baseHeightMm:batch.stacking ? String(batch.stacking.baseHeightMm) : undefined,
      cartonLengthMm:batch.cartonLengthMm != null ? String(batch.cartonLengthMm) : undefined, cartonWidthMm:batch.cartonWidthMm != null ? String(batch.cartonWidthMm) : undefined,
      lengthMm:String(size.lengthMm), widthMm:String(size.widthMm), heightMm:String(size.heightMm) });
  }
  return contents;
}
