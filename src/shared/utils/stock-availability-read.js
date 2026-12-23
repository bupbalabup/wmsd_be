import {
  StockReservation,
  TransferOrder,
  StockTransaction,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { remainingReservation } from "./stock.js";

// Read-side selection aid only. Stock commands still recheck in their transaction.
export async function stockQuantities(
  balances,
  session,
  { salesSupply = false, excludeTaskId } = {},
) {
  if (!balances.length) return new Map();
  const ids = balances.map((row) => row._id);
  // For sales supply, exclude putaway tasks because they only move stock within the warehouse.
  // Sales can also use eligible staging stock; the caller selects which locations to include.
  const reads = [
    () =>
      StockReservation.find({ balanceId: { $in: ids } })
        .select(
          "balanceId reservedQty consumedQty releasedQty movedQty executionRef demandRef",
        )
        .session(session)
        .lean(),
    () =>
      TransferOrder.find({
        workflowStatus: { $in: ["OPEN", "DRAFT", "PARTIAL"] },
        "items.details.sourceBalanceId": { $in: ids },
        ...(excludeTaskId && { _id: { $ne: excludeTaskId } }),
        ...(salesSupply && { "header.taskKind": { $in: ["PICK", null] } }),
      })
        .select("items._id items.qtyBase items.details.sourceBalanceId")
        .session(session)
        .lean(),
  ];
  // A MongoDB transaction does not support parallel operations on one session.
  const [reservations, tasks] = session
    ? [await reads[0](), await reads[1]()]
    : await Promise.all(reads.map((read) => read()));
  const transactions = tasks.length
    ? await StockTransaction.find({
        sourceType: "transfer_orders",
        sourceId: { $in: tasks.map((row) => row._id) },
      })
        .select(
          "sourceId movements.sourceLineId movements.fromBalanceId movements.quantityBase",
        )
        .session(session)
        .lean()
    : [];
  const actual = new Map(),
    pending = new Map(),
    taskIds = new Map(),
    reserved = new Map(),
    covered = new Map(),
    salesHolds = new Map();
  const add = (map, key, value) =>
    map.set(key, (map.get(key) ?? exact("0")).plus(value));
  const key = (task, line, balance) =>
    JSON.stringify([String(task), String(line), String(balance)]);
  for (const transaction of transactions)
    for (const movement of transaction.movements)
      add(
        actual,
        key(
          transaction.sourceId,
          movement.sourceLineId,
          movement.fromBalanceId,
        ),
        String(movement.quantityBase),
      );
  for (const task of tasks)
    for (const item of task.items) {
      const balance = String(item.details?.sourceBalanceId);
      add(
        pending,
        balance,
        exact(item.qtyBase).minus(
          actual.get(key(task._id, item._id, balance)) ?? "0",
        ),
      );
      if (!taskIds.has(balance)) taskIds.set(balance, new Set());
      taskIds.get(balance).add(String(task._id));
    }
  for (const reservation of reservations) {
    const balance = String(reservation.balanceId),
      amount = remainingReservation(reservation);
    add(reserved, balance, amount);
    if (
      salesSupply &&
      reservation.demandRef?.documentType === "customer_requests" &&
      amount.gt(0)
    ) {
      if (!salesHolds.has(balance)) salesHolds.set(balance, new Map());
      add(
        salesHolds.get(balance),
        String(reservation.demandRef.documentId),
        amount,
      );
    }
    if (
      reservation.executionRef?.documentType === "transfer_orders" &&
      taskIds.get(balance)?.has(String(reservation.executionRef.documentId))
    )
      add(covered, balance, amount);
  }
  return new Map(
    balances.map((balance) => {
      const id = String(balance._id),
        uncovered = (pending.get(id) ?? exact("0")).minus(
          covered.get(id) ?? "0",
        );
      const reservedQty = reserved.get(id) ?? exact("0"),
        pendingQty = uncovered.gt(0) ? uncovered : exact("0");
      return [
        id,
        {
          reserved: reservedQty,
          pending: pendingQty,
          salesHolds: salesHolds.get(id),
          free: exact(balance.quantityBase)
            .minus(reservedQty)
            .minus(pendingQty),
        },
      ];
    }),
  );
}

// Bản rút gọn chỉ dùng cho luồng đọc không có transaction (không nhận session); khác với freeQuantities(balances, session) trong stock.js.
export async function freeQuantities(balances) {
  return new Map(
    [...(await stockQuantities(balances))].map(([id, quantities]) => [
      id,
      quantities.free,
    ]),
  );
}
