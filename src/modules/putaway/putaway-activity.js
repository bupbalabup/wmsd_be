import { AuditLog, InventoryBalance, OperationRecord, StockHoldingPoint, StockTransaction, TransferOrder, User, WarehouseLocation } from '../../models/runtime.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { notFoundError } from '../../shared/utils/ApiError.js';

/**
 * 09/12/2026 (user request "Lịch sử hoạt động cho cất hàng"): who did what and when on one PUTAWAY task, newest first,
 * so several receivers working on the same task can be checked.
 * - Created: the task's own createdBy / createdAt (it is opened by the receipt posting, whose audit is on the receipt).
 * - Every command audited on the task (transfer_orders): hold, release a hold, confirm a putaway, and any other code,
 *   shown by its code. Since 09/12/2026 refused attempts of these commands are audited too (result REJECTED / FAILED,
 *   reason = the message shown, lines = what was attempted).
 * - Holds that ran out (closeReason TTL, or still ACTIVE past expiresAt) as system events.
 * Lines carry the receipt line, the location code and the base quantity, so the screen formats cartons itself.
 */
export async function putawayActivity(user, id) {
  requirePermission(user, 'stock_transfer:read'); requirePermission(user, 'stock_transfer:receive');
  const task = await TransferOrder.findById(id)
    .select('_id header.warehouseId header.taskKind header.requirementId createdBy createdAt items._id items.sources items.details.cartonQtyBase destinationReservations').lean();
  if (!task || task.header?.taskKind !== 'PUTAWAY' || !task.header.requirementId) throw notFoundError();
  requireWarehouseAccess(user, task.header.warehouseId);

  const audits = await AuditLog.find({ subjectType: 'transfer_orders', subjectId: task._id })
    .select('_id actorType actorId actorSnapshot action result reason versionBefore versionAfter changes transactionId operationId occurredAt')
    .sort({ occurredAt: 1, _id: 1 }).lean();
  const reservations = task.destinationReservations ?? [];
  const [operations, postings] = await Promise.all([
    OperationRecord.find({ _id: { $in: audits.map(row => row.operationId).filter(Boolean) } }).select('_id resultCode').lean(),
    StockTransaction.find({ _id: { $in: audits.map(row => row.transactionId).filter(Boolean) } }).select('_id movements.sourceLineId movements.quantityBase movements.toBalanceId').lean(),
  ]);
  const balances = await InventoryBalance.find({ _id: { $in: postings.flatMap(row => row.movements ?? []).map(move => move.toBalanceId).filter(Boolean) } })
    .select('_id holdingPointId').lean();
  const points = await StockHoldingPoint.find({ _id: { $in: balances.map(row => row.holdingPointId) } }).select('_id locationId').lean();
  const attempted = audit => (audit.changes ?? []).find(change => change.field === 'destinations')?.after;
  const locationIds = [...points.map(row => row.locationId), ...reservations.map(row => row.locationId),
    ...audits.flatMap(audit => Array.isArray(attempted(audit)) ? attempted(audit).map(row => row?.locationId) : [])].filter(Boolean);
  const userIds = [task.createdBy, ...audits.map(row => row.actorId), ...reservations.map(row => row.releasedBy)].filter(Boolean);
  const [locations, users] = await Promise.all([
    WarehouseLocation.find({ _id: { $in: locationIds } }).select('_id code name').lean(),
    User.find({ _id: { $in: userIds } }).select('_id fullName username roleId').populate('roleId', 'code name').lean(),
  ]);
  const byId = rows => new Map(rows.map(row => [String(row._id), row]));
  const locationOf = byId(locations), userOf = byId(users), balanceOf = byId(balances), pointOf = byId(points), operationOf = byId(operations), postingOf = byId(postings);
  const cartonOf = new Map((task.items ?? []).map(item => [String(item._id), item.details?.cartonQtyBase]));
  const receiptLineOf = new Map((task.items ?? []).map(item => [String(item._id), String(item.sources?.[0]?.itemId ?? '')]));
  // 20/12/2026: the activity shows the location name; `locationCode` keeps its field name for the screen.
  const code = locationId => { const row = locationOf.get(String(locationId)); return (row?.name || row?.code) ?? null; };
  const actor = (actorId, snapshot) => {
    if (!actorId) return null;
    const row = userOf.get(String(actorId));
    return { id: String(actorId), name: row?.fullName || row?.username || snapshot?.username || null, username: row?.username ?? snapshot?.username ?? null, roleCode: snapshot?.roleCode ?? row?.roleId?.code ?? null, roleName: row?.roleId?.name ?? null };
  };
  const reservationLine = row => ({ receiptLineId: String(row.receiptLineId), locationCode: code(row.locationId), qtyBase: String(row.reservedQty) });

  const events = [{ id: 'created', action: 'CREATED', at: task.createdAt, actor: actor(task.createdBy), lines: [] }];
  let lastHold = new Date(0);
  for (const audit of audits) {
    const at = new Date(audit.occurredAt);
    let lines = [];
    if (audit.result && audit.result !== 'SUCCESS') {
      // A refused attempt: what the user tried to hold or put away, or the hold they tried to release.
      const wanted = attempted(audit), released = (audit.changes ?? []).find(change => change.field === 'reservationId')?.after;
      lines = Array.isArray(wanted) ? wanted.map(row => ({ receiptLineId: row?.receiptLineId ? String(row.receiptLineId) : null, locationCode: code(row?.locationId), qtyBase: String(row?.qtyBase ?? '') }))
        : released ? reservations.filter(row => String(row._id) === String(released)).map(reservationLine) : [];
    } else if (audit.action === 'RESERVE_PUTAWAY_DESTINATIONS') {
      // Holds written by this command: same actor, created after the previous hold command and not after this event.
      lines = reservations.filter(row => String(row.createdBy) === String(audit.actorId) && new Date(row.createdAt) > lastHold && new Date(row.createdAt) <= at).map(reservationLine);
      lastHold = at;
    } else if (audit.action === 'RELEASE_PUTAWAY_RESERVATION') {
      const ids = (audit.changes ?? []).map(change => /^destinationReservations\.([^.]+)\.status$/.exec(change.field ?? '')?.[1]).filter(Boolean);
      lines = reservations.filter(row => ids.includes(String(row._id))).map(reservationLine);
    } else if (audit.transactionId) {
      lines = (postingOf.get(String(audit.transactionId))?.movements ?? []).map(move => {
        const point = pointOf.get(String(balanceOf.get(String(move.toBalanceId))?.holdingPointId));
        const boxed = cartonOf.get(String(move.sourceLineId));
        return { ...(boxed != null && { cartonQtyBase: String(boxed) }), receiptLineId: receiptLineOf.get(String(move.sourceLineId)) || null, locationCode: code(point?.locationId), qtyBase: String(move.quantityBase) };
      });
    }
    events.push({ id: String(audit._id), action: audit.action, at, actor: audit.actorType === 'SYSTEM' ? null : actor(audit.actorId, audit.actorSnapshot),
      result: audit.result, reason: audit.reason ?? null, versionBefore: audit.versionBefore ?? null, versionAfter: audit.versionAfter ?? null,
      statusAfter: operationOf.get(String(audit.operationId))?.resultCode ?? null, lines });
  }
  const now = new Date();
  for (const row of reservations) {
    const expired = row.closeReason === 'TTL' || (row.status === 'ACTIVE' && new Date(row.expiresAt) <= now);
    if (expired) events.push({ id: 'expired:' + String(row._id), action: 'RESERVATION_EXPIRED', at: row.closedAt ?? row.expiresAt, actor: null, lines: [reservationLine(row)] });
  }
  events.sort((left, right) => new Date(right.at) - new Date(left.at) || (left.id === 'created' ? 1 : right.id === 'created' ? -1 : 0));
  return { taskId: String(task._id), events };
}
