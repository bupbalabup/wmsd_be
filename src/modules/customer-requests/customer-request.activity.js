import { AuditLog, OperationRecord, User } from "../../models/runtime.js";
import { requirePermission } from "../../shared/utils/access.js";
import { salesGoodsIssues } from "../../shared/utils/sales-commitments.js";
import {
  authorizeCustomerRequestRead,
  canViewCustomerRequestIssue,
} from "./customer-request.access.js";
import { PROGRESS_FIELD, SNAPSHOT_FIELD } from "./customer-request.snapshot.js";

const ISSUE_ACTIONS = [
  "CREATE_CUSTOMER_REQUEST_GOODS_ISSUE",
  "RELEASE_GOODS_ISSUE",
  "UPDATE_GOODS_ISSUE",
  "CANCEL_GOODS_ISSUE",
  "POST_GOODS_ISSUE",
];

const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));

function eventActor(audit, users) {
  if (!audit.actorId || audit.actorType === "SYSTEM") return null;
  const id = String(audit.actorId);
  const user = users.get(id);
  const username = audit.actorSnapshot?.username ?? user?.username ?? null;
  const roleCode = audit.actorSnapshot?.roleCode ?? user?.roleId?.code ?? null;
  return {
    id,
    name: user?.fullName || username,
    username,
    roleCode,
    roleName: roleCode === user?.roleId?.code ? user.roleId.name : null,
  };
}

function eventOf(audit, users, operations, issues) {
  const operation = operations.get(String(audit.operationId));
  const issue = audit.subjectType === "sales_goods_issues"
    ? issues.get(String(audit.subjectId))
    : null;
  const change = audit.changes?.find(
    (row) => row.field === (issue ? PROGRESS_FIELD : SNAPSHOT_FIELD),
  );
  // Reopening or cancelling a request can cancel an issue without a separate operation.
  const issueStatus = issue && audit.changes?.find((row) => row.field === "workflowStatus");
  // A goods issue has its own version and status. Only show request transitions
  // recorded by the linked command, never substitute the issue's revision.
  const before = change?.before;
  const after = change?.after;
  return {
    id: String(audit._id),
    action: audit.action,
    at: audit.occurredAt,
    actor: eventActor(audit, users),
    result: audit.result ?? null,
    reason: audit.reason ?? null,
    versionBefore: issue ? before?.version ?? null : audit.versionBefore ?? null,
    versionAfter: issue ? after?.version ?? null : audit.versionAfter ?? null,
    statusBefore: before?.status ?? (issue ? null : operation?.statusBefore ?? null),
    statusAfter: after?.status ?? (issue ? null : operation?.resultCode ?? null),
    hasSnapshot: !issue && Boolean(before || after),
    before: issue ? null : before ?? null,
    after: issue ? null : after ?? null,
    issue: issue ? {
      id: String(issue._id),
      documentNo: issue.documentNo,
      statusBefore: operation?.statusBefore ?? issueStatus?.before ?? null,
      statusAfter: operation?.resultCode ?? issueStatus?.after ??
        (audit.action === "CANCEL_GOODS_ISSUE" && audit.result === "SUCCESS"
          ? "CANCELLED" : null),
    } : null,
  };
}

export async function getCustomerRequestActivity(user, id) {
  requirePermission(user, "customer_request:read");
  const order = await authorizeCustomerRequestRead(user, id);
  const linked = await salesGoodsIssues(order)
    .select("documentNo workflowStatus createdBy header.warehouseId header.customerRequestId header.fulfillmentMode")
    .lean();
  const visible = linked.filter((issue) => canViewCustomerRequestIssue(user, issue));
  const audits = await AuditLog.find({
    $or: [
      { subjectType: "customer_requests", subjectId: order._id },
      {
        subjectType: "sales_goods_issues",
        subjectId: { $in: visible.map((issue) => issue._id) },
        action: { $in: ISSUE_ACTIONS },
      },
    ],
  })
    .select("subjectType subjectId actorType actorId actorSnapshot action result reason operationId occurredAt versionBefore versionAfter changes")
    .sort({ occurredAt: -1, _id: -1 })
    .lean();

  // Older orders may predate audit logging. The creator and date are known,
  // but the current contents are not a reliable snapshot of the original.
  if (!audits.some((row) => row.action === "CREATE_CUSTOMER_REQUEST" && (!row.result || row.result === "SUCCESS"))) {
    audits.push({
      _id: "created",
      action: "CREATE_CUSTOMER_REQUEST",
      occurredAt: order.createdAt,
      actorId: order.createdBy,
      result: "SUCCESS",
      versionAfter: 1,
    });
    audits.sort((left, right) => right.occurredAt - left.occurredAt);
  }
  const [operations, users] = await Promise.all([
    OperationRecord.find({ _id: { $in: audits.map((row) => row.operationId).filter(Boolean) } })
      .select("statusBefore resultCode")
      .lean(),
    User.find({ _id: { $in: audits.map((row) => row.actorId).filter(Boolean) } })
      .select("fullName username roleId")
      .populate("roleId", "code name")
      .lean(),
  ]);
  const userById = byId(users);
  const operationById = byId(operations);
  const issueById = byId(visible);
  return {
    id: String(order._id),
    events: audits.map((audit) => eventOf(audit, userById, operationById, issueById)),
  };
}
