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
 * putawayProgress() with remainingQtyBase capped at the free quantity still on the line's staging balance (stock held or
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
  const result = [];
  for (const row of rows) {
    const ledger = exact(row.remainingQtyBase),
      balance = balances.get(row.receiptLineId);
    const free = balance ? quantities.get(String(balance._id)).free : exact(0);
    const capped = !ledger.gt(0)
      ? ledger
      : free.gt(0)
        ? free.lt(ledger)
          ? free
          : ledger
        : exact(0);
    result.push({
      ...row,
      remainingQtyBase: capped.toFixed(),
      leftStagingQtyBase: (ledger.gt(capped)
        ? ledger.minus(capped)
        : exact(0)
      ).toFixed(),
    });
  }
  return result;
}

/** True when every good line is put away or its staging balance holds nothing more (sold out). Pass moved quantities of the current confirmation. */
export async function putawayFinished(
  task,
  receipt,
  postings,
  session,
  moved = new Map(),
) {
  const balances = await stagingBalances(receipt, session);
  return putawayProgress(task, receipt, postings).every((row) => {
    const left = exact(row.remainingQtyBase).minus(
      moved.get(row.receiptLineId) ?? exact(0),
    );
    const balance = balances.get(row.receiptLineId);
    return (
      !left.gt(0) || !balance || !exact(String(balance.quantityBase)).gt(0)
    );
  });
}

/**
 * After a sales goods issue took stock from staging balances: closes the open putaway tasks whose receipt has nothing
 * left in staging. Destination reservations are released (TASK_FINISHED).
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
