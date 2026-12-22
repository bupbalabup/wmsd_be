import { Role, User } from '../../models/runtime.js';
import { hasPermission } from '../../shared/utils/access.js';
import { createInAppNotification } from './in-app.js';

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
  const permission = 'replenishment_request:approve';
  const owners = await User.find({
    roleId: role._id, isActive: true, _id: { $nin: [document.createdBy, operation.actorId] },
  }).select('_id isActive').session(session).lean();
  for (const owner of owners) {
    const user = { ...owner, roleId: role };
    if (!hasPermission(user, permission) || !hasPermission(user, 'notification:read')) continue;
    const editedAfterApproval =
      operation.operationCode === 'UPDATE_REPLENISHMENT' &&
      operation.statusBefore === 'APPROVED';
    const title = editedAfterApproval
      ? 'Đề nghị đã duyệt được sửa, chờ duyệt lại'
      : 'Yêu cầu mua hàng chờ duyệt';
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
    const approved = operation.resultCode === 'APPROVED';
    const name = 'Yêu cầu mua hàng';
    const title = approved ? `${name} đã được duyệt`
      : operation.resultCode === 'REJECTED' ? `${name} bị từ chối`
      : `${name} cần chỉnh sửa`;
    await deliver(context, user._id, title, reason?.trim());
  };
}
