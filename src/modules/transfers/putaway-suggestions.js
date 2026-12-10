import { TransferOrder, InternalTransferRequirement, GoodsReceipt, Product, ProductBatch } from '../../models/runtime.js';
import { allocateBins, binRoom, fitsDimensions, productVolume, putawayPriority } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { same } from '../../shared/utils/document-command.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { storageBins } from './destination-capacity.js';
import { putawayProgress, putawayRows, taskPostings } from './putaway-progress.js';

export const PRIORITY_CODES = { 1: 'SAME_PRODUCT_SAME_LOT', 2: 'SAME_PRODUCT_OTHER_LOT', 3: 'EMPTY', 4: 'OTHER_PRODUCTS' };
const binOrder = (a, b) => String(a.rackCode ?? '').localeCompare(String(b.rackCode ?? '')) || (a.level ?? 0) - (b.level ?? 0) ||
  (a.bay ?? 0) - (b.bay ?? 0) || String(a.code ?? '').localeCompare(String(b.code ?? '')) || a.id.localeCompare(b.id);

/**
 * 09/12/2026: read-only putaway recommendation for an OPEN or PARTIAL BF04/purchase putaway TO.
 * Ranking: same product and lot, same product other lot, empty, other products (10/12/2026, user request:
 * empty before shared bins); best fit inside each group.
 * Nothing is written or reserved here: the receiver reserves the chosen plan (Phase 5E) and the confirmation
 * transaction checks every destination again. Room other tasks reserved and load limits are excluded.
 */
/** Load summary of a bin for the picker (null when the bin has no load data, e.g. size unknown). */
const loadOf = bin => bin.load ? { status: bin.load.status, reason: bin.load.reason ?? null, maxLoadKg: bin.load.maxLoadKg,
  occupiedKg: bin.load.occupiedKg, reservedKg: bin.load.reservedKg, remainingKg: bin.load.remainingKg } : null;
/** Whole base units the remaining load allows; null when the limit or the product weight is unknown. */
const byLoad = (bin, unitWeightKg) => bin.load?.remainingKg == null || unitWeightKg == null || !exact(unitWeightKg).gt(0) ? null
  : exact(bin.load.remainingKg).div(unitWeightKg).floor().toFixed();

export async function putawaySuggestions(user, id, { receiptLineId } = {}) {
  requirePermission(user, 'stock_transfer:read'); requirePermission(user, 'stock_transfer:receive');
  const task = await TransferOrder.findById(id).select('_id documentNo version workflowStatus header items._id items.sources').lean();
  if (!task || task.header.taskKind !== 'PUTAWAY' || !task.header.requirementId) throw notFoundError();
  requireWarehouseAccess(user, task.header.warehouseId);
  if (!['OPEN', 'PARTIAL'].includes(task.workflowStatus)) throw validationError('Lệnh cất hàng không còn mở');
  const requirement = await InternalTransferRequirement.findById(task.header.requirementId).select('header.sourceDocumentId').lean();
  const receipt = requirement && await GoodsReceipt.findById(requirement.header.sourceDocumentId)
    .select('_id documentKind header.warehouseId items._id items.productId items.lotId items.qtyBase items.baseUnitSnapshot items.productNameSnapshot items.lotLabelSnapshot items.details.qualityCode').lean();
  if (!receipt || !same(receipt.header.warehouseId, task.header.warehouseId)) throw notFoundError();
  const rows = putawayRows(receipt).filter(row => !receiptLineId || same(row._id, receiptLineId));
  if (receiptLineId && !rows.length) throw notFoundError();

  const progress = new Map(putawayProgress(task, receipt, await taskPostings(task._id)).map(row => [row.receiptLineId, row]));
  const [{ warehouse, bins, unknown, locked, enforced }, products, batches] = await Promise.all([
    storageBins(task.header.warehouseId, null, { strict: false, excludeTaskId: task._id }),
    Product.find({ _id: { $in: rows.map(row => row.productId) } }).select('lengthMm widthMm heightMm baseUnit unitWeightKg').lean(),
    ProductBatch.find({ _id: { $in: rows.map(row => row.lotId).filter(Boolean) } }).select('manufacturerLot').lean(),
  ]);
  const productOf = row => products.find(product => same(product._id, row.productId));
  const unitOf = row => { try { return productVolume(productOf(row)); } catch { return null; } };
  const weightOf = row => productOf(row)?.unitWeightKg == null ? undefined : String(productOf(row).unitWeightKg);
  // Only bins that can physically take one unit in some orientation are planned; volume alone never proves fit.
  const fitsUnit = (row, bin) => fitsDimensions(productOf(row), bin.location, warehouse) !== false;

  const open = rows.filter(row => exact(progress.get(String(row._id)).remainingQtyBase).gt(0));
  const demands = open.filter(row => unitOf(row)).map(row => ({
    key: String(row._id), productId: String(row.productId), batchId: row.lotId ? String(row.lotId) : undefined,
    qtyBase: progress.get(String(row._id)).remainingQtyBase, unitVolume: unitOf(row), unitWeightKg: weightOf(row), eligible: bin => fitsUnit(row, bin),
  }));
  const plans = new Map(allocateBins(bins, demands, { priority: putawayPriority }).map(plan => [plan.key, plan]));
  const binById = new Map(bins.map(bin => [bin.id, bin]));

  const lines = rows.map(row => {
    const key = String(row._id), state = progress.get(key), unit = unitOf(row), remaining = exact(state.remainingQtyBase);
    const base = { receiptLineId: key, productId: String(row.productId), lotId: row.lotId ? String(row.lotId) : null,
      productName: row.productNameSnapshot, lotLabel: row.lotLabelSnapshot || batches.find(batch => same(batch._id, row.lotId))?.manufacturerLot || null,
      baseUnit: row.baseUnitSnapshot, unitWeightKg: weightOf(row) ?? null, requestedQtyBase: state.requestedQtyBase, confirmedQtyBase: state.previouslyConfirmedQtyBase,
      remainingQtyBase: state.remainingQtyBase };
    if (!remaining.gt(0)) return { ...base, plan: [], unplacedQtyBase: '0', candidates: [], unavailable: [], dimensionMismatchCount: 0 };
    if (!unit) return { ...base, plan: [], unplacedQtyBase: remaining.toFixed(), reason: 'PRODUCT_DIMENSIONS_MISSING', candidates: [], unavailable: [], dimensionMismatchCount: 0 };
    const plan = plans.get(key);
    const demand = { productId: base.productId, batchId: base.lotId };
    const scored = bins.map(bin => ({ bin, capacity: binRoom(bin, unit, weightOf(row)) })).filter(row2 => row2.capacity.gt(0));
    const mismatched = scored.filter(({ bin }) => !fitsUnit(row, bin));
    const candidates = scored.filter(({ bin }) => fitsUnit(row, bin)).map(({ bin, capacity }) => ({ bin, capacity, priority: putawayPriority(bin, demand), whole: capacity.gte(remaining) }))
      .sort((a, b) => a.priority - b.priority || (a.whole === b.whole ? 0 : a.whole ? -1 : 1) ||
        (a.whole ? a.capacity.cmp(b.capacity) : b.capacity.cmp(a.capacity)) || binOrder(a.bin, b.bin))
      // 09/12/2026 (user feedback): every location with room is returned (no top-20 cut), so the picker shows the room
      // of each one instead of bare codes for the locations past the cut.
      .map(({ bin, capacity, priority, whole }) => ({ locationId: bin.id, locationCode: bin.code, priority, priorityCode: PRIORITY_CODES[priority],
        remainingQuantityBase: capacity.toFixed(), fitsWholeRemaining: whole, loadStatus: bin.load?.status ?? null,
        load: loadOf(bin), maxByLoadBase: byLoad(bin, weightOf(row)) }));
    // 09/12/2026: locations that cannot take this line, with the reason, for the "not suitable" group of the picker.
    const listed = new Set(candidates.map(candidate => candidate.locationId));
    const unavailable = [
      ...scored.filter(({ bin }) => !fitsUnit(row, bin)).map(({ bin }) => ({ bin, reason: 'DIMENSION_MISMATCH' })),
      ...bins.filter(bin => !scored.some(item => item.bin === bin)).map(bin => ({ bin,
        // 09/12/2026: an enforced load limit with a product of unknown weight blocks the bin; say so instead of "no room".
        reason: enforced && bin.freeLoadKg != null && !bin.freeLoadKg.gt(0) ? (bin.load?.reason ?? 'LOAD_EXCEEDED')
          : enforced && bin.freeLoadKg != null && weightOf(row) == null ? 'PRODUCT_WEIGHT_MISSING' : 'NO_ROOM' })),
      ...unknown.map(slot => ({ bin: { id: String(slot._id), code: slot.code }, reason: 'SIZE_UNKNOWN' })),
      ...locked.map(slot => ({ bin: { id: String(slot._id), code: slot.code }, reason: 'STOCKTAKE_LOCKED' })),
    ].filter(({ bin }) => !listed.has(bin.id)).map(({ bin, reason }) => ({ locationId: bin.id, locationCode: bin.code, reason, load: loadOf(bin) }));
    return { ...base, ...(enforced && weightOf(row) == null && { reason: 'PRODUCT_WEIGHT_MISSING' }),
      plan: plan.parts.map(part => ({ locationId: part.binId, locationCode: binById.get(part.binId)?.code, qtyBase: part.qtyBase,
        priority: part.priority, priorityCode: PRIORITY_CODES[part.priority] })),
      unplacedQtyBase: plan.unplacedQtyBase, candidates, unavailable, dimensionMismatchCount: mismatched.length };
  });
  return { taskId: String(task._id), documentNo: task.documentNo, version: task.version, status: task.workflowStatus,
    warehouseId: String(task.header.warehouseId), generatedAt: new Date().toISOString(), advisory: true,
    weightEnforcement: enforced ? 'ENFORCED' : 'MONITOR',
    // Load of every eligible location, so the picker can warn for a location outside the candidate list too.
    locationLoads: bins.map(bin => ({ locationId: bin.id, load: loadOf(bin) })),
    excluded: { unknownSize: unknown.length, lockedByStocktake: locked.length,
      loadBlocked: bins.filter(bin => bin.freeLoadKg != null && !bin.freeLoadKg.gt(0)).length }, lines };
}
