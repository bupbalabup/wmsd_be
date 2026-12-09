import { randomUUID } from "node:crypto";
import { AuditLog, User } from "../../models/runtime.js";
import { serialize } from "./persistence.js";
import { auditActorSnapshot } from "./audit-actor-context.js";

export function changedFields(before, after, fields) {
  return fields.flatMap((field) => {
    const left = serialize(before?.[field] ?? null),
      right = serialize(after?.[field] ?? null);
    return JSON.stringify(left) === JSON.stringify(right)
      ? []
      : [{ field, before: left, after: right }];
  });
}

// Username and role code of the actor at the time of the event; survives later renames or deletion.
async function actorSnapshotOf(actorId, session) {
  if (!actorId) return undefined;
  try {
    const user = await User.findById(actorId).select("username roleId").populate("roleId", "code").session(session ?? null).lean();
    return user?.username && user.roleId?.code ? { username: user.username, roleCode: user.roleId.code } : undefined;
  } catch (error) {
    console.warn("audit actor snapshot lookup failed:", error?.message);
    return undefined;
  }
}

export async function appendAudit({ session, ...fields } = {}) {
  const event = auditEvent(fields);
  const actorSnapshot = event.actorSnapshot ?? auditActorSnapshot(fields.actorId) ??
    await actorSnapshotOf(fields.actorId, session);
  if (actorSnapshot) event.actorSnapshot = actorSnapshot;
  return event.save({ session });
}

// Unsaved audit event; bulk writers pass several to AuditLog.insertMany.
export function auditEvent({
  documentId,
  actorId,
  action,
  entityType,
  entityId,
  changes = [],
  details,
  eventAt = new Date(),
  warehouseIds = [],
  versionBefore,
  versionAfter,
  operationId,
  transactionId,
  result = "SUCCESS",
} = {}) {
  const subjectId = entityId ?? documentId;
  if (!subjectId) throw new Error("Audit requires a subject");
  const reason = typeof details === "string" ? details : details?.reason;
  const actorSnapshot = auditActorSnapshot(actorId);
  return new AuditLog({
    eventKey: randomUUID(),
    actorType: actorId ? "USER" : "SYSTEM",
    actorId,
    actorSnapshot,
    action,
    // 09/12/2026: REJECTED / FAILED for the command attempts audited by document-command.js.
    result,
    subjectType: entityType ?? "document",
    subjectId,
    changes: changes.map((change) => ({
      field: change.field ?? change.path,
      before: change.before,
      after: change.after,
    })),
    warehouseIds,
    reason,
    versionBefore,
    versionAfter,
    operationId,
    transactionId,
    occurredAt: eventAt,
    recordedAt: new Date(),
  });
}
