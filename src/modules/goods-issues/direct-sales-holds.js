import { InventoryBalance, StockReservation } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { hash, same, saveVersion } from '../../shared/utils/document-command.js';
import { remainingReservation } from '../../shared/utils/stock.js';
import { validationError } from '../../shared/utils/ApiError.js';

export async function issueLineHolds(issue, item, session) {
  const rows = await StockReservation.find({
    'executionRef.documentType': 'sales_goods_issues', 'executionRef.documentId': issue._id, 'executionRef.itemId': item._id,
  }).sort({ createdAt: -1, _id: -1 }).session(session);
  const active = rows.filter(row => remainingReservation(row).gt(0));
  const held = active.reduce((total, row) => total.plus(remainingReservation(row)), exact(0));
  if (active.some(row => !same(row.balanceId, item.sourceBalanceId) ||
    row.demandRef.documentType !== 'customer_requests' || !same(row.demandRef.documentId, issue.header.customerRequestId) ||
    !same(row.demandRef.itemId, item.customerRequestItemId)) || !held.eq(String(item.qtyBase))) {
    throw validationError('Lượng hàng giữ không khớp dòng phiếu xuất');
  }
  return active;
}

export async function createIssueLineHold(issue, item, quantity, actorId, key, session) {
  await new StockReservation({
    demandRef: { documentType: 'customer_requests', documentId: issue.header.customerRequestId, itemId: item.customerRequestItemId },
    executionRef: { documentType: 'sales_goods_issues', documentId: issue._id, itemId: item._id },
    balanceId: item.sourceBalanceId,
    reservedQty: quantity.toFixed(),
    creationKey: hash({ issue: issue._id, item: item._id, key }),
    createdBy: actorId,
  }).save({ session });
  await InventoryBalance.updateOne({ _id: item.sourceBalanceId }, { $inc: { version: 1 } }, { session });
}

export async function releaseIssueLineHolds(holds, quantity, balanceId, actorId, session) {
  let left = quantity;
  for (const hold of holds) {
    if (!left.gt(0)) break;
    const open = remainingReservation(hold);
    const release = open.lt(left) ? open : left;
    hold.releasedQty = exact(hold.releasedQty).plus(release).toFixed();
    hold.updatedBy = actorId;
    await saveVersion(hold, hold.version, session);
    left = left.minus(release);
  }
  if (quantity.gt(0)) await InventoryBalance.updateOne({ _id: balanceId }, { $inc: { version: 1 } }, { session });
}
