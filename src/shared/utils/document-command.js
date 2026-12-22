import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { OperationRecord, SystemEvent, User } from "../../models/runtime.js";
import { transaction, serialize } from "./persistence.js";
import { requirePermission, requireWarehouseAccess } from "./access.js";
import {
  operationConflict,
  versionConflict,
  notFoundError,
} from "./ApiError.js";
import { appendAudit } from "./audit.js";
import { withAuditActor } from "./audit-actor-context.js";
import { NOTIFICATION_RULE_EVENT_TYPES } from "../../modules/notifications/event-types.js";

// So sánh hai ID theo chuỗi an toàn với null/undefined (dùng được cho cả ObjectId lẫn mã chứng từ string).
export const same = (left, right) =>
  left != null && right != null && String(left) === String(right);
export const newId = () => new mongoose.Types.ObjectId();
// Băm SHA-256 dữ liệu JSON đã serialize để tạo khóa chống trùng (operationKey, requestHash).
export const hash = (value) =>
  createHash("sha256")
    .update(JSON.stringify(serialize(value)))
    .digest("hex");
export function checkVersion(document, expectedVersion) {
  if (document.version !== expectedVersion)
    throw versionConflict(
      "Chứng từ đã thay đổi, hãy tải lại",
      document.version,
    );
}
// Tải chứng từ theo id trong session và kiểm tra quyền truy cập kho nếu chứng từ có header.warehouseId.
export async function scopedDocument(Model, id, user, session) {
  const document = await Model.findById(id).session(session);
  if (!document) throw notFoundError();
  if (document.header?.warehouseId)
    requireWarehouseAccess(user, document.header.warehouseId);
  return document;
}

export async function saveVersion(document, previousVersion, session) {
  document.version = previousVersion + 1;
  await document.validate();
  // Use the complete validated record so nested array/discriminator validators run.
  const plain = document.toObject();
  delete plain._id;
  const updated = await document.constructor.findOneAndUpdate(
    { _id: document._id, version: previousVersion },
    { $set: plain },
    { session, returnDocument: "after" },
  );
  if (!updated) throw versionConflict("Chứng từ đã thay đổi", previousVersion);
  return updated;
}

// Dựng object biên nhận phản hồi của một lệnh ghi (không phải phiếu nhập kho), kèm cờ replayed khi trả lại kết quả cũ.
function receipt(operation, replayed) {
  return {
    id: String(operation.subjectId),
    version: operation.versionAfter,
    workflowStatus: operation.resultCode,
    operationId: String(operation._id),
    ...(operation.decisionId && { decisionId: String(operation.decisionId) }),
    resultRefs: serialize(operation.resultRefs),
    replayed,
  };
}

/**
 * 09/12/2026 (user request, putaway activity history): a refused attempt of these commands is audited too, on the
 * command's target, outside the aborted transaction: result REJECTED for an ApiError below 500, FAILED otherwise,
 * reason = the message the user saw (a fixed text for unexpected errors), changes = what was attempted. Other commands
 * still audit successes only, because several audit_logs readers (document histories, dashboard) do not filter by result.
 */
const REJECTION_AUDITED = new Map([
  ["RESERVE_PUTAWAY_DESTINATIONS", "transfer_orders"],
  ["RELEASE_PUTAWAY_RESERVATION", "transfer_orders"],
  ["CONFIRM_TRANSFER_TASK", "transfer_orders"],
]);
async function auditRejection(user, code, targetId, input, error) {
  const subjectType = REJECTION_AUDITED.get(code);
  if (!subjectType || !targetId || !user?._id) return;
  try {
    const expected =
      Number.isInteger(error?.statusCode) && error.statusCode < 500;
    const attempted = [
      "destinations",
      "reservationId",
      "reasonCode",
      "note",
      "expectedVersion",
    ]
      .filter((field) => input?.[field] !== undefined)
      .map((field) => ({ field, after: serialize(input[field]) }));
    await appendAudit({
      actorId: user._id,
      action: code,
      entityType: subjectType,
      entityId: targetId,
      result: expected ? "REJECTED" : "FAILED",
      details: {
        reason: (expected
          ? String(error.message || "Lệnh bị từ chối")
          : "Lỗi hệ thống khi xử lý lệnh"
        ).slice(0, 2000),
      },
      changes: attempted,
    });
  } catch (auditError) {
    // The user's error is what matters; a failed audit write must not replace it.
    console.warn("rejection audit failed:", auditError?.message);
  }
}

// Khung chạy chuẩn cho mọi lệnh ghi: mở transaction, check quyền, chống gửi trùng qua OperationRecord,
// ghi AuditLog/SystemEvent; nếu trùng operationKey và payload thì kiểm tra quyền lại rồi trả biên nhận cũ.
export async function command(
  user,
  code,
  permission,
  targetId,
  input,
  authorizeReplay,
  work,
) {
  const requestKey =
    input.operationKey ?? input.creationKey ?? input.idempotencyKey;
  if (typeof requestKey !== "string" || !requestKey.trim())
    throw operationConflict("Thiếu mã thao tác");
  const requestHash = hash({
    code,
    targetId: targetId ? String(targetId) : null,
    input,
  });
  const operationKey = hash({ actor: String(user._id), code, requestKey });
  const replay = async (operation, actor, session) => {
    if (operation.requestHash !== requestHash) throw operationConflict();
    await authorizeReplay(operation.subjectId, actor, session, operation);
    return receipt(operation, true);
  };
  for (let attempt = 0; ; attempt++)
    try {
      return await transaction(async (session) => {
        const actor = await User.findById(user._id)
          .populate("roleId")
          .session(session);
        requirePermission(actor, permission);
        return withAuditActor(actor, async () => {
          const prior = await OperationRecord.findOne({ operationKey }).session(
            session,
          );
          if (prior) return replay(prior, actor, session);
          const operationId = newId();
          const {
            document,
            versionBefore = 0,
            statusBefore,
            resultRefs = [],
            stockTransactionId,
            decisionId,
            auditChanges = [],
            reason,
            notify,
            notificationContext,
          } = await work(session, actor, operationId);
          const subjectType = document.constructor.collection.name;
          const operation = await new OperationRecord({
            _id: operationId,
            actorType: "USER",
            actorId: actor._id,
            operationCode: code,
            requestKey,
            requestHash,
            operationKey,
            subjectType,
            subjectId: document._id,
            versionBefore,
            versionAfter: document.version ?? 1,
            statusBefore,
            resultCode: document.workflowStatus ?? document.status,
            completedAt: new Date(),
            resultRefs,
            stockTransactionId,
            decisionId,
          }).save({ session });
          // In-app notices commit with the command and are skipped on replay.
          await notify?.({ document, operation, session });
          await appendAudit({
            actorId: actor._id,
            action: code,
            entityType: subjectType,
            entityId: document._id,
            versionBefore,
            versionAfter: document.version ?? 1,
            operationId: operation._id,
            transactionId: stockTransactionId,
            changes: auditChanges,
            details: { reason },
            warehouseIds: document.header?.warehouseId
              ? [document.header.warehouseId]
              : document.warehouseId
                ? [document.warehouseId]
                : [],
            session,
          });
          if (NOTIFICATION_RULE_EVENT_TYPES.has(code)) {
            await new SystemEvent({
              eventKey: operationKey,
              handlerCode: "BUSINESS_NOTIFICATION",
              eventType: code,
              sourceType: subjectType,
              sourceId: document._id,
              sourceVersion: document.version ?? 1,
              payload: {
                operationId: String(operation._id),
                ...(notificationContext && { notificationContext }),
              },
              payloadVersion: 1,
              status: "PENDING",
              attempts: 0,
              occurredAt: new Date(),
            }).save({ session });
          }
          return receipt(operation, false);
        });
      });
    } catch (error) {
      if (
        error.code === 11000 ||
        error.hasErrorLabel?.("UnknownTransactionCommitResult")
      ) {
        const actor = await User.findById(user._id).populate("roleId");
        requirePermission(actor, permission);
        const prior = await OperationRecord.findOne({ operationKey });
        if (prior) return replay(prior, actor);
      }
      await auditRejection(user, code, targetId, input, error);
      throw error;
    }
}
