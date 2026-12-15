import { AuditLog, OperationRecord, StockTransaction, TransferOrder, User } from '../../models/runtime.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { notFoundError } from '../../shared/utils/ApiError.js';
import { SNAPSHOT_FIELD } from './location-movement-snapshot.js';

/**
 * 11/12/2026 (user request "thêm cả phần lịch sử hoạt động"): who created, edited, confirmed or cancelled one
 * relocation order (BF03) and when, newest first. Every command is audited on the order (transfer_orders):
 * CREATE_RELOCATION, EDIT_RELOCATION, CONFIRM_RELOCATION, CANCEL_RELOCATION; refused attempts (result REJECTED /
 * FAILED) are listed with their reason. Confirmation snapshots preserve each split's quantity and target code.
 * Older confirmations fall back to the ledger. Orders created before audits
 * existed get a "created" event from the order's own createdBy / createdAt.
 * 11/12/2026 (user request "phải xem được snapshot trước và sau"): each event also returns versionBefore /
 * versionAfter and `before` / `after`, the whole order as the command's audit kept it (null for events
 * recorded before snapshots were kept, and `before` is null for a create).
 */
export async function locationMovementActivity(user, id) {
  requirePermission(user, 'stock_relocation:read');
  const order = await TransferOrder.findById(id).select('_id header.warehouseId header.taskKind createdBy createdAt').lean();
  if (!order || order.header?.taskKind !== 'RELOCATE') throw notFoundError();
  requireWarehouseAccess(user, order.header.warehouseId);

  const audits = await AuditLog.find({ subjectType: 'transfer_orders', subjectId: order._id })
    .select('_id actorType actorId actorSnapshot action result reason operationId transactionId occurredAt versionBefore versionAfter changes')
    .sort({ occurredAt: 1, _id: 1 }).lean();
  const [operations, postings] = await Promise.all([
    OperationRecord.find({ _id: { $in: audits.map(row => row.operationId).filter(Boolean) } }).select('_id resultCode').lean(),
    StockTransaction.find({ _id: { $in: audits.map(row => row.transactionId).filter(Boolean) } }).select('_id movements.sourceLineId movements.quantityBase').lean(),
  ]);
  const users = await User.find({ _id: { $in: [order.createdBy, ...audits.map(row => row.actorId)].filter(Boolean) } })
    .select('_id fullName username roleId').populate('roleId', 'code name').lean();
  const byId = rows => new Map(rows.map(row => [String(row._id), row]));
  const userOf = byId(users), operationOf = byId(operations), postingOf = byId(postings);
  const actor = (actorId, snapshot) => {
    if (!actorId) return null;
    const row = userOf.get(String(actorId));
    return { id: String(actorId), name: row?.fullName || row?.username || snapshot?.username || null, username: row?.username ?? snapshot?.username ?? null,
      roleCode: snapshot?.roleCode ?? row?.roleId?.code ?? null, roleName: row?.roleId?.name ?? null };
  };

  const events = audits.map(audit => ({
    id: String(audit._id), action: audit.action, at: audit.occurredAt,
    actor: audit.actorType === 'SYSTEM' ? null : actor(audit.actorId, audit.actorSnapshot),
    result: audit.result ?? null, reason: audit.reason ?? null,
    statusAfter: operationOf.get(String(audit.operationId))?.resultCode ?? null,
    versionBefore: audit.versionBefore ?? null, versionAfter: audit.versionAfter ?? null,
    hasSnapshot: (audit.changes ?? []).some(change => change.field === SNAPSHOT_FIELD),
    before: (audit.changes ?? []).find(change => change.field === SNAPSHOT_FIELD)?.before ?? null,
    after: (audit.changes ?? []).find(change => change.field === SNAPSHOT_FIELD)?.after ?? null,
    lines: (audit.changes ?? []).find(change => change.field === SNAPSHOT_FIELD)?.after?.confirmedMoves
      ?? (postingOf.get(String(audit.transactionId))?.movements ?? [])
      .map(move => ({ lineId: move.sourceLineId ? String(move.sourceLineId) : null, qtyBase: String(move.quantityBase) })),
  }));
  if (!audits.some(audit => audit.action === 'CREATE_RELOCATION' && (!audit.result || audit.result === 'SUCCESS'))) {
    events.unshift({ id: 'created', action: 'CREATE_RELOCATION', at: order.createdAt, actor: actor(order.createdBy), result: null, reason: null, statusAfter: null,
      versionBefore: null, versionAfter: 1, hasSnapshot: false, before: null, after: null, lines: [] });
  }
  events.sort((left, right) => new Date(right.at) - new Date(left.at) || (left.id === 'created' ? 1 : right.id === 'created' ? -1 : 0));
  return { id: String(order._id), events };
}
