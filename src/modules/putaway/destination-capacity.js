import { Warehouse, WarehouseLocation, StockHoldingPoint, InventoryBalance, ProductBatch, Product } from '../../models/runtime.js';
import { locationVolume, productVolume } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { locationLoads } from '../../shared/utils/location-space.js';
import { validationError } from '../../shared/utils/ApiError.js';

const checked=(work)=>{try{return work();}catch(error){throw validationError(error.message);}};

/**
 * Free volume and contents of the eligible STORAGE locations of one warehouse (active, rack set up, not
 * stocktake-locked). 09/12/2026: a location may hold several products and lots; every positive balance
 * at it uses volume. Locations whose size is unknown are reported, not given unlimited room.
 * Phase 5D/5E (09/12/2026): room other putaway tasks reserved is not free (excludeTaskId keeps a task's own);
 * Weight (staged rollout, user decision 09/12/2026): in a warehouse with weightEnforcement ENFORCED, freeLoadKg is the
 * weight room of the location (0 when the limit or a product weight is missing). In MONITOR mode weight does not limit
 * the room (freeLoadKg undefined); `load` still reports the status so screens can warn.
 */
export async function storageBins(warehouseId, session, { strict = true, excludeTaskId } = {}) {
  const warehouse = await Warehouse.findById(warehouseId).session(session).lean();
  const slots = await WarehouseLocation.find({ warehouseId, isActive: true, locationType: 'STORAGE',
    rackSetupPending: { $ne: true } }).session(session).lean();
  const locked = await stocktakeLockedLocations(slots.map(slot => slot._id), session);
  const open = slots.filter(slot => !locked.has(String(slot._id)));
  const points = await StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: open.map(slot => slot._id) } }).session(session).lean();
  const held = await InventoryBalance.find({ holdingPointId: { $in: points.map(point => point._id) }, quantityBase: { $gt: 0 } })
    .select('holdingPointId batchId quantityBase').session(session).lean();
  const batches = await ProductBatch.find({ _id: { $in: held.map(row => row.batchId) } }).select('productId').session(session).lean();
  const products = await Product.find({ _id: { $in: batches.map(row => row.productId) } }).session(session).lean();
  const loads = await locationLoads(open.map(slot => slot._id), session, { excludeTaskId });
  const enforced = warehouse?.weightEnforcement === 'ENFORCED';
  const bins = [], unknown = [];
  for (const slot of open) {
    let free;
    try { free = locationVolume(slot, warehouse); }
    catch (error) { if (strict) throw validationError(error.message); unknown.push(slot); continue; }
    const pointIds = new Set(points.filter(point => String(point.locationId) === String(slot._id)).map(point => String(point._id)));
    const productIds = new Set(), batchIds = new Set();
    let measurable = true;
    for (const balance of held.filter(row => pointIds.has(String(row.holdingPointId)))) {
      const batch = batches.find(row => String(row._id) === String(balance.batchId));
      const product = products.find(row => String(row._id) === String(batch?.productId));
      // Stock whose product has no dimensions leaves the free room unknown: the bin is not offered.
      try { free = free.minus(productVolume(product).mul(String(balance.quantityBase))); } catch { measurable = false; }
      batchIds.add(String(balance.batchId)); if (product) productIds.add(String(product._id));
    }
    const load = loads.get(String(slot._id));
    if (!measurable || load?.reservedVolumeMm3 == null) { unknown.push(slot); continue; }
    free = free.minus(load.reservedVolumeMm3);
    const freeLoadKg = enforced ? exact(load.remainingKg ?? 0) : undefined;
    bins.push({ id: String(slot._id), code: slot.code, name: slot.name || slot.code, rackCode: slot.rack?.code, level: slot.rack?.level, bay: slot.rack?.bay,
      freeVolume: free, freeLoadKg, load, productIds, batchIds, location: slot });
  }
  return { warehouse, bins, unknown, locked: slots.filter(slot => locked.has(String(slot._id))), enforced };
}
