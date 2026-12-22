/**
 * 19/12/2026 (user decision): good stock in the staging (tập kết) area belongs to sellable stock as soon as the receipt
 * posts, so a sales goods issue may take it before it is put away. Putaway can then move only what is still free on the
 * line's staging balance, and a task closes once nothing of its receipt is left there.
 */
import {
  InventoryBalance,
  StockTransaction,
  InternalTransferRequirement,
  TransferOrder,
  GoodsReceipt,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { stockQuantities } from "../../shared/utils/stock-availability-read.js";
import { same, saveVersion } from "../../shared/utils/document-command.js";
import {
  putawayRows,
  putawayProgress,
  taskPostings,
} from "./putaway-progress.js";
import { consumeDestinationReservations } from "./destination-reservations.js";

/** Staging balance each good receipt line's posting increased (receipt line id -> balance id or null). */
export async function stagingBalanceIds(receipt, session) {
  const posting =
    receipt.stockTransactionId &&
    (await StockTransaction.findById(receipt.stockTransactionId)
      .select("movements.sourceLineId movements.toBalanceId")
      .session(session ?? null)
      .lean());
  return new Map(
    putawayRows(receipt).map((row) => [
      String(row._id),
      posting?.movements?.find(
        (move) => move.toBalanceId && same(move.sourceLineId, row._id),
      )?.toBalanceId ??
        row.details?.destinationBalanceId ??
        null,
    ]),
  );
}

async function stagingBalances(receipt, session) {
  const ids = await stagingBalanceIds(receipt, session);
  const balanceIds = [
    ...new Set([...ids.values()].filter(Boolean).map(String)),
  ];
  const rows = balanceIds.length
    ? await InventoryBalance.find({ _id: { $in: balanceIds } })
        .select("quantityBase")
        .session(session ?? null)
        .lean()
    : [];
  const byId = new Map(rows.map((row) => [String(row._id), row]));
  return new Map(
    [...ids].map(([line, id]) => [line, byId.get(String(id)) ?? null]),
  );
}

/**
 * 22/12/2026 (user decision): receipts of the same lot share one staging balance, but each task puts away its own receipt only.
 * Stock that left the balance without a putaway (sold, held) counts against the oldest receipt first. Only the quantity
 * still to put away changes; received quantities stay as posted.
 * `lines` are [{ key, left }] of one balance, oldest receipt first, `left` being received minus put away. Returns key -> Decimal.
 */
export function shareStaging(lines, available) {
  const total = lines.reduce((sum, line) => sum.plus(line.left), exact(0));
  let gone = total.minus(available);
  return new Map(
    lines.map(({ key, left }) => {
      const taken = !gone.gt(0) ? exact(0) : gone.lt(left) ? gone : left;
      gone = gone.minus(taken);
      return [key, left.minus(taken)];
    }),
  );
}

/** Lines of other open putaway tasks that share these staging balances: [{ balanceId, postedAt, postingId, key, left }]. */
async function siblingLines(balanceIds, receipt, session) {
  const postings = await StockTransaction.find({
    sourceType: "goods_receipts",
    sourceId: { $ne: receipt._id },
    "movements.toBalanceId": { $in: balanceIds },
  })
    .select("sourceId recordedAt")
    .session(session ?? null)
    .lean();
  if (!postings.length) return [];
  const requirements = await InternalTransferRequirement.find({
    "header.sourceDocumentId": { $in: postings.map((row) => row.sourceId) },
    "header.taskKind": "PUTAWAY",
    workflowStatus: "OPEN",
  })
    .select("header.sourceDocumentId")
    .session(session ?? null)
    .lean();
  const lines = [];
  // Sequential: a transaction session runs one operation at a time.
  for (const requirement of requirements) {
    const id = requirement.header.sourceDocumentId;
    const other = await GoodsReceipt.findById(id)
      .session(session ?? null)
      .lean();
    const task = await TransferOrder.findOne({
      "header.requirementId": requirement._id,
      "header.taskKind": "PUTAWAY",
      workflowStatus: { $in: ["OPEN", "PARTIAL"] },
    })
      .session(session ?? null)
      .lean();
    if (!other || !task) continue;
    const balances = await stagingBalanceIds(other, session);
    const posting = postings.find((row) => same(row.sourceId, id));
    const progress = putawayProgress(
      task,
      other,
      await taskPostings(task._id, session),
    );
    for (const row of progress)
      lines.push({
        balanceId: String(balances.get(row.receiptLineId)),
        postedAt: posting.recordedAt,
        postingId: String(posting._id),
        key: row.receiptLineId,
        left: exact(row.remainingQtyBase),
      });
  }
  return lines;
}

/** Receipt line id -> what this task may still take from staging, given the `available` quantity of each balance. */
async function ownShares(
  receipt,
  rows,
  balances,
  available,
  session,
  moved = new Map(),
) {
  const ids = [
    ...new Set(
      [...balances.values()].filter(Boolean).map((row) => String(row._id)),
    ),
  ];
  if (!ids.length) return new Map();
  const posting = receipt.stockTransactionId
    ? await StockTransaction.findById(receipt.stockTransactionId)
        .select("recordedAt")
        .session(session ?? null)
        .lean()
    : null;
  const lines = [
    ...rows
      .filter((row) => balances.get(row.receiptLineId))
      .map((row) => ({
        balanceId: String(balances.get(row.receiptLineId)._id),
        postedAt: posting?.recordedAt,
        postingId: String(posting?._id ?? ""),
        key: row.receiptLineId,
        left: exact(row.remainingQtyBase).minus(
          moved.get(row.receiptLineId) ?? exact(0),
        ),
      })),
    ...(await siblingLines(ids, receipt, session)),
  ].sort(
    (x, y) =>
      (x.postedAt?.getTime() ?? 0) - (y.postedAt?.getTime() ?? 0) ||
      (x.postingId < y.postingId ? -1 : x.postingId > y.postingId ? 1 : 0),
  );
  return new Map(
    ids.flatMap((id) => [
      ...shareStaging(
        lines.filter((line) => line.balanceId === id),
        available(id),
      ),
    ]),
  );
}

/**
 * putawayProgress() with remainingQtyBase reduced to this receipt's share of the free staging quantity (stock held or
 * issued for a sale is not put away). leftStagingQtyBase is the part of the ledger remainder no longer available there.
 */
export async function stagingProgress(task, receipt, postings, session) {
  const balances = await stagingBalances(receipt, session);
  const rows = putawayProgress(task, receipt, postings);
  const quantities = await stockQuantities(
    [...new Set(balances.values())].filter(Boolean),
    session ?? null,
    { excludeTaskId: task._id },
  );
  const shares = await ownShares(
    receipt,
    rows,
    balances,
    (id) => quantities.get(id).free,
    session,
  );
  return rows.map((row) => {
    const ledger = exact(row.remainingQtyBase);
    const remaining = ledger.gt(0)
      ? (shares.get(row.receiptLineId) ?? exact(0))
      : ledger;
    return {
      ...row,
      remainingQtyBase: remaining.toFixed(),
      leftStagingQtyBase: ledger.minus(remaining).toFixed(),
    };
  });
}

/**
 * True when nothing of this receipt is physically left in staging: every good line is put away or was issued.
 * Stock only held for a sale is still there. Pass moved quantities of the current confirmation.
 */
export async function putawayFinished(
  task,
  receipt,
  postings,
  session,
  moved = new Map(),
) {
  const balances = await stagingBalances(receipt, session);
  const rows = putawayProgress(task, receipt, postings);
  const onHand = new Map(
    [...balances.values()]
      .filter(Boolean)
      .map((row) => [String(row._id), exact(String(row.quantityBase))]),
  );
  const shares = await ownShares(
    receipt,
    rows,
    balances,
    (id) => onHand.get(id),
    session,
    moved,
  );
  return rows.every((row) => !shares.get(row.receiptLineId)?.gt(0));
}

/**
 * After stock left these staging balances (sales goods issue or putaway): closes the open putaway tasks whose receipt has
 * nothing left there. Destination reservations are released (TASK_FINISHED).
 */
export async function closeDrainedPutaways(balanceIds, actor, session) {
  const ids = [...new Set(balanceIds.map(String))];
  if (!ids.length) return;
  const receiptIds = await StockTransaction.distinct("sourceId", {
    sourceType: "goods_receipts",
    "movements.toBalanceId": { $in: ids },
  }).session(session);
  if (!receiptIds.length) return;
  const requirements = await InternalTransferRequirement.find({
    "header.sourceDocumentId": { $in: receiptIds },
    "header.taskKind": "PUTAWAY",
    workflowStatus: "OPEN",
  }).session(session);
  for (const requirement of requirements) {
    const task = await TransferOrder.findOne({
      "header.requirementId": requirement._id,
      "header.taskKind": "PUTAWAY",
      workflowStatus: { $in: ["OPEN", "PARTIAL"] },
    }).session(session);
    const receipt =
      task &&
      (await GoodsReceipt.findById(requirement.header.sourceDocumentId).session(
        session,
      ));
    if (
      !receipt ||
      !(await putawayFinished(
        task,
        receipt,
        await taskPostings(task._id, session),
        session,
      ))
    )
      continue;
    const now = new Date();
    consumeDestinationReservations(task, [], { complete: true, now });
    task.workflowStatus = "CONFIRMED";
    task.header.confirmedAt = now;
    task.note = "Đóng tự động: phần hàng còn ở ô tập kết đã được xuất bán.";
    task.updatedBy = actor._id;
    requirement.workflowStatus = "COMPLETED";
    await saveVersion(requirement, requirement.version, session);
    await saveVersion(task, task.version, session);
  }
}
