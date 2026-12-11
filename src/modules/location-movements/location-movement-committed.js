import { StockReservation, StockTransaction, TransferOrder } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { pinnedDirectIssueHolds, remainingReservation } from '../../shared/utils/stock.js';

/**
 * 11/12/2026 (user request: the map must say why a location cannot be a source, e.g. "đang được giữ chỗ"):
 * base quantity of each balance already committed, as relocationItems counts it when an order is created:
 * what open warehouse tasks (OPEN, DRAFT, PARTIAL) still have to take from it, plus sales holds pinned by a direct
 * goods issue. One query per collection for all balances (pendingTaskQuantity does one balance at a time).
 * Returns Map<balanceId, string>; balances with nothing committed are absent.
 */
export async function committedQuantities(balanceIds) {
  const result = new Map();
  if (!balanceIds.length) return result;
  const ids = new Set(balanceIds.map(String));
  const [tasks, holds] = await Promise.all([
    TransferOrder.find({ workflowStatus: { $in: ['OPEN', 'DRAFT', 'PARTIAL'] }, 'items.details.sourceBalanceId': { $in: balanceIds } })
      .select('_id items._id items.qtyBase items.details.sourceBalanceId').lean(),
    StockReservation.find({ balanceId: { $in: balanceIds }, 'executionRef.documentType': 'sales_goods_issues' }).lean(),
  ]);
  const postings = tasks.length ? await StockTransaction.find({ sourceType: 'transfer_orders', sourceId: { $in: tasks.map(task => task._id) } })
    .select('sourceId movements.sourceLineId movements.fromBalanceId movements.quantityBase').lean() : [];
  const add = (balanceId, quantity) => result.set(String(balanceId), exact(result.get(String(balanceId)) ?? '0').plus(quantity).toFixed());
  for (const task of tasks) {
    const moves = postings.filter(row => String(row.sourceId) === String(task._id)).flatMap(row => row.movements ?? []);
    for (const item of task.items ?? []) {
      const balanceId = item.details?.sourceBalanceId;
      if (!balanceId || !ids.has(String(balanceId))) continue;
      const done = moves.filter(move => String(move.sourceLineId) === String(item._id) && String(move.fromBalanceId) === String(balanceId))
        .reduce((sum, move) => sum.plus(String(move.quantityBase)), exact(0));
      const left = exact(String(item.qtyBase)).minus(done);
      if (left.gt(0)) add(balanceId, left);
    }
  }
  for (const hold of await pinnedDirectIssueHolds(holds, null)) add(hold.balanceId, remainingReservation(hold));
  return result;
}
