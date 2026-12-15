import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { validationError, versionConflict } from './ApiError.js';
import { remainingReservation } from './stock.js';

// Traverse any StockReservation splits/relocations (previousReservationId) rooted at `rootReservationId`.
export async function resolveActiveReservations(rootReservationId, session) {
  if (!rootReservationId) return { tree: [], active: [] };
  const root = await m.StockReservation.findById(rootReservationId).session(session);
  if (!root) return { tree: [], active: [] };
  const tree = [root];
  const seen = new Set([String(root._id)]);
  let frontier = [root._id];
  while (frontier.length) {
    const children = await m.StockReservation.find({ previousReservationId: { $in: frontier } }).session(session);
    const next = [];
    for (const child of children) {
      const k = String(child._id);
      if (seen.has(k)) continue;
      seen.add(k);
      tree.push(child);
      next.push(child._id);
    }
    frontier = next;
  }
  const active = tree.filter(row => remainingReservation(row).gt(0));
  return { tree, active };
}

// Release `quantity` (or everything remaining when quantity == null) across the reservation tree.
export async function releaseReservationTree(rootReservationId, quantity, actor, session) {
  const { active } = await resolveActiveReservations(rootReservationId, session);
  if (!active.length) {
    if (quantity != null && exact(quantity).gt(0)) throw validationError('Bản ghi giữ hàng không đủ để nhả');
    return;
  }
  if (quantity == null) {
    for (const row of active) {
      const open = remainingReservation(row);
      if (!open.gt(0)) continue;
      const res = await m.StockReservation.updateOne(
        { _id: row._id, version: row.version },
        { $set: { releasedQty: exact(row.releasedQty).plus(open).toFixed(), updatedBy: actor._id }, $inc: { version: 1 } },
        { session },
      );
      if (res.matchedCount !== 1) throw versionConflict('Giữ hàng đã thay đổi');
    }
    return;
  }
  let left = exact(quantity);
  const totalOpen = active.reduce((sum, row) => sum.plus(remainingReservation(row)), exact('0'));
  if (left.gt(totalOpen)) throw validationError('Bản ghi giữ hàng không đủ để nhả');
  for (const row of active) {
    if (!left.gt(0)) break;
    const open = remainingReservation(row);
    const take = open.lt(left) ? open : left;
    if (!take.gt(0)) continue;
    const res = await m.StockReservation.updateOne(
      { _id: row._id, version: row.version },
      { $set: { releasedQty: exact(row.releasedQty).plus(take).toFixed(), updatedBy: actor._id }, $inc: { version: 1 } },
      { session },
    );
    if (res.matchedCount !== 1) throw versionConflict('Giữ hàng đã thay đổi');
    left = left.minus(take);
  }
}
