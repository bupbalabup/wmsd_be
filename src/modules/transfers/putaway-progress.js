import { StockTransaction, OperationRecord, TransferOrder, InternalTransferRequirement, GoodsReceipt, TransferDispatch, WarehouseTransferRequest } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { same } from '../../shared/utils/document-command.js';

/** Receipt lines a putaway TO has to store. Purchase receipts contain only inspected and accepted GOOD stock. */
export function putawayRows(receipt) {
  return receipt.documentKind === 'PURCHASE' ? receipt.items
    : receipt.items.filter(item => item.details.qualityCode !== 'DAMAGED');
}

/** Stock transactions a TO has posted, oldest first. They are the only record of what was really put away. */
export async function taskPostings(taskId, session) {
  return StockTransaction.find({ sourceType: 'transfer_orders', sourceId: taskId })
    .select('_id recordedAt movements.sourceLineId movements.quantityBase movements.toBalanceId')
    .sort({ recordedAt: 1, _id: 1 }).session(session ?? null).lean();
}

const receiptLineOf = (task, receipt) => new Map((task.items ?? []).map(item =>
  [String(item._id), String(item.sources?.find(link => same(link.documentId, receipt._id))?.itemId ?? '')]));

/** Task lines (by id) that already moved stock. Lines without a movement are only a plan. */
export function postedItemIds(postings) {
  return new Set(postings.flatMap(posting => posting.movements ?? []).map(move => String(move.sourceLineId)));
}

/** Quantity put away per receipt line by the given postings of this task. */
export function confirmedByLine(task, receipt, postings) {
  const lineOf = receiptLineOf(task, receipt), totals = new Map();
  for (const move of postings.flatMap(posting => posting.movements ?? [])) {
    const line = lineOf.get(String(move.sourceLineId));
    if (!line || !move.toBalanceId) continue;
    totals.set(line, (totals.get(line) ?? exact(0)).plus(String(move.quantityBase)));
  }
  return totals;
}

/**
 * 09/12/2026: requested, confirmed and remaining quantity per receipt line, computed from the ledger.
 * With `postingId`, quantities are split into the postings before it and that posting itself, so a replay
 * of the same confirmation reports the same numbers.
 */
export function putawayProgress(task, receipt, postings, postingId) {
  const index = postingId ? postings.findIndex(row => same(row._id, postingId)) : -1;
  const before = index >= 0 ? postings.slice(0, index) : postings;
  const current = index >= 0 ? [postings[index]] : [];
  const previous = confirmedByLine(task, receipt, before), now = confirmedByLine(task, receipt, current);
  return putawayRows(receipt).map(row => {
    const id = String(row._id), requested = exact(String(row.qtyBase));
    const done = previous.get(id) ?? exact(0), added = now.get(id) ?? exact(0);
    return { receiptLineId: id, requestedQtyBase: requested.toFixed(), previouslyConfirmedQtyBase: done.toFixed(),
      confirmedQtyBase: added.toFixed(), remainingQtyBase: requested.minus(done).minus(added).toFixed() };
  });
}

/** Response block of a PUTAWAY confirmation (first run or replay): quantities as of that confirmation. */
export async function putawayConfirmationSummary(receiptResult) {
  const task = await TransferOrder.findById(receiptResult.id).select('_id items._id items.sources header.taskKind header.requirementId').lean();
  if (task?.header?.taskKind !== 'PUTAWAY') return undefined;
  const [operation, requirement] = await Promise.all([
    OperationRecord.findById(receiptResult.operationId).select('stockTransactionId').lean(),
    InternalTransferRequirement.findById(task.header.requirementId).select('header.sourceDocumentId workflowStatus').lean(),
  ]);
  const receipt = requirement && await GoodsReceipt.findById(requirement.header.sourceDocumentId)
    .select('_id documentKind header.dispatchId items._id items.qtyBase items.details.qualityCode').lean();
  if (!receipt) return undefined;
  const postings = await taskPostings(task._id);
  const lines = putawayProgress(task, receipt, postings, operation?.stockTransactionId);
  const dispatch = receipt.documentKind === 'TRANSFER' && await TransferDispatch.findById(receipt.header.dispatchId).select('header.requestId').lean();
  const request = dispatch && await WarehouseTransferRequest.findById(dispatch.header.requestId).select('_id workflowStatus').lean();
  const sum = field => lines.reduce((total, row) => total.plus(row[field]), exact(0)).toFixed();
  return {
    taskStatus: receiptResult.workflowStatus, requirementStatus: requirement.workflowStatus,
    requestedQtyBase: sum('requestedQtyBase'), previouslyConfirmedQtyBase: sum('previouslyConfirmedQtyBase'),
    confirmedQtyBase: sum('confirmedQtyBase'), remainingQtyBase: sum('remainingQtyBase'), lines,
    // Parent BF04 request: current state (it completes only when every GOOD quantity is put away).
    transferRequestId: request ? String(request._id) : null, transferRequestStatus: request?.workflowStatus ?? null,
    transferCompleted: request ? request.workflowStatus === 'COMPLETED' : null,
  };
}
