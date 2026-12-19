import {
  StockReversal,
  InternalTransferRequirement,
  StockTransaction,
  TransferOrder,
  StocktakeCount,
  DefectReport,
  models,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  requirePermission,
  requireWarehouseAccess,
} from "../../shared/utils/access.js";
import { validationError, notFoundError } from "../../shared/utils/ApiError.js";
import {
  command,
  checkVersion,
  saveVersion,
  same,
} from "../../shared/utils/document-command.js";
import { dto } from "../../shared/utils/persistence.js";
import { copyItem } from "../../shared/utils/document-copy.js";
import {
  guardLocations,
  sourceContext,
  splitPortions,
  beginStock,
  freeQuantity,
  verifyCapacity,
} from "../../shared/utils/stock.js";
import {
  purchaseOrderQuantities,
  receivingStatus,
} from "../purchase-orders/purchase-order.service.js";
import {
  findPurchase,
  newDocument,
  evidenceFor,
} from "../../shared/utils/purchase-core.js";
import {
  restoredCustodyPortions,
  transferCustodyStock,
} from "../custody/custody-stock.js";

export async function checkDependentDocuments(
  receipt,
  custody,
  session,
  pendingRequirement,
) {
  for (const [collection, Model] of models) {
    if (
      !Model.schema.path("items") ||
      collection === "stock_reversals" ||
      (custody && collection === "goods_inspections")
    )
      continue;
    const dependent = await Model.findOne({
      ...(pendingRequirement &&
        collection === "internal_transfer_requirements" && {
          _id: { $ne: pendingRequirement._id },
        }),
      workflowStatus: { $nin: ["CANCELLED", "REJECTED", "REVERSED"] },
      $or: [
        { "sources.documentId": receipt._id },
        { "items.sources.documentId": receipt._id },
      ],
    })
      .select("documentKind documentNo workflowStatus")
      .session(session);
    if (!dependent) continue;
    if (
      custody &&
      collection === "goods_receipts" &&
      dependent.documentKind === "PURCHASE"
    ) {
      const action = dependent.workflowStatus === "DRAFT" ? "Hủy" : "Đảo";
      throw validationError(
        `${action} phiếu nhập ${dependent.documentNo} trước`,
      );
    }
    throw validationError(
      `Có chứng từ phụ thuộc trong ${collection}: ${dependent.documentNo} (${dependent.workflowStatus})`,
    );
  }
}

export async function eligible(receipt, actor, session) {
  if (receipt.workflowStatus !== "POSTED")
    throw validationError("Phiếu chưa ghi hoặc đã đảo");
  const custody = receipt.documentKind === "CUSTODY_RECEIPT";
  if (custody && receipt.header.ownerType !== "SUPPLIER")
    throw validationError("Chỉ đảo phiếu giữ hộ nhà cung cấp");
  const original = await StockTransaction.findById(
    receipt.stockTransactionId,
  ).session(session);
  if (
    !original?.movements.length ||
    original.reversedTransactionId ||
    (await StockTransaction.exists({
      reversedTransactionId: original._id,
    }).session(session))
  ) {
    throw validationError("Giao dịch gốc không đủ điều kiện đảo");
  }
  if (custody) await checkDependentDocuments(receipt, custody, session);

  const locations = [],
    balances = new Map(),
    portionIds = new Map();
  let restored;
  // Simulate deductions in the same order as posting, including shared balances.
  for (const move of [...original.movements].reverse()) {
    const item = receipt.items.id(move.sourceLineId);
    if (
      !item ||
      (move.fromBalanceId && (custody || !item.custodyBalanceId)) ||
      !move.toBalanceId
    ) {
      throw validationError("Giao dịch không phải nhập mua thuần");
    }
    const balanceId = String(move.toBalanceId);
    let state = balances.get(balanceId);
    if (!state) {
      const { balance, location } = await sourceContext(
        move.toBalanceId,
        session,
      );
      if (!location || !same(location.warehouseId, receipt.header.warehouseId))
        throw validationError("Sai phạm vi nguồn nhập");
      if (
        await TransferOrder.exists({
          workflowStatus: { $in: ["DRAFT", "OPEN", "PARTIAL"] },
          "items.details.sourceBalanceId": move.toBalanceId,
        }).session(session)
      )
        throw validationError("Đã lập lệnh sử dụng nguồn tồn");
      if (
        await StocktakeCount.exists({
          locationId: location._id,
          recordedAt: { $gte: original.recordedAt },
        }).session(session)
      )
        throw validationError("Nguồn đã được kiểm kê sau nhập");
      if (
        await DefectReport.exists({
          holds: {
            $elemMatch: {
              status: "ACTIVE",
              "allocations.balanceId": move.toBalanceId,
            },
          },
        }).session(session)
      )
        throw validationError("Tồn đang bị chặn");
      state = {
        location,
        portions: balance.packagingPortions,
        free: await freeQuantity(balance, session),
        required: exact("0"),
      };
      balances.set(balanceId, state);
      locations.push(location._id);
    }

    const amount = exact(move.quantityBase);
    let ids = new Set((move.packagingPortionIds ?? []).map(String));
    // shortcut: historical movements without portion IDs use the full balance until there is a reliable backfill.
    let chosen = ids.size
      ? state.portions.filter((portion) => ids.has(String(portion._id)))
      : state.portions;
    const quantity = (portions) =>
      portions.reduce(
        (sum, portion) => sum.plus(String(portion.quantityBase)),
        exact("0"),
      );
    if (custody && chosen.length && ids.size && quantity(chosen).lt(amount)) {
      restored ??= await restoredCustodyPortions(receipt, session);
      ids = new Set([
        ...ids,
        ...(restored.get(String(move.sourceLineId)) ?? []),
      ]);
      chosen = state.portions.filter((portion) => ids.has(String(portion._id)));
    }
    let kept;
    try {
      if (ids.size && !quantity(chosen).eq(amount))
        throw validationError("Lượng theo quy cách gốc đã thay đổi");
      ({ kept } = splitPortions(chosen, amount, actor._id));
    } catch (error) {
      if (!ids.size || error.statusCode !== 400) throw error;
      throw validationError(
        `Hàng của phiếu đã bị chuyển, xuất hoặc mở hộp tại vị trí ${state.location.code}`,
      );
    }
    state.required = state.required.plus(amount);
    if (state.required.gt(state.free))
      throw validationError(
        `Hàng đang được giữ chỗ hoặc chờ chuyển, chỉ còn khả dụng ${state.free.toFixed()}`,
      );
    state.portions = ids.size
      ? [
          ...state.portions.filter((portion) => !ids.has(String(portion._id))),
          ...kept,
        ]
      : kept;
    portionIds.set(String(move._id), [...ids]);
  }
  const requirement =
    !custody &&
    (await InternalTransferRequirement.findOne({
      "header.sourceDocumentId": receipt._id,
      "header.taskKind": "PUTAWAY",
      workflowStatus: "OPEN",
      "items.0": { $exists: false },
    }).session(session));
  const pendingTask =
    requirement &&
    (await TransferOrder.findOne({
      "header.requirementId": requirement._id,
      "header.taskKind": "PUTAWAY",
      workflowStatus: "OPEN",
      "items.0": { $exists: false },
    }).session(session));
  if (!custody)
    await checkDependentDocuments(
      receipt,
      custody,
      session,
      pendingTask && requirement,
    );
  return { original, locations, portionIds, requirement, pendingTask };
}

export async function reversalPreflight(user, id, kind = "GR_PURCHASE") {
  requirePermission(user, "goods_receipt_inspection:reverse");
  requirePermission(user, "goods_receipt_inspection:post");
  const receipt = await findPurchase(id, user, null, { kind });
  try {
    await eligible(receipt, user);
    return { eligible: true, receiptVersion: receipt.version };
  } catch (error) {
    if (error.statusCode !== 400) throw error;
    return {
      eligible: false,
      reason: error.message,
      receiptVersion: receipt.version,
    };
  }
}

async function replayReversal(id, user, session) {
  const document = await StockReversal.findById(id).session(session);
  if (!document) throw notFoundError();
  for (const warehouseId of document.header.warehouseIds)
    requireWarehouseAccess(user, warehouseId);
  return document;
}

export async function getReversal(user, id) {
  requirePermission(user, "goods_receipt_inspection:read");
  return dto(await replayReversal(id, user));
}

export function reverseReceipt(user, id, input, kind = "GR_PURCHASE") {
  const custody = kind === "CUSTODY_RECEIPT";
  return command(
    user,
    custody ? "REVERSE_CUSTODY_RECEIPT" : "REVERSE_PURCHASE_RECEIPT",
    "goods_receipt_inspection:reverse",
    id,
    input,
    (resultId, actor, session) => {
      requirePermission(actor, "goods_receipt_inspection:post");
      return replayReversal(resultId, actor, session);
    },
    async (session, actor) => {
      requirePermission(actor, "goods_receipt_inspection:post");
      const receipt = await findPurchase(id, actor, session, { kind });
      checkVersion(receipt, input.expectedVersion);
      await evidenceFor(actor, receipt, input.evidenceIds, session);
      const { original, locations, portionIds, requirement, pendingTask } =
        await eligible(receipt, actor, session);
      await guardLocations(locations, session);
      const po = custody
        ? null
        : await findPurchase(receipt.header.purchaseOrderId, actor, session, {
            kind: "PO",
          });
      if (po) checkVersion(po, input.expectedPoVersion);

      const reversal = await newDocument(
        StockReversal,
        "REV",
        actor,
        {
          originalTransactionId: original._id,
          sourceDocument: {
            documentType: receipt.constructor.collection.name,
            documentId: receipt._id,
            revision: receipt.version,
          },
          sourceVersion: receipt.version,
          warehouseIds: [receipt.header.warehouseId],
          requestedBy: actor._id,
          requestedAt: new Date(),
          reason: input.reason,
        },
        original.movements.map((move, index) =>
          copyItem(receipt.items.id(move.sourceLineId), move.quantityBase, {
            lineNo: index + 1,
            sources: [
              {
                subjectCollection: "stock_transactions",
                documentId: original._id,
                itemId: move._id,
                linkedQty: String(move.quantityBase),
                relationCode: "REVERSES",
              },
            ],
          }),
        ),
      );
      reversal.evidenceIds = input.evidenceIds ?? [];

      const posting = beginStock(reversal, actor, "REVERSAL", input);
      posting.reversedTransactionId = original._id;
      for (const move of [...original.movements].reverse()) {
        const item = receipt.items.id(move.sourceLineId);
        const reversalItem = reversal.items.find((row) =>
          row.sources.some((ref) => same(ref.itemId, move._id)),
        );
        let target = null;
        if (!custody && item.custodyBalanceId) {
          const ctx = await sourceContext(item.custodyBalanceId, session);
          if (
            ctx.balance.ownerType !== "SUPPLIER" ||
            !same(ctx.balance.ownerId, receipt.header.supplierId)
          ) {
            throw validationError("Sai nguồn chủ hàng");
          }
          target = ctx.balance;
          await guardLocations([ctx.location._id], session);
          locations.push(ctx.location._id);
        }
        await transferCustodyStock(
          move.toBalanceId,
          target,
          {
            ...reversalItem.toObject(),
            qtyBase: String(move.quantityBase),
          },
          posting,
          actor,
          session,
          portionIds.get(String(move._id)),
        );
      }
      await verifyCapacity(locations, session);
      await posting.save({ session });
      if (pendingTask) {
        for (const document of [pendingTask, requirement]) {
          document.workflowStatus = "CANCELLED";
          document.cancelReason = input.reason;
          document.cancelledAt = new Date();
          document.cancelledBy = actor._id;
          await saveVersion(document, document.version, session);
        }
      }
      receipt.workflowStatus = "REVERSED";
      await saveVersion(receipt, receipt.version, session);
      if (po) {
        // CLOSED POs keep their approved cancellation of the unreceived remainder.
        // The Accountant reopens it with POST /purchase-orders/:id/reopen (user decision 23/11/2026).
        if (po.workflowStatus !== "CLOSED")
          po.workflowStatus = receivingStatus(
            await purchaseOrderQuantities(po, session),
          );
        await saveVersion(po, po.version, session);
      }
      reversal.workflowStatus = "POSTED";
      reversal.stockTransactionId = posting._id;
      reversal.postedBy = actor._id;
      reversal.postedAt = new Date();
      await reversal.save({ session });
      return {
        document: reversal,
        stockTransactionId: posting._id,
        reason: input.reason,
      };
    },
  );
}
