import { binRoom, fitsDimensions, putawayPriority } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';

/**
 * 11/12/2026: ranking of the storage bins for one product line, shared by the BF04 putaway recommendation and the
 * BF03 relocation destination picker (extracted from putaway-suggestions.js, same choices).
 * Ranking: same product and lot, same product other lot, empty, other products; best fit inside each group.
 */
export const PRIORITY_CODES = { 1: 'SAME_PRODUCT_SAME_LOT', 2: 'SAME_PRODUCT_OTHER_LOT', 3: 'EMPTY', 4: 'OTHER_PRODUCTS' };
export const binOrder = (a, b) => String(a.rackCode ?? '').localeCompare(String(b.rackCode ?? '')) || (a.level ?? 0) - (b.level ?? 0) ||
  (a.bay ?? 0) - (b.bay ?? 0) || String(a.code ?? '').localeCompare(String(b.code ?? '')) || a.id.localeCompare(b.id);
/** Load summary of a bin for the picker (null when the bin has no load data, e.g. size unknown). */
export const loadOf = bin => bin.load ? { status: bin.load.status, reason: bin.load.reason ?? null, maxLoadKg: bin.load.maxLoadKg,
  occupiedKg: bin.load.occupiedKg, reservedKg: bin.load.reservedKg, remainingKg: bin.load.remainingKg } : null;
/** Whole base units the remaining load allows; null when the limit or the product weight is unknown. */
const byLoad = (bin, unitWeightKg) => bin.load?.remainingKg == null || unitWeightKg == null || !exact(unitWeightKg).gt(0) ? null
  : exact(bin.load.remainingKg).div(unitWeightKg).floor().toFixed();

/**
 * Candidates (bins with room, best first) and unavailable bins (with a reason) for one line.
 * storage:  result of storageBins(warehouseId, ...) ({ warehouse, bins, unknown, locked, enforced }).
 * product:  the product (dimensions, unitWeightKg); unit: its unit volume.
 * demand:   { productId, batchId } of the line; remaining: Decimal quantity still to place.
 * excluded: location ids left out entirely (e.g. the relocation source).
 */
export function binCandidates(storage, { product, unit, demand, remaining, excluded = new Set() }) {
  const { warehouse, enforced } = storage;
  const bins = storage.bins.filter(bin => !excluded.has(bin.id));
  const weight = product?.unitWeightKg == null ? undefined : String(product.unitWeightKg);
  // Only bins that can physically take one unit in some orientation are offered; volume alone never proves fit.
  const fitsUnit = bin => fitsDimensions(product, bin.location, warehouse) !== false;
  const scored = bins.map(bin => ({ bin, capacity: binRoom(bin, unit, weight) })).filter(row => row.capacity.gt(0));
  const mismatched = scored.filter(({ bin }) => !fitsUnit(bin));
  const candidates = scored.filter(({ bin }) => fitsUnit(bin)).map(({ bin, capacity }) => ({ bin, capacity, priority: putawayPriority(bin, demand), whole: capacity.gte(remaining) }))
    .sort((a, b) => a.priority - b.priority || (a.whole === b.whole ? 0 : a.whole ? -1 : 1) ||
      (a.whole ? a.capacity.cmp(b.capacity) : b.capacity.cmp(a.capacity)) || binOrder(a.bin, b.bin))
    // 09/12/2026 (user feedback): every location with room is returned (no top-20 cut).
    .map(({ bin, capacity, priority, whole }) => ({ locationId: bin.id, locationCode: bin.code, locationName: bin.name || bin.code, priority, priorityCode: PRIORITY_CODES[priority],
      remainingQuantityBase: capacity.toFixed(), fitsWholeRemaining: whole, loadStatus: bin.load?.status ?? null,
      load: loadOf(bin), maxByLoadBase: byLoad(bin, weight) }));
  const listed = new Set(candidates.map(candidate => candidate.locationId));
  const unavailable = [
    ...mismatched.map(({ bin }) => ({ bin, reason: 'DIMENSION_MISMATCH' })),
    ...bins.filter(bin => !scored.some(item => item.bin === bin)).map(bin => ({ bin,
      // 09/12/2026: an enforced load limit with a product of unknown weight blocks the bin; say so instead of "no room".
      reason: enforced && bin.freeLoadKg != null && !bin.freeLoadKg.gt(0) ? (bin.load?.reason ?? 'LOAD_EXCEEDED')
        : enforced && bin.freeLoadKg != null && weight == null ? 'PRODUCT_WEIGHT_MISSING' : 'NO_ROOM' })),
    ...storage.unknown.filter(slot => !excluded.has(String(slot._id))).map(slot => ({ bin: { id: String(slot._id), code: slot.code, name: slot.name }, reason: 'SIZE_UNKNOWN' })),
    ...storage.locked.filter(slot => !excluded.has(String(slot._id))).map(slot => ({ bin: { id: String(slot._id), code: slot.code, name: slot.name }, reason: 'STOCKTAKE_LOCKED' })),
  ].filter(({ bin }) => !listed.has(bin.id)).map(({ bin, reason }) => ({ locationId: bin.id, locationCode: bin.code, locationName: bin.name || bin.code, reason, load: loadOf(bin) }));
  return { candidates, unavailable, mismatchCount: mismatched.length };
}
