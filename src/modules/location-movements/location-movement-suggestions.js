import { InventoryBalance, Product, ProductBatch, StockHoldingPoint, TransferOrder, WarehouseLocation } from '../../models/runtime.js';
import { productVolume } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { notFoundError } from '../../shared/utils/ApiError.js';
import { storageBins } from '../putaway/destination-capacity.js';
import { binCandidates, loadOf } from '../putaway/bin-candidates.js';

/**
 * 11/12/2026 (user request "làm gợi ý giống bên cất hàng"): read-only destination recommendation for the
 * BF03 relocation form, one line per source balance, in the same shape as the BF04 putaway suggestions so the
 * screen uses the same picker (Gợi ý: cùng lô, cùng sản phẩm / Khác: ô trống, ô ghép / Không phù hợp).
 * The source location is left out. Nothing is written or reserved; create and confirm check every destination again.
 */
export async function locationMovementSuggestions(user, { warehouseId, balanceIds, taskId }) {
  requirePermission(user, 'stock_relocation:create');
  requireWarehouseAccess(user, warehouseId);
  if (taskId) {
    const task = await TransferOrder.findById(taskId).select('header.warehouseId header.taskKind workflowStatus').lean();
    if (task?.header.taskKind !== 'RELOCATE' || String(task.header.warehouseId) !== String(warehouseId) ||
        !['OPEN', 'PARTIAL'].includes(task.workflowStatus)) throw notFoundError();
  }
  const balances = await InventoryBalance.find({ _id: { $in: balanceIds } }).select('_id holdingPointId batchId quantityBase').lean();
  const points = await StockHoldingPoint.find({ _id: { $in: balances.map(row => row.holdingPointId) } }).select('_id locationId').lean();
  const locations = await WarehouseLocation.find({ _id: { $in: points.map(point => point.locationId).filter(Boolean) } }).select('_id warehouseId').lean();
  const pointOf = row => points.find(point => String(point._id) === String(row.holdingPointId));
  const warehouseOf = row => locations.find(location => String(location._id) === String(pointOf(row)?.locationId))?.warehouseId;
  // A balance of another warehouse (or an unknown id) is not disclosed.
  if (balances.length !== new Set(balanceIds).size || balances.some(row => String(warehouseOf(row)) !== String(warehouseId))) throw notFoundError();
  const batches = await ProductBatch.find({ _id: { $in: balances.map(row => row.batchId) } }).select('_id productId manufacturerLot').lean();
  const products = await Product.find({ _id: { $in: batches.map(row => row.productId) } }).select('lengthMm widthMm heightMm baseUnit unitWeightKg').lean();
  const storage = await storageBins(warehouseId, null, { strict: false, excludeTaskId: taskId });

  const lines = balances.map(balance => {
    const batch = batches.find(row => String(row._id) === String(balance.batchId));
    const product = products.find(row => String(row._id) === String(batch?.productId));
    const weight = product?.unitWeightKg == null ? null : String(product.unitWeightKg);
    const base = { balanceId: String(balance._id), productId: batch ? String(batch.productId) : null, lotId: batch ? String(batch._id) : null,
      sourceLocationId: pointOf(balance)?.locationId ? String(pointOf(balance).locationId) : null,
      baseUnit: product?.baseUnit ?? null, unitWeightKg: weight, quantityBase: String(balance.quantityBase) };
    let unit;
    try { unit = productVolume(product); } catch { return { ...base, reason: 'PRODUCT_DIMENSIONS_MISSING', candidates: [], unavailable: [], dimensionMismatchCount: 0 }; }
    const { candidates, unavailable, mismatchCount } = binCandidates(storage, { product, unit,
      demand: { productId: base.productId, batchId: base.lotId }, remaining: exact(base.quantityBase),
      excluded: new Set(base.sourceLocationId ? [base.sourceLocationId] : []) });
    return { ...base, ...(storage.enforced && weight == null && { reason: 'PRODUCT_WEIGHT_MISSING' }), candidates, unavailable, dimensionMismatchCount: mismatchCount };
  });
  return { warehouseId: String(warehouseId), generatedAt: new Date().toISOString(), advisory: true,
    weightEnforcement: storage.enforced ? 'ENFORCED' : 'MONITOR',
    locationLoads: storage.bins.map(bin => ({ locationId: bin.id, load: loadOf(bin) })), lines };
}
