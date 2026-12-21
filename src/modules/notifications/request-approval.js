import { Role, User } from '../../models/runtime.js';
import { hasPermission } from '../../shared/utils/access.js';
import { createInAppNotification } from './in-app.js';

const requestName = doc => doc.documentKind === 'CUSTOMER_REQUEST'
  ? 'Yêu cầu khách hàng' : 'Yêu cầu mua hàng';

async function deliver({ document, operation, session }, recipientId, title, detail) {
  const warehouseId = document.header.warehouseId;
  await createInAppNotification({
    recipientId,
    type: operation.operationCode,
    eventKey: operation.operationKey,
    // Use the worker's key so processing the same replenishment event cannot send a second copy.
    dedupKey: `${operation.operationKey}:${recipientId}`,
    sourceType: operation.subjectType,
    sourceId: operation.subjectId,
    sourceVersion: operation.versionAfter,
    warehouseIds: warehouseId ? [warehouseId] : [],
    title,
    message: [document.documentNo, detail].filter(Boolean).join(' · '),
    session,
  });
}

export async function notifyApprovers(context) {
  const { document, operation, session } = context;
  const role = await Role.findOne({ code: 'OWNER', isActive: true }).session(session).lean();
  if (!role) return;
  const permission = document.documentKind === 'CUSTOMER_REQUEST'
    ? 'customer_request:approve' : 'replenishment_request:approve';
  const owners = await User.find({
    roleId: role._id, isActive: true, _id: { $nin: [document.createdBy, operation.actorId] },
  }).select('_id isActive').session(session).lean();
  for (const owner of owners) {
    const user = { ...owner, roleId: role };
    if (!hasPermission(user, permission) || !hasPermission(user, 'notification:read')) continue;
    const editedAfterApproval =
      document.documentKind !== 'CUSTOMER_REQUEST' &&
      operation.operationCode === 'UPDATE_REPLENISHMENT' &&
      operation.statusBefore === 'APPROVED';
    const title = editedAfterApproval
      ? 'Đề nghị đã duyệt được sửa, chờ duyệt lại'
      : `${requestName(document)} chờ duyệt`;
    await deliver(context, owner._id, title);
  }
}

export function notifySubmitter(submittedBy, reason) {
  return async context => {
    if (!submittedBy) return;
    const { document, operation, session } = context;
    const user = await User.findOne({
      _id: submittedBy, isActive: true, warehouseIds: document.header.warehouseId,
    }).populate('roleId').session(session).lean();
    if (user?.roleId?.code !== 'SALES' || !hasPermission(user, 'notification:read')) return;
    // Approving changes for a purchase leaves the customer request in DRAFT, just like a revision.
    const approved = operation.operationCode === 'APPROVE_CUSTOMER_REQUEST' || operation.resultCode === 'APPROVED';
    const name = requestName(document);
    const title = approved ? `${name} đã được duyệt`
      : operation.resultCode === 'REJECTED' ? `${name} bị từ chối`
      : `${name} cần chỉnh sửa`;
    await deliver(context, user._id, title, reason?.trim());
  };
}
