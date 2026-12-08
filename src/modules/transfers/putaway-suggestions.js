import { TransferOrder, InternalTransferRequirement, GoodsReceipt, Product, ProductBatch } from '../../models/runtime.js';
import { allocateBins, binRoom, fitsDimensions, productVolume, putawayPriority } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { same } from '../../shared/utils/document-command.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { storageBins } from './destination-capacity.js';
import { putawayProgress, putawayRows, taskPostings } from './putaway-progress.js';

export const PRIORITY_CODES = { 1: 'SAME_PRODUCT_SAME_LOT', 2: 'SAME_PRODUCT_OTHER_LOT', 3: 'OTHER_PRODUCTS', 4: 'EMPTY' };
const CANDIDATE_LIMIT = 20;
const binOrder = (a, b) => String(a.rackCode ?? '').localeCompare(String(b.rackCode ?? '')) || (a.level ?? 0) - (b.level ?? 0) ||
  (a.bay ?? 0) - (b.bay ?? 0) || String(a.code ?? '').localeCompare(String(b.code ?? '')) || a.id.localeCompare(b.id);

/**
 * 09/12/2026: read-only putaway recommendation for an OPEN or PARTIAL BF04/purchase putaway TO.
 * Ranking: same product and lot, same product other lot, other products, empty; best fit inside each group.
 * Nothing is written or reserved here: the receiver reserves the chosen plan (Phase 5E) and the confirmation
 * transaction checks every destination again. Room other tasks reserved and load limits are excluded.
 */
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
  const [{ warehouse, bins, unknown, locked }, products, batches] = await Promise.all([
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
      baseUnit: row.baseUnitSnapshot, requestedQtyBase: state.requestedQtyBase, confirmedQtyBase: state.previouslyConfirmedQtyBase,
      remainingQtyBase: state.remainingQtyBase };
    if (!remaining.gt(0)) return { ...base, plan: [], unplacedQtyBase: '0', candidates: [], dimensionMismatchCount: 0 };
    if (!unit) return { ...base, plan: [], unplacedQtyBase: remaining.toFixed(), reason: 'PRODUCT_DIMENSIONS_MISSING', candidates: [], dimensionMismatchCount: 0 };
    const plan = plans.get(key);
    const demand = { productId: base.productId, batchId: base.lotId };
    const scored = bins.map(bin => ({ bin, capacity: binRoom(bin, unit, weightOf(row)) })).filter(row2 => row2.capacity.gt(0));
    const mismatched = scored.filter(({ bin }) => !fitsUnit(row, bin));
    const candidates = scored.filter(({ bin }) => fitsUnit(row, bin)).map(({ bin, capacity }) => ({ bin, capacity, priority: putawayPriority(bin, demand), whole: capacity.gte(remaining) }))
      .sort((a, b) => a.priority - b.priority || (a.whole === b.whole ? 0 : a.whole ? -1 : 1) ||
        (a.whole ? a.capacity.cmp(b.capacity) : b.capacity.cmp(a.capacity)) || binOrder(a.bin, b.bin))
      .slice(0, CANDIDATE_LIMIT)
      .map(({ bin, capacity, priority, whole }) => ({ locationId: bin.id, locationCode: bin.code, priority, priorityCode: PRIORITY_CODES[priority],
        remainingQuantityBase: capacity.toFixed(), fitsWholeRemaining: whole, loadStatus: bin.load?.status ?? null }));
    return { ...base,
      plan: plan.parts.map(part => ({ locationId: part.binId, locationCode: binById.get(part.binId)?.code, qtyBase: part.qtyBase,
        priority: part.priority, priorityCode: PRIORITY_CODES[part.priority] })),
      unplacedQtyBase: plan.unplacedQtyBase, candidates, dimensionMismatchCount: mismatched.length };
  });
  return { taskId: String(task._id), documentNo: task.documentNo, version: task.version, status: task.workflowStatus,
    warehouseId: String(task.header.warehouseId), generatedAt: new Date().toISOString(), advisory: true,
    excluded: { unknownSize: unknown.length, lockedByStocktake: locked.length,
      loadBlocked: bins.filter(bin => bin.freeLoadKg != null && !bin.freeLoadKg.gt(0)).length }, lines };
}
