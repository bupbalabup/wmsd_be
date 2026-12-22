import { notifyStockLoss } from "../../shared/utils/sales-commitment-notifications.js";
import { registerWarehouseWork } from '../../shared/utils/warehouse-work.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { OtherGoodsReceipt, ApprovalHistory, WarehouseLocation } from "../../models/runtime.js";
import { currentRole } from "../../shared/utils/userRole.js";
import {
  requireWarehouseAccess,
  requirePermission,
} from "../../shared/utils/access.js";
import {
  forbiddenError,
  notFoundError,
  validationError,
} from "../../shared/utils/ApiError.js";
import {
  command as runCommand,
  checkVersion,
  saveVersion,
  newId,
  hash,
  same,
} from "../../shared/utils/document-command.js";
import { makeItem } from "../../shared/utils/document-items.js";
import {
  beginStock,
  guardLocations,
  locationAt,
  balanceAt,
  receiveStock,
  verifyCapacity,
  defaultStagingLocation,
  INBOUND_LOCATION_TYPES,
} from "../../shared/utils/stock.js";
import { transferCustodyStock } from "../custody/custody-stock.js";
import { eligible } from "../stock-reversals/stock-reversal.service.js";
import { automaticPutaway } from "../putaway/index.js";
import { evidenceFor } from "../../shared/utils/purchase-core.js";

import { draftAt, receiptChanges, receiptHistory } from "./other-receipt-history.js";

// Bọc runCommand cho phiếu nhập khác (OTHER) để tự động chụp snapshot phiên bản vào auditChanges trong cùng transaction.
function command(user, code, permission, id, input, authorizeReplay, work) {
  return runCommand(user, code, permission, id, input, authorizeReplay, async (session, actor) => {
    const result = await work(session, actor);
    return { ...result, auditChanges: receiptChanges(result.document, result.restoredFrom) };
  });
}

// Chặn thao tác nếu tài khoản hiện tại không phải vai trò OWNER.
const owner = (actor) => {
  if (currentRole(actor)?.code !== "OWNER") throw forbiddenError();
};
// Tải phiếu nhập khác (OTHER) theo id và bắt buộc người thao tác có quyền truy cập kho của phiếu.
async function scoped(id, actor, session) {
  const doc = await OtherGoodsReceipt.findById(id).session(session);
  if (!doc) throw notFoundError();
  requireWarehouseAccess(actor, doc.header.warehouseId);
  return doc;
}
// Callback kiểm tra lại quyền kho của phiếu OTHER khi gửi trùng operationKey (replay idempotent).
const replay = (id, actor, session) => scoped(id, actor, session);

async function defaultQuarantineLocation(warehouseId, session) {
  const quarantine = await WarehouseLocation.findOne({
    warehouseId,
    locationType: 'QUARANTINE',
    isActive: true,
  }).sort({ code: 1, _id: 1 }).select('_id').session(session);
  if (!quarantine) throw validationError('Kho chưa có khu cách ly đang hoạt động');
  return quarantine;
}

async function buildLines(receipt, lines, session, { restoring = false } = {}) {
  const items = [];
  const existing = restoring ? [...lines] : [...receipt.items];
  let stagingLocation;
  let quarantineLocation;
  for (const [index, line] of lines.entries()) {
    const targetLocation = line.qualityCode === 'GOOD'
      ? (stagingLocation ??= await defaultStagingLocation(receipt.header.warehouseId, session))
      : (quarantineLocation ??= await defaultQuarantineLocation(receipt.header.warehouseId, session));
    const previousIndex = existing.findIndex(row => same(row.productId, line.productId) && same(row.lotId, line.lotId));
    const previous = previousIndex < 0 ? undefined : existing.splice(previousIndex, 1)[0];
    const item = await makeItem(line, index + 1, session, { previous });
    items.push({
      ...item, _id: previous?._id ?? newId(), lineNo: index + 1, lineKind: 'STANDARD',
      destinationLocationId: targetLocation._id, qualityCode: line.qualityCode,
      ...(previous && { note: previous.note, evidenceIds: previous.evidenceIds }),
    });
  }
  return items;
}

export function createOtherReceipt(user, input) {
  return command(
    user,
    "CREATE_OTHER_RECEIPT",
    "goods_receipt_other:create",
    null,
    input,
    replay,
    async (session, actor) => {
      requireWarehouseAccess(actor, input.warehouseId);
      await registerWarehouseWork([actor._id], session);
      if (!input.lines?.length) throw validationError("Phiếu phải có dòng hàng");
      const receipt = new OtherGoodsReceipt({
        ...await nextDocumentFields(OtherGoodsReceipt,'OTHER',input.warehouseId,session),
        workflowStatus: "DRAFT",
        version: 1,
        createdBy: actor._id,
        occurredAt: new Date(),
        note: input.note,
        header: {
          warehouseId: input.warehouseId,
          reason: input.reason,
        },
        items: [],
      });
      receipt.items = await buildLines(receipt, input.lines, session);
      await receipt.save({ session });
      return { document: receipt };
    },
  );
}

export function updateOtherReceipt(user, id, input) {
  return command(user, 'UPDATE_OTHER_RECEIPT', 'goods_receipt_other:create', id, input, replay, async (session, actor) => {
    const doc = await scoped(id, actor, session);
    checkVersion(doc, input.expectedVersion);
    if (doc.workflowStatus !== 'DRAFT') throw validationError('Phiếu không còn nháp');
    doc.header.reason = input.reason;
    if (input.note !== undefined) doc.note = input.note;
    doc.items = await buildLines(doc, input.lines, session);
    doc.updatedBy = actor._id;
    return { document: await saveVersion(doc, input.expectedVersion, session), versionBefore: input.expectedVersion };
  });
}

export async function getOtherHistory(user, id, query) {
  requirePermission(user, 'goods_receipt_other:read');
  return receiptHistory(await scoped(id, user), query);
}

export function restoreOtherDraft(user, id, input) {
  return command(user, 'RESTORE_OTHER_RECEIPT', 'goods_receipt_other:create', id, input, replay, async (session, actor) => {
    requirePermission(actor, 'goods_receipt_other:read');
    const doc = await scoped(id, actor, session);
    checkVersion(doc, input.expectedVersion);
    if (doc.workflowStatus !== 'DRAFT') throw validationError('Chỉ khôi phục khi phiếu còn nháp');
    const saved = await draftAt(doc, input.sourceVersion, session);
    doc.header.reason = saved.reason;
    doc.note = saved.note;
    doc.items = await buildLines(doc, saved.items, session, { restoring: true });
    doc.updatedBy = actor._id;
    return {
      document: await saveVersion(doc, input.expectedVersion, session),
      versionBefore: input.expectedVersion,
      restoredFrom: input.sourceVersion,
    };
  });
}

export function submitOtherReceipt(user, id, input) {
  return command(
    user,
    "SUBMIT_OTHER_RECEIPT",
    "goods_receipt_other:create",
    id,
    input,
    replay,
    async (session, actor) => {
      const doc = await scoped(id, actor, session);
      checkVersion(doc, input.expectedVersion);
      if (doc.workflowStatus !== "DRAFT")
        throw validationError("Phiếu không còn nháp");
      await evidenceFor(actor, doc, doc.evidenceIds, session);
      doc.workflowStatus = "PENDING_APPROVAL";
      return {
        document: await saveVersion(doc, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
      };
    },
  );
}

export function approveOtherReceipt(user, id, input) {
  return command(
    user,
    "APPROVE_OTHER_RECEIPT",
    "goods_receipt_other:approve",
    id,
    input,
    replay,
    async (session, actor) => {
      owner(actor);
      const doc = await scoped(id, actor, session);
      checkVersion(doc, input.expectedVersion);
      if (
        doc.workflowStatus !== "PENDING_APPROVAL" ||
        same(doc.createdBy, actor._id)
      )
        throw validationError("Phiếu không còn chờ duyệt hoặc tự duyệt");
      const decision = await new ApprovalHistory({
        decisionKey: hash({
          id,
          version: doc.version,
          key: input.operationKey,
        }),
        subjectType: "goods_receipts",
        subjectId: doc._id,
        subjectRevision: doc.version,
        decisionScope: "OTHER_RECEIPT",
        reviewedContent: doc.toObject(),
        decision: input.decision,
        reason: input.reason,
        requestedBy: doc.createdBy,
        decidedBy: actor._id,
        decidedAt: new Date(),
        recordedAt: new Date(),
        itemDecisions: doc.items.map((item) => ({
          itemId: item._id,
          approvedQtyBase: item.qtyBase,
          outcome: input.decision,
        })),
        authoritySnapshot: {
          roleCode: "OWNER",
          permissionCode: "goods_receipt_other:approve",
          warehouseIds: actor.warehouseIds,
        },
        evidenceIds: doc.evidenceIds,
      }).save({ session });
      doc.workflowStatus = input.decision === "APPROVE" ? "APPROVED" : "DRAFT";
      if (input.decision === "APPROVE") {
        doc.approvedVersion = doc.version + 1;
        doc.approvalDecisionId = decision._id;
      }
      return {
        document: await saveVersion(doc, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        decisionId: decision._id,
        reason: input.reason,
      };
    },
  );
}

export function postOtherReceipt(user, id, input) {
  return command(
    user,
    "POST_OTHER_RECEIPT",
    "goods_receipt_other:post",
    id,
    input,
    replay,
    async (session, actor) => {
      const doc = await scoped(id, actor, session);
      checkVersion(doc, input.expectedVersion);
      if (
        doc.workflowStatus !== "APPROVED" ||
        doc.approvedVersion !== doc.version
      )
        throw validationError(
          "Nội dung ghi tồn chưa được duyệt đúng phiên bản",
        );
      await evidenceFor(actor, doc, doc.evidenceIds, session);
      const locations = doc.items.map((item) => item.destinationLocationId);
      await guardLocations(locations, session);
      const posting = beginStock(doc, actor, "OTHER_RECEIPT", input);
      for (const item of doc.items) {
        await locationAt(
          item.destinationLocationId,
          doc.header.warehouseId,
          item.qualityCode === "GOOD"
            ? [...INBOUND_LOCATION_TYPES, "STORAGE"]
            : ["QUARANTINE"],
          session,
        );
        const target = await balanceAt(
          { type: "LOCATION", locationId: item.destinationLocationId },
          { batchId: item.lotId, ownerType: "STORE", ownerId: null },
          item.qualityCode,
          session,
        );
        const portions = input.packaging?.find((row) =>
          same(row.lineId, item._id),
        )?.portions;
        await receiveStock(target, item, portions, posting, actor, session);
      }
      await verifyCapacity(locations, session);
      await posting.save({ session });
      doc.workflowStatus = "POSTED";
      doc.stockTransactionId = posting._id;
      doc.postedBy = actor._id;
      doc.postedAt = new Date();
      const saved = await saveVersion(doc, input.expectedVersion, session);
      const putaway = await automaticPutaway(saved, actor, session);
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        stockTransactionId: posting._id,
        resultRefs: putaway?.task
          ? [{ documentType: "transfer_orders", documentId: putaway.task._id, revision: putaway.task.version }]
          : [],
      };
    },
  );
}

export function reverseOtherReceipt(user, id, input) {
  return command(
    user,
    "REVERSE_OTHER_RECEIPT",
    "goods_receipt_other:reverse",
    id,
    input,
    replay,
    async (session, actor) => {
      const doc = await scoped(id, actor, session);
      checkVersion(doc, input.expectedVersion);
      await evidenceFor(actor, doc, input.evidenceIds, session);
      const { original, locations, requirement, pendingTask } = await eligible(doc, actor, session);
      await guardLocations(locations, session);
      const posting = beginStock(doc, actor, "OTHER_REVERSAL", input);
      posting.reversedTransactionId = original._id;
      for (const move of [...original.movements].reverse()) {
        const item = doc.items.id(move.sourceLineId);
        await transferCustodyStock(
          move.toBalanceId,
          null,
          { ...item.toObject(), qtyBase: String(move.quantityBase) },
          posting,
          actor,
          session,
          move.packagingPortionIds,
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
      doc.workflowStatus = "REVERSED";
      doc.note = [doc.note, `Bỏ ghi: ${input.reason}`]
        .filter(Boolean)
        .join("\n");
      if (input.evidenceIds?.length) doc.evidenceIds.addToSet(...input.evidenceIds);
      await notifyStockLoss(posting, `Đảo phiếu nhập ${doc.documentNo}`, session);
      return {
        document: await saveVersion(doc, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        stockTransactionId: posting._id,
        reason: input.reason,
      };
    },
  );
}

export function cancelOtherReceipt(user, id, input) {
  return command(
    user,
    "CANCEL_OTHER_RECEIPT",
    "goods_receipt_other:create",
    id,
    input,
    replay,
    async (session, actor) => {
      const doc = await scoped(id, actor, session);
      checkVersion(doc, input.expectedVersion);
      if (doc.workflowStatus !== "DRAFT")
        throw validationError("Chỉ hủy phiếu nháp");
      doc.workflowStatus = "CANCELLED";
      doc.cancelledBy = actor._id;
      doc.cancelledAt = new Date();
      doc.cancelReason = input.reason;
      return {
        document: await saveVersion(doc, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        reason: input.reason,
      };
    },
  );
}

export async function otherReversalPreflight(user, id) {
  requirePermission(user, "goods_receipt_other:read");
  requirePermission(user, "goods_receipt_other:reverse");
  const doc = await scoped(id, user);
  try {
    await eligible(doc, user);
    return { eligible: true, receiptVersion: doc.version };
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) throw error;
    return {
      eligible: false,
      reason: error.message,
      receiptVersion: doc.version,
    };
  }
}
